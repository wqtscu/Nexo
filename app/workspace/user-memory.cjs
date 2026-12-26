'use strict';

const {randomUUID}=require('node:crypto');
const appearance=require('../figures/style-memory.cjs');
const {PLOT_NAMES}=require('../figures/plot-actions.cjs');
const names={...PLOT_NAMES,nyquist:'奈奎斯特图',polarization:'极化曲线',mott_schottky:'Mott–Schottky 图',interferometry:'干涉曲线'};
const label=kind=>names[kind]||kind;

function install({handlers,current,activeCalls,getSettings,saveSettings,saveSessions,publicSession,
    dataMemory,dataset,replay}) {
    let queue=Promise.resolve();
    let baseline=null;
    const update=task=>{
        const pending=queue.then(task);
        queue=pending.catch(()=>{});
        return pending;
    };
    function selectedFigure(s,id){
        const figure=s.figures?.find(item=>item.id===(id||s.activeFigureId));
        if(id&&!figure)throw Error('此图不在当前聊天中');
        return figure;
    }
    function artifactReference(figure){return figure.artifact?.project?.referenceStyle;}
    function writable(s) {
        if(s.agentPermission==='read_only')throw Error('当前聊天为只读分析');
    }
    async function saveStyle(s,figureId,expected,{automatic=false,version}={}) {
        writable(s);
        const figure=selectedFigure(s,figureId);
        if(!figure?.artifact)throw Error('请先打开要记住风格的图');
        const target=version?{...figure,config:version.config,artifact:version}:figure;
        const referenceSource=target.artifact.project?.provenance?.reference;
        const item={...appearance.capture(target),...(referenceSource?{reference:referenceSource}:{}),figureId:figure.id,state:automatic?'draft':'confirmed'};
        const versions=figure.versions||[];
        const before=versions[versions.findIndex(v=>v.id===target.artifact.id)-1];
        let previous;
        if(automatic&&before){
            try{
                const prior=appearance.capture({...figure,artifact:before,config:before.config});
                if(prior.kind===item.kind)previous=prior.style;
            }catch{}
        }
        if(expected&&item.kind!==expected)throw Error('请先打开要记住风格的'+label(expected));
        await replace('plotStyleMemory',items=>{
            const existing=items.find(prior=>prior.kind===item.kind);
            if(automatic&&target.artifact.project?.providedReference){
                item.state='reference';
            }else if(automatic&&existing){
                // Each revision supersedes only the visual values actually edited.
                // An unrelated new figure, an import or a recalculation is not a correction.
                if(!previous)return items;
                const changed=Object.fromEntries(Object.entries(item.style).filter(([k,v])=>
                    JSON.stringify(v)!==JSON.stringify(previous[k])));
                if(!Object.keys(changed).length)return items;
                item.style={...existing.style,...changed};
                item.edited={...existing.edited,...changed};
                item.state=existing.state;
                item.reference=existing.reference;
                if(changed.palette_colors&&!changed.series_colors){
                    delete item.style.series_colors;delete item.edited.series_colors;
                }
            }
            return [item,...items.filter(prior=>prior.kind!==item.kind)];
        });
        await replace('styleReferences',items=>{
            const reference=items.find(r=>r.kind===item.kind);
            const hash=artifactReference(target)?.referenceSha256||referenceSource?.sha256;
            const same=reference&&(hash?hash===reference.reference?.sha256:reference.figureId===figure.id);
            if(automatic&&!previous&&reference?.preferenceState==='confirmed')return items;
            if(!same||automatic&&!previous&&!target.artifact.project?.providedReference)return items;
            const styleDefaults={...reference.styleDefaults,...appearance.codeStyle(automatic&&previous?item.edited||{}:item.style)};
            return items.map(r=>r!==reference?r:{...r,styleDefaults,figureId:figure.id,updatedAt:Date.now(),preferenceState:automatic?'draft':'confirmed'});
        });
        return {...item,label:label(item.kind)};
    }
    async function saveData(s,figureId,datasetId,signal) {
        writable(s);
        const item=await update(()=>dataMemory.remember(s,selectedFigure(s,figureId),datasetId,signal));
        await saveSessions();
        return {id:item.id,name:item.name,hasProcessing:!!item.processing};
    }
    function start(sessions) {
        baseline=new Set(sessions.flatMap(s=>(s.figures||[]).flatMap(f=>(f.versions||[]).map(a=>a.id))));
    }
    async function observe(sessions) {
        if(!baseline)return;
        const candidates=[];
        for(const s of sessions){
            for(const figure of s.figures||[]){
                const artifact=figure.artifact;
                if(!artifact||baseline.has(artifact.id))continue;
                baseline.add(artifact.id);
                if(artifact.templateSample||artifact.recipe||figure.labAnalysis||s.titleSource==='sample'||s.agentPermission==='read_only'||artifact.skipStyleLearning)continue;
                const last=s.messages?.findLast(m=>m.role==='user');
                if(last?.runId&&last.runId===s.agentRun?.id&&require('../agent/feedback-memory.cjs').transient.test(last.text||''))continue;
                candidates.push([s,figure,artifact]);
            }
        }
        for(const [s,figure,artifact] of candidates){
            try{await saveStyle(s,figure.id,null,{automatic:true,version:artifact});}catch{}
            if(artifact.datasetIds?.length!==1)continue;
            try{
                await update(()=>dataMemory.remember(s,{...figure,artifact,config:artifact.config},artifact.datasetId,undefined,{automatic:true}));
            }catch{}
        }
        const live=new Set(sessions.flatMap(s=>(s.figures||[]).flatMap(f=>(f.versions||[]).map(a=>a.id))));
        for(const id of baseline)if(!live.has(id))baseline.delete(id);
    }
    async function confirm(s,figure,artifact,signal){
        if(!figure||!artifact)return [];
        const accepted=[];
        try{
            const item=await saveStyle(s,figure.id,null,{version:artifact});
            accepted.push(item.label+'风格');
        }catch{}
        if(artifact.datasetIds?.length===1){
            try{
                const item=await update(()=>dataMemory.remember(s,{...figure,config:artifact.config,artifact},artifact.datasetId,signal));
                accepted.push(item.processing?'数据读取和处理方式':'数据读取方式');
            }catch{}
        }
        return accepted;
    }
    async function replace(key, transform) {
        return update(async()=>{
            const settings=getSettings(),prior=settings[key]||[];
            const next=transform(prior);
            if(next===prior)return;
            settings[key]=next;
            try{await saveSettings();}catch(error){settings[key]=prior;throw error;}
        });
    }
    function idle(id){if(activeCalls.has(id))throw Error('请等待当前任务完成');return current(id);}
    handlers.rememberFigureStyle=async({id,figureId})=>saveStyle(idle(id),figureId);
    handlers.rememberDataWorkflow=async({id,figureId,datasetId})=>saveData(idle(id),figureId,datasetId);
    handlers.forgetFigureStyle=async({kind})=>replace('plotStyleMemory',items=>items.filter(item=>item.kind!==kind));
    handlers.forgetDataWorkflow=async({memoryId})=>replace('dataMemory',items=>items.filter(item=>item.id!==memoryId));
    const skillCatalog=handlers.plotSkills;
    handlers.plotSkills=async()=>({...await skillCatalog(),
        styleMemories:(getSettings().plotStyleMemory||[]).map(({kind,sourceTitle,state})=>({kind,label:label(kind),sourceTitle,state})),
        dataMemories:dataMemory.items().map(({id,name,processing,importRule,state})=>({id,name,hasProcessing:!!processing,sheet:importRule?.sheet,state}))
    });

    async function respond(s,text,reply,{error=false,figureId,artifactId}={}){
        const createdAt=Date.now(),runId=randomUUID();
        s.messages.push({id:randomUUID(),role:'user',text,createdAt},
            {id:randomUUID(),role:'assistant',text:reply,kind:'local_memory',createdAt,runId,error,figureId,artifactId});
        s.agentRun={id:runId,status:error?'failed':'completed',step:0,startedAt:createdAt,finishedAt:createdAt};
        s.updatedAt=createdAt;
        return publicSession(s);
    }

    async function handle(s,args,controller) {
        const text=typeof args.text==='string'?args.text.trim():'';
        if(!text||text.length>6000)return null;
        const approve=/^(?:我对)?(?:这张图?|这版|当前|这个)(?:的)?(?:图|绘图)?(?:风格|样式|效果|配色)?(?:我)?(?:很|非常|挺)?(?:满意|喜欢|好看|不错|很好|可以)(?:了)?(?:[，,。 ]*(?:以后|今后|下次)?(?:同类图|这种图|这类图)?(?:都)?(?:就)?(?:用|按|沿用)(?:这个|这版|这种)(?:风格|样式)?(?:画)?)?[。！!]?$/u.test(text);
        if(approve||/^(?:(?:好|好的|嗯|行)[，,、 ]*)?(?:(?:这版|这张)?就这样(?:吧|了)?|就用这版|这版可以(?:了)?|这张可以(?:了)?|满意了?|这个(?:效果)?可以)[。！!]?$/u.test(text)){
            const figure=selectedFigure(s,args.figureId);
            if(!figure?.artifact)return null;
            writable(s);
            const accepted=await confirm(s,figure,figure.artifact,controller.signal);
            if(accepted.length)return respond(s,text,'已按当前版本记住'+accepted.join('和')+'。');
        }
        const remember=/^(?:请|麻烦|帮我|请帮我|以后[，, ]*)*(?:记住|保存|把.{1,60}(?:记住|设为默认))/u.test(text);
        const rememberStyle=remember&&!require('../agent/feedback-memory.cjs').transient.test(text)&&/风格|样式|配色|外观/.test(text);
        const rememberData=remember&&/读法|读数据|读取|导入方式|处理方式|处理方法/.test(text);
        if(rememberStyle||rememberData){
            const replies=[];
            let error=false;
            if(rememberStyle){
                try{
                    const expected=/奈奎斯特|nyquist/i.test(text)?'nyquist':null;
                    const result=await saveStyle(s,args.figureId,expected);
                    replies.push('已记住'+result.label+'的风格。以后新建这类图时会自动应用。');
                }catch(reason){error=true;replies.push(reason.message);}
            }
            if(rememberData){
                try{
                    const result=await saveData(s,args.figureId,args.datasetId,controller.signal);
                    replies.push(result.hasProcessing
                        ?'已记住「'+result.name+'」的读取和处理方式。匹配的数据可以直接复用。'
                        :'已记住「'+result.name+'」的读取方式。这张图的处理暂时不能保存为可复用规则。');
                }catch(reason){error=true;replies.push(reason.message);}
            }
            return respond(s,text,replies.join('\n'),{error});
        }
        const use=/^(?:请|帮我|麻烦)?\s*(?:按|用|照)(?:上次|之前|刚才|已经)?(?:记住的|保存的).{0,12}(?:画|绘|处理)[^。！？!?]{0,16}[。！？!?]?$/u.test(text);
        const nyquist=/^(?:(?:请|帮我|给我|用这份数据)\s*)*(?:画|做|生成)\s*(?:一下|一张|一个|一幅|张|个)?\s*(?:奈奎斯特|nyquist)\s*(?:图)?[。！!]?$/iu.test(text);
        if(!use&&!nyquist)return null;
        let matched=false;
        try{
            writable(s);
            if(s.nativeAllowedDatasets?.length>1||(!args.datasetId&&(s.datasetEntries?.length||0)>1)){
                if(use)throw Error('请用 @ 选一份数据，再按记住的方式画图');
                return null;
            }
            const source=dataset(args.datasetId||s.datasetId||s.datasetEntries?.[0]?.id);
            const rule=dataMemory.ruleFor(source,nyquist?'nyquist':null);
            if(!rule){if(use)throw Error('这份数据没有匹配的处理记忆');return null;}
            matched=true;
            const result=await replay(s,source,rule,controller);
            return respond(s,text,'已复用「'+rule.name+'」的处理方式并生成图表。',result);
        }catch(error){return use||matched?respond(s,text,error.message,{error:true}):null;}
    }
    return {handle,start,observe,confirm};
}

module.exports={install};
