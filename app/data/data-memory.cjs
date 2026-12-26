'use strict';

const fs=require('node:fs/promises');
const path=require('node:path');
const {createHash,randomUUID}=require('node:crypto');
const {sha256File}=require('./storage.cjs');
const {RESEARCH_TYPES}=require('../figures/plot-actions.cjs');
const {chartKind}=require('../figures/style-memory.cjs');

const ANALYSIS_KEYS=['aggregation','error','fit','bins','missing','sort_x'];
const BATTERY_KEYS=['capacity_unit','current_unit','rate_axis','rate_presentation'];
const pick=(source,keys)=>Object.fromEntries(keys.filter(key=>source?.[key]!==undefined).map(key=>[key,source[key]]));
const digest=value=>createHash('sha256').update(value).digest('hex');

function format(dataset) {
    return path.extname(dataset.meta?.original_filename||dataset.sourceFilename||dataset.path).toLowerCase();
}

function schema(dataset) {
    const fields=dataset.context?.columns?.map(column=>typeof column==='string'?[column]:[column.name,column.type||null,Boolean(column.numeric)])||
        (dataset.fields||[]).map(name=>[name]);
    return digest(JSON.stringify([1,format(dataset),dataset.context?.kind,dataset.meta?.neware?.adapter,fields]));
}

function sourceKey(dataset) {
    return dataset.meta?.original_sha256&&digest(JSON.stringify([dataset.meta.original_sha256,dataset.meta.extraction]));
}

function workbookKey(dataset) {
    return dataset.meta?.original_sha256&&dataset.meta?.extraction?.sheet&&
        digest(JSON.stringify([dataset.meta.original_sha256,dataset.meta.extraction.sheet]));
}

function matchingSheet(result,sheet) {
    const matches=result?.matches.filter(item=>item.sheet===sheet)||[];
    const confirmed=matches.filter(item=>item.state==='confirmed');
    const preferred=confirmed.length?confirmed:matches;
    return preferred.length===1?preferred[0]:null;
}

function matchesExtraction(dataset,rule) {
    const info=dataset.meta?.extraction;
    if(!info||info.sheet!==rule.sheet||info.layout!==rule.layout||(info.header_mode||'labels')!==rule.mode)return false;
    const range=info.cell_range?.match(/^\$?([A-Z]+)\$?(\d+):\$?([A-Z]+)\$?(\d+)$/i);
    if(!range)return false;
    const column=value=>[...value.toUpperCase()].reduce((n,char)=>n*26+char.charCodeAt(0)-64,0);
    return column(range[1])===rule.left&&Number(range[2])===rule.top&&column(range[3])===rule.right&&
        (rule.to_end||Number(range[4])===rule.bottom);
}

function nyquistRecipe(info, dataset, artifact) {
    const {series_headers:headers,mode}=info||{};
    const fields=dataset.fields||dataset.context?.fields||[];
    if(mode!=='column_letters'||!headers?.length||headers.length%4||headers.length!==fields.length)return null;
    const pairs=[];
    const label=/^(\d+(?:\.\d+)?\s*%)(?:\s*(Si|Fit))?$/i;
    for(let index=0;index<headers.length;index+=4){
        const measured=label.exec(headers[index+1]?.trim()||''),fit=label.exec(headers[index+3]?.trim()||'');
        if(!measured||!fit||measured[1]!==fit[1]||fit[2]?.toLowerCase()!=='fit'||measured[2]?.toLowerCase()==='fit')return null;
        pairs.push({label:headers[index+1].trim(),x:fields[index],y:fields[index+1],fitX:fields[index+2],fitY:fields[index+3]});
    }
    const axes=artifact.project?.presentation?.[0];
    if(!axes||axes.xscale!=='linear'||axes.yscale!=='linear')return null;
    return {type:'nyquist_pairs',pairs,labels:[axes.xlabel,axes.ylabel].map(text=>String(text||'').slice(0,180))};
}

function processing(figure,dataset,info) {
    const {config,artifact}=figure||{};
    if(!artifact||artifact.datasetIds?.length>1||artifact.datasetId!==dataset.id)return null;
    const kind=chartKind(config,figure.title,artifact);
    if(config.plot_type==='custom')return kind==='nyquist'?nyquistRecipe(info,dataset,artifact):null;
    if(!kind||['composition','micrograph','xrd'].includes(kind))return null;
    if(RESEARCH_TYPES.includes(kind)){
        if(config.analysis?.scientific||config.filters?.length||config.derived_series?.length)return null;
        return {type:'native',kind,patch:{mapping:config.mapping,analysis:pick(config.analysis,ANALYSIS_KEYS)}};
    }
    return {type:'native',kind,patch:pick(config,BATTERY_KEYS)};
}

function nyquistCode(datasetId, recipe) {
    const encoded=JSON.stringify(JSON.stringify({datasetId,...recipe}));
    return `import json
import numpy as np
from matplotlib.lines import Line2D

recipe = json.loads(${encoded})
table = data[recipe['datasetId']]
fig, ax = plt.subplots(layout='constrained')
for index, pair in enumerate(recipe['pairs']):
    color = palette[index % len(palette)]
    for x_key, y_key, measured in ((pair['x'], pair['y'], True), (pair['fitX'], pair['fitY'], False)):
        x = pd.to_numeric(table[x_key], errors='coerce').to_numpy()
        y = pd.to_numeric(table[y_key], errors='coerce').to_numpy()
        valid = np.isfinite(x) & np.isfinite(y)
        if not valid.any():
            raise ValueError('No finite coordinates for ' + pair['label'])
        ax.plot(x[valid], y[valid], color=color, linestyle='none' if measured else '-',
                marker='o' if measured else 'none', markerfacecolor='none',
                label=pair['label'] if measured else '_nolegend_')
ax.set(xlabel=recipe['labels'][0], ylabel=recipe['labels'][1])
handles, labels = ax.get_legend_handles_labels()
ax.legend(handles + [Line2D([], [], color='0.25')], labels + ['Fit'])
`;
}

function create({getSettings,saveSettings,engine,dataset,verifyNyquist}) {
    const items=()=>getSettings().dataMemory||[];
    async function workbook(file,signal) {
        const saved=items().filter(item=>item.importRule);
        const rules=saved.map(item=>({...item.importRule,id:item.id}));
        if(path.extname(file).toLowerCase()!=='.xlsx'||!rules.length)return null;
        const result=await engine({action:'workbook_memory',path:file,rules},signal);
        return {...result,matches:result.matches.map(match=>({...match,state:saved.find(item=>item.id===match.id)?.state}))};
    }
    function ruleFor(dataset,kind) {
        const matching=items().filter(item=>item.schema===schema(dataset)&&
            (!item.importRule||item.sourceKey===sourceKey(dataset)&&Boolean(item.sourceKey)||
             item.id===dataset.dataMemoryId&&matchesExtraction(dataset,item.importRule)));
        return matching.find(item=>item.processing&&(!kind||item.processing.kind===kind||
            kind==='nyquist'&&item.processing.type==='nyquist_pairs'));
    }
    async function remember(s,figure,datasetId,signal,{automatic=false}={}) {
        const source=dataset(datasetId||figure?.artifact?.datasetId||s.datasetId);
        if(!s.datasetEntries?.some(e=>e.id===source.id))throw Error('请选择当前聊天中的数据');
        if(!['.xlsx','.csv','.tsv','.nda','.ndax'].includes(format(source)))throw Error('当前支持 Excel、CSV、TSV 和新威数据');
        const hash=schema(source),key=sourceKey(source),bookKey=workbookKey(source);
        const known=items().find(item=>item.schema===hash&&
            (!item.importRule||item.id===source.dataMemoryId||key&&item.sourceKey===key));
        if(automatic&&known&&(known.state!=='draft'||known.figureId!==figure?.id))return null;
        let info;
        if(format(source)==='.xlsx'){
            const original=source.meta?.original_file,extraction=source.meta?.extraction;
            if(!original||path.basename(original)!==original||!extraction)throw Error('这份数据缺少原始导入信息，请重新导入');
            const folder=await fs.realpath(path.dirname(source.path)),file=path.join(folder,original);
            if(await fs.realpath(file)!==file||await sha256File(file,signal)!==source.meta.original_sha256)throw Error('原始数据快照已改变，请重新导入');
            info=await engine({action:'workbook_memory',path:file,extraction},signal);
        }
        const previous=items();
        const importRule=info&&Object.fromEntries(Object.entries(info).filter(([key])=>key!=='series_headers'));
        const old=previous.find(item=>item.schema===hash&&item.importRule?.fingerprint===importRule?.fingerprint)||
            previous.find(item=>bookKey&&item.workbookKey===bookKey&&figure?.id&&item.figureId===figure.id);
        if(automatic&&old&&(old.state!=='draft'||old.figureId!==figure?.id))return null;
        if(!old&&previous.length>=48)throw Error('数据记忆已满，请先删除不用的规则');
        let method=processing(figure,source,info);
        if(method?.type==='nyquist_pairs'){
            try{
                if(!await verifyNyquist(figure,source,method,signal))method=null;
            }catch(error){
                signal?.throwIfAborted();
                method=null;
            }
        }
        signal?.throwIfAborted();
        const currentSource=figure?.artifact?.datasetId===source.id;
        const item={id:old?.id||randomUUID(),name:String(source.meta?.sheet||source.title).slice(0,80),
            schema:hash,sourceKey:key,workbookKey:bookKey,importRule,processing:currentSource?method:old?.processing||null,
            figureId:figure?.id,state:automatic?'draft':'confirmed',updatedAt:Date.now()};
        const settings=getSettings();
        settings.dataMemory=[item,...previous.filter(value=>value.id!==item.id)];
        try{await saveSettings();}catch(error){settings.dataMemory=previous;throw error;}
        source.dataMemoryId=item.id;
        const entry=s.datasetEntries.find(e=>e.id===source.id);
        if(entry.cached)entry.cached.dataMemoryId=item.id;
        return item;
    }
    return {items,workbook,ruleFor,remember};
}

module.exports={create,nyquistCode,matchingSheet};
