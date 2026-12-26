'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises'),path=require('node:path');
const {createHash}=require('node:crypto');
const {readingBatches,translationPlan,alignedRows,structuredRows,installBilingualReader}=require('../app/literature/bilingual-reader.cjs');

test('verified book-chapter author lines and publisher footer stay outside the translation request',()=>{
    const title='Effect of Crystalline Behavior on Corrosion Resistance of Bulk Amorphous Alloy';
    const byline='Q. J. Chen, H. Y. Yu, and X. L. Zhou';
    const abstract='Abstract The samples were tested during a polarization experiment.';
    const footer='Q. J. Chen (B) · H. Y . Y u · X. L. Zhou\nSchool of Materials and Engineering\n© University Press\nhttps://doi.org/10.1000/demo';
    const lines=[title,byline,abstract,footer];
    let offset=0;
    const blocks=lines.map(line=>{
        const startOffset=offset, endOffset=offset+line.length;
        offset=endOffset+1;
        return {startOffset,endOffset,blockType:'text'};
    });
    const source={page:1,pageText:lines.join('\n'),blocks,document:{title,authors:['Q. J. Chen','H. Y. Yu','X. L. Zhou']}};
    assert.deepEqual(translationPlan(source,readingBatches(source)).flat().map(row=>row.text),[title,abstract]);
});
const body='A specimen was held at 25 °C. A foil was held at 60 °C.';
const units=[
    {original:'A specimen was held at 25 °C.',zh:'样品在 25 °C 保温。',paragraph:true,terms:[['specimen','样品']]},
    {original:'A foil was held at 60 °C.',zh:'箔材在 60 °C 保温。',terms:[['foil','箔材']]}
];
test('existing translations regain paper structure without changing verified text pairs',()=>{
    const original=['ARTICLE','Imaging a moving boundary','Ada Smith, Bob Lee','We measured the boundary.','doi: 10.0000/test',
        '1. Introduction','Figure 1 shows a moving boundary.','Fig. 2 | Measured width.','Keywords: imaging'];
    const rows=original.map((en,i)=>({id:String(i),original:en,translation:'译文'+i,paragraph:i===0,terms:[]}));
    const result=structuredRows(rows,{pageText:original.join('\n'),document:{title:original[1],authors:['Smith, Ada','Lee, Bob']}});
    assert.deepEqual(result.map(v=>v.role),['note','title','byline','abstract','note','heading','body','caption','body']);
    assert.deepEqual(result.map(({role,...rest})=>rest),rows);
    const segments=translationPlan({pageText:body},[body])[0];
    const marked=alignedRows(segments,{units:units.map((u,i)=>({...u,id:segments[i].id,role:i===0?'caption':'invented'}))});
    assert.equal(marked[0].role,'caption');assert.equal(marked[1].role,undefined);
    assert.equal(structuredRows([marked[1]],{pageText:body})[0].role,'body');
});
test('a model title tag cannot turn the publication category into a title',()=>{
    const title='Electrochemical surface passivation of lithium oxide particles';
    const prose='This work investigates corrosion in battery cells.';
    const source={page:1,document:{title},pageText:['ARTICLE',title,prose].join('\n')};
    const cached=['ARTICLE',title,prose].map((original,i)=>({id:'0-'+i,original,translation:'中文'+i,
        role:i<2?'title':'body',paragraph:false,terms:[]}));
    assert.deepEqual(structuredRows(cached,source).map(r=>r.role),['note','title','body']);
    assert.deepEqual(translationPlan(source,readingBatches(source)).flat().map(r=>r.text),[title,prose]);
});
test('a measured continuation and a caption fragment cannot be promoted to headings',()=>{
    const measure='4.6 V, an excess initial capacity of 25 mAh could be';
    const heading='Results';
    const continued='Formation mechanism of coated particles.';
    const captionStart='Fig. 2 Morphological and structural analyses.';
    const captionTail='Studies on LCO-based full cells';
    const pageText=[measure,heading+' '+continued,captionStart+' '+captionTail].join('\n');
    const blocks=[
        {startOffset:0,endOffset:measure.length,blockType:'text',startsSection:true,sectionTitle:measure},
        {startOffset:measure.length+1,endOffset:pageText.indexOf(captionStart)-1,blockType:'text',startsSection:true,sectionTitle:heading},
        {startOffset:pageText.indexOf(captionStart),endOffset:pageText.length,blockType:'caption',startsCaption:true}
    ];
    const rows=[
        {original:measure,translation:'4.6 V，可获得25 mAh的额外初始容量',role:'heading'},
        {original:heading,translation:'结果',role:'heading'},
        {original:continued,translation:'包覆颗粒的形成机制。',role:'title'},
        {original:'2 Morphological and structural analyses.',translation:'形貌与结构分析。',role:'body'},
        {original:captionTail,translation:'LCO基全电池的研究',role:'heading'}
    ].map((row,i)=>({id:String(i),paragraph:false,terms:[],...row}));
    const result=structuredRows(rows,{page:2,pageText,blocks});
    assert.deepEqual(result.map(row=>row.role),['body','heading','body','caption','body']);
    assert.equal(result[3].translation,'2 形貌与结构分析。');
});
test('the first sentence after a short printed final line starts a paragraph in an older translation',()=>{
    const lines = [
        'We measured a uniform specimen on four consecutive mornings',
        'at two temperatures using the same calibrated equipment.',
        'The control yielded a stable response in every measurement',
        'through the final cycle.',
        'The next experiment used a separately calibrated instrument',
        'under otherwise identical conditions.'
    ];
    const source = {pageText:lines.join('\n'), blocks:[{blockType:'text',startOffset:0,endOffset:lines.join('\n').length}]};
    const rows = [0,2,4].map((start,i)=>({id:String(i),original:lines.slice(start,start+2).join(' '),
        translation:'原有译文'+i,paragraph:false,terms:[]}));
    const result=structuredRows(rows,source);
    assert.deepEqual(result.map(r=>r.paragraph),[false,false,true]);
    assert.deepEqual(result.map(({paragraph,role,...rest})=>rest),rows.map(({paragraph,...rest})=>rest));
    assert.equal(structuredRows(rows,{...source,blocks:[]})[2].paragraph,false);
    const repeated = {...source,pageText:source.pageText+'\n'+rows[2].original};
    assert.equal(structuredRows(rows,repeated)[2].paragraph,false);
});
test('an indexed reference or declaration is never input to translation, including Unicode offsets and legacy headings',()=>{
    const section='A🧪 test.\n';
    const data=section+'Funding\nPrivate grant.\nReferences\n1. Private reference.';
    assert.deepEqual(readingBatches({pageText:data,blocks:[{startOffset:Array.from(section).length,endOffset:Array.from(data).length,sectionTitle:'Funding'}]}), ['A🧪 test.']);
    assert.deepEqual(readingBatches({pageText:body+'\nReferences\n1. Bibliography.'}),[body]);
    assert.deepEqual(readingBatches({pageText:'continued references',referenceRanges:[[0,20]]}),[]);
    const supplement='Contents\nReferences\nSupplementary Text\nFigure S1 shows the measured response.';
    assert.deepEqual(readingBatches({pageText:supplement,blocks:[{sectionRole:'other'}],referenceRanges:[]}),[supplement.replace(/\n/g,' ')]);
    const source=Array(140).fill(body).join(' ');
    assert.equal(readingBatches({pageText:source}).join(' '),source);
});

test('translations attach to local sentence IDs and must cover every source sentence',()=>{
    const segments=translationPlan({pageText:body},[body])[0];
    const responses=units.map(({original, ...unit},i)=>({...unit,id:segments[i].id}));
    const result=alignedRows(segments,{units:[...responses].reverse()});
    assert.deepEqual(result.map(row=>row.original),units.map(unit=>unit.original));
    assert.throws(()=>alignedRows(segments,{units:[responses[0]]}),/未覆盖/);
    assert.throws(()=>alignedRows(segments,{units:[responses[0],responses[0]]}),/编号/);
    assert.throws(()=>alignedRows(segments,{units:[responses[0],{...responses[1],zh:units[1].original}]}),/缺失/);
});

test('a verified periodical name may remain in a translated sentence',()=>{
    const journal='Climate of the Past';
    const text='An author is a member of the editorial board of Climate of the Past.';
    const segments=[{id:'0-0',text}];
    const translation='一名作者在 Climate of the Past 的编辑委员会任职。';
    assert.equal(alignedRows(segments,{units:[['0-0',translation]]},new Map(),false,journal)[0].translation,translation);
    assert.throws(()=>alignedRows(segments,{units:[['0-0','一名作者是 member of the editorial board of Climate of the Past.']]},
        new Map(),false,journal),/原文句子/);
});

test('an indexed table and its duplicate text are kept while the prose below still gets translated',()=>{
    const caption='Table 1. Refined structure parameters.';
    const data='Li 3a 0.00000 0.00000 1.000\nCo 3b 0.00000 0.50000 0.998';
    const prose='The refined parameters show an increase in the layer spacing.';
    const table=caption+'\n'+data;
    const start=table.length+prose.length+3;
    const pageText=table+'\n'+prose+'\n\n'+table;
    const source={pageText,blocks:[{blockType:'caption',startOffset:0,endOffset:start-2},
        {blockType:'table',startOffset:start,endOffset:pageText.length}]};
    assert.deepEqual(translationPlan(source,readingBatches(source)).flat().map(segment=>segment.text),[prose]);
});

test('software examples and package labels stay intact while neighboring prose is translated',()=>{
    const intro='This study benchmarks open optimization packages.';
    const first='import pennylane as qml\nfrom catalyst import qjit, measure\nfrom jax import numpy as jnp';
    const prose='We next apply the same method to a smaller instance.';
    const labels='linopy\njump\npyomo\ncvxpy\npulp\ngurobipy';
    const legend='Figure 1: Benchmark of the packages.';
    const body=[intro,first,prose,'500','1000',labels,legend];
    let offset=0;
    const blocks=body.map((text,index)=>{
        const startOffset=offset;
        offset+=text.length+1;
        return {startOffset,endOffset:offset-1,blockType:index===6?'caption':'text'};
    });
    const source={page:2,pageText:body.join('\n'),blocks};
    const planned=translationPlan(source,readingBatches(source)).flat().map(({text})=>text);
    assert(planned.includes(intro));
    assert(planned.includes(prose));
    assert(planned.includes(legend));
    assert(planned.every(text=>!/(?:import pennylane|from catalyst|import numpy|linopy|gurobipy)/u.test(text)));
});

test('a first-page affiliations block, standalone URLs and damaged matrix glyphs do not block translation',()=>{
    const title='Ocean circulation across the Maritime Continent';
    const text='We simulated changes under colder conditions.';
    const body=[title,'Xin Ren1, Daniel J. Lunt 1','1School of Geography, University of Bristol, UK',
        'Correspondence: Xin Ren','Published by Copernicus Publications on behalf of the European Geosciences Union.',
        'Abstract.',text,'https://doi.org/10.5194/example','\uf8eb','\uf8ed','\uf8ec\uf8ec 225 25 70'];
    const source={page:1,document:{title},pageText:body.join('\n')};
    const planned=translationPlan(source,readingBatches(source)).flat().map(({text})=>text);
    assert.deepEqual(planned,[title,'Abstract.',text]);
});

test('a printed Methods section survives an old reference range',()=>{
    const bibliography = '12. Last name. A journal article. 2023.\n';
    const methods = 'Methods\nAll samples were measured in duplicate.\n';
    const pageText = bibliography+methods+'References\n1. Another paper.\n';
    const source = {pageText,referenceRanges:[[0,pageText.length]],
        blocks:[{startOffset:0,endOffset:pageText.length,sectionRole:'references',sectionTitle:'References'}]};
    assert.deepEqual(translationPlan(source,readingBatches(source)).flat().map(segment=>segment.text),
        ['Methods','All samples were measured in duplicate.']);
});

test('table cells from a legacy translation are excluded after layout repair', async t=>{
    const pageText = 'Table 1. Composition.\nAlloy A B C\nA1 1.5 3.8 0.6\nA2 2.5 4.8 -\nThe test was repeated.';
    const root=await fs.mkdtemp(path.join(path.resolve(__dirname,'../build'),'grid-reading-'));
    t.after(()=>fs.rm(root,{recursive:true,force:true}));
    const base={projectId:'p',documentId:'d',indexRevision:'r',page:1};
    const source={...base,pageText,referenceRanges:[]};
    const key=createHash('sha256').update(JSON.stringify([3,'p','d','r',1,readingBatches(source)])).digest('hex');
    const cache=path.join(root,'reading-cache',key+'.json');
    await fs.mkdir(path.dirname(cache),{recursive:true});
    await fs.writeFile(cache,JSON.stringify([[{id:'0-0',original:'Table 1.',translation:'表 1。'},
        {id:'0-1',original:'Composition.',translation:'成分。'},
        {id:'0-2',original:'Alloy A B C A1 1.5 3.8 0.6 A2 2.5 4.8 -',translation:'误排的表格'},
        {id:'0-3',original:'The test was repeated.',translation:'重复了这项试验。'}]]));
    const handlers={};
    installBilingualReader({handlers,root,library:async()=>({source:async()=>source}),completeJSON:async()=>assert.fail('Existing safe translations should be reused')});
    const result=await handlers.literatureReadingPage(base);
    assert.equal(result.complete,true);
    assert.deepEqual(result.rows.map(row=>row.original),['Table 1.','Composition.','The test was repeated.']);
});

test('a sentence continuing into another PDF block keeps an anchor in each block',()=>{
    const left='The variation of the lattice spacing is', right='relatively small under these conditions.';
    const pageText=left+'\n'+right;
    const source={pageText,blocks:[{blockType:'text',startOffset:0,endOffset:left.length+1},
        {blockType:'text',startOffset:left.length+1,endOffset:pageText.length}]};
    assert.deepEqual(translationPlan(source,readingBatches(source)).flat().map(segment=>segment.text),[left,right]);
});

test('an indexed continuation refreshes only its sentence from an older translation cache',async t=>{
    const root=await fs.mkdtemp(path.join(path.resolve(__dirname,'../build'),'continued-reading-'));
    t.after(()=>fs.rm(root,{recursive:true,force:true}));
    const args={projectId:'p',documentId:'d',indexRevision:'r',page:2};
    const left='The images were collected under identical conditions using data from the';
    const right='optical microscopy experiment.';
    const next='The experiment was repeated using a second specimen.';
    const pageText=[left,right,next].join('\n');
    const block={blockType:'text',sectionRole:'methods',sectionTitle:'Methods'};
    const source={...args,pageText,blocks:[
        {...block,startOffset:0,endOffset:left.length+1},
        {...block,startOffset:left.length+1,endOffset:pageText.length}
    ]};
    const key=createHash('sha256').update(JSON.stringify([3,'p','d','r',2,readingBatches(source)])).digest('hex');
    const cache=path.join(root,'reading-cache',key+'.json');
    await fs.mkdir(path.dirname(cache),{recursive:true});
    await fs.writeFile(cache,JSON.stringify([[
        {id:'0-0',original:left,translation:'实验条件相同。'},
        {id:'0-1',original:right,translation:'使用光学显微镜。'},
        {id:'0-2',original:next,translation:'采用第二个样品重复实验。'}
    ]]));
    let requests=0;
    const joined=left+' '+right, handlers={};
    installBilingualReader({handlers,root,library:async()=>({source:async()=>source}),completeJSON:async messages=>{
        requests++;
        const {segments}=JSON.parse(messages[1].content);
        assert.deepEqual(segments,[{id:'0-0',text:joined}]);
        return {units:[['0-0','使用相同条件下的光学显微镜数据收集图像。']]};
    }});
    let result=await handlers.literatureReadingPage(args);
    assert.equal(result.remainingUnits,1);
    assert.deepEqual(result.rows.map(row=>row.original),[next]);
    result=await handlers.literatureReadingPage({...args,translate:true});
    assert.equal(result.complete,true);
    assert.deepEqual(result.rows.map(row=>row.original),[joined,next]);
    assert.deepEqual((await handlers.literatureReadingPage(args)).rows,result.rows);
    assert.equal(requests,1);
});

test('a verified printed figure number stays with its legend when the preceding prose is unfinished',()=>{
    const lead='We trace the crystal structure and construct its';
    const legend='Fig. 2 Basic architecture of the simulation.';
    const source={pageText:lead+'\n'+legend,blocks:[
        {blockType:'text',startOffset:0,endOffset:lead.length+1},
        {blockType:'caption',startsCaption:true,startOffset:lead.length+1,endOffset:lead.length+1+legend.length}
    ]};
    const plan=translationPlan(source,readingBatches(source)).flat();
    assert.deepEqual(plan.map(unit=>unit.text),[lead,legend]);
    assert.equal(plan[1].joined,true);
    const translated=structuredRows(plan.map((unit,i)=>({
        id:unit.id,original:unit.text,translation:i===1?'图2 模拟的基本架构。':'我们跟踪晶体结构并构建其',role:'body'
    })),source);
    assert.deepEqual(translated.map(unit=>unit.role),['body','caption']);
    const unverified={...source,blocks:[source.blocks[0],{...source.blocks[1],startsCaption:false}]};
    assert.equal(translationPlan(unverified,readingBatches(unverified)).flat()[0].text,lead+' Fig.');
});

test('display equations stay in the source PDF while nearby prose still has independent anchors',()=>{
    const source={pageText:[
        'The chemical reactions were:',
        'Al3þ þ 3H2O ! AlðOHÞ3 þ 3Hþ ð1Þ',
        'Li⁺ + H₂O → LiOH + H⁺',
        '(2)',
        'The resultant solution was transferred to a sealed vessel.',
        'x² + y² = r² (3)',
        'At x = 3, the measured signal also changed.'
    ].join('\n')};
    const segments=translationPlan(source,readingBatches(source)).flat().map(segment=>segment.text);
    assert.deepEqual(segments,['The chemical reactions were:',
        'The resultant solution was transferred to a sealed vessel.','At x = 3, the measured signal also changed.']);
});

test('old equation-bearing pages reuse untouched translations and request only missing prose with formulas protected',async t=>{
    const root=await fs.mkdtemp(path.join(path.resolve(__dirname,'../build'),'formula-reading-'));
    t.after(()=>fs.rm(root,{recursive:true,force:true}));
    const handlers={},args={projectId:'p',documentId:'d',page:1,indexRevision:'r'};
    const intro='The chemical reaction with LiCoO2 was:', equation='2H₂ + O₂ → 2H₂O (1)';
    const observation='The solution was transferred to a sealed vessel.';
    const source={page:1,indexRevision:'r',pageText:[intro,equation,observation].join('\n')};
    const key=createHash('sha256').update(JSON.stringify([3,'p','d','r',1,readingBatches(source)])).digest('hex');
    const cache=path.join(root,'reading-cache',key+'.json');
    await fs.mkdir(path.dirname(cache),{recursive:true});
    await fs.writeFile(cache,JSON.stringify([[
        {id:'0-0',original:intro+' '+equation,translation:'反应：2H2 + O2 → 2H2O（1）'},
        {id:'0-1',original:observation,translation:'将溶液转移到密闭容器中。'}
    ]]));
    let requests=0,invalid=false;
    installBilingualReader({handlers,root,library:async()=>({source:async()=>source}),completeJSON:async(messages,_,budget)=>{
        requests++;
        const {segments}=JSON.parse(messages.at(-1).content);
        assert.deepEqual(segments,[{id:'0-0',text:'The chemical reaction with {{0}} was:'}]);
        assert(budget<6800);
        return {units:[['0-0',invalid?'与氧化物的化学反应如下。':'与 {{0}} 的化学反应如下：']]};
    }});
    const partial=await handlers.literatureReadingPage(args);
    assert.deepEqual(partial.rows.map(r=>r.original),[observation]);
    assert.equal(partial.complete,false);assert.equal(requests,0);
    invalid=true;
    await assert.rejects(handlers.literatureReadingPage({...args,translate:true}),/公式标记/);
    assert.equal(requests,2);
    assert.equal((await handlers.literatureReadingPage(args)).complete,false);
    invalid=false;
    const translated=await handlers.literatureReadingPage({...args,translate:true});
    assert(translated.complete);
    assert.deepEqual(translated.rows.map(r=>r.translation),['与 LiCoO2 的化学反应如下：','将溶液转移到密闭容器中。']);
    assert((await handlers.literatureReadingPage({...args,translate:true})).complete);
    assert.equal(requests,3);
    source.pageText=equation;
    assert((await handlers.literatureReadingPage({...args,translate:true})).complete);
    assert.equal(requests,3);
});
async function fixture(t) {
    const top=path.resolve(__dirname,'../build/reader-tests');
    await fs.mkdir(top,{recursive:true});
    const root=await fs.mkdtemp(path.join(top,'reader-'));
    t.after(()=>fs.rm(root,{recursive:true,force:true}));
    const handlers={},events=[],state={subscription:false,bad:false};
    const source=async args=>{
        const document=state.subscription ? {pdfAttachment:{acquisition:{cloudAllowed:false}}} : {};
        return {indexRevision:args.indexRevision,page:args.page,pageText:state.pageText || body+'\nReferences\n1. Citation.',blocks:state.blocks,document};
    };
    const service={source,search:async args=>{
        assert.equal(args.readerEvidence,true);assert.equal(args.indexRevision,'rev1');
        assert(args.queries.includes('foil temperature'));
        return {items:[{page:2,indexRevision:'rev1',documentId:'doc',chunkId:'two',quote:state.passage || units[1].original},
            {page:1,indexRevision:'rev1',documentId:'other',quote:'Foreign result cannot be cited.'}]};
    }};
    const completeJSON=async messages=>{
        const msg=JSON.parse(messages[1].content);events.push(msg);
        if (msg.segments) {
            await new Promise(r=>setTimeout(r,15));
            const rows=msg.segments.map(({id,text})=>{
                const unit=units.find(row=>row.original===text);
                assert(unit,'Translation input must match an original sentence');
                return {...unit,id};
            });
            return {units:state.bad?rows.slice(1):rows};
        }
        if (msg.target) return {text:msg.target.includes('保温')?'保温':'held'};
        if (!msg.passages) return {queries:['foil temperature']};
        assert(!msg.passages.some(h=>h.text.includes('Foreign')));
        return state.reply || {answer:'箔材的保温温度是 60 °C。',citations:[{id:0,quote:state.bad?'Unverified quote.':units[1].original}]};
    };
    installBilingualReader({handlers,library:async()=>service,root,completeJSON});
    return {h:handlers,events,state,root,args:{projectId:'proj',documentId:'doc',indexRevision:'rev1',page:1}};
}

function plottedPage({ticks='0 10 20 30 40',inside=[],heading='Fig. 3 Optical response.',type='caption'}={}) {
    const body='🔬 At 2.0 V the sample retained 89.1%.';
    const chart=[ticks,'Response (V)','Control','0 2 4 6 8','Response (V)','Control',...inside];
    const lines=[body,...chart,heading];
    let offset=0;
    const blocks=lines.map((line,i)=>{
        const startOffset=offset;
        offset+=Array.from(line).length+(i+1<lines.length ? 1 : 0);
        return {startOffset,endOffset:offset,blockType:i===lines.length-1 ? type : 'text',startsCaption:i===lines.length-1};
    });
    const source={pageText:lines.join('\n'),blocks};
    const row={id:'0-0',original:lines.join(' '),
        translation:'🔬 在2.0 V下试样保留了89.1%。'+ticks+' 响应（V） 对照 0 2 4 6 8 响应（V） 对照 图3 光学响应。',
        paragraph:true,terms:[{en:'89.1%',zh:'89.1%'},{en:'Response (V)',zh:'响应（V）'},{en:'Fig. 3',zh:'图3'}]};
    return {source,row,chart};
}

test('figure ticks split at verified bilingual edges; body, caption, terms and UTF-16 offsets are lossless',()=>{
    for (const ticks of ['0 10 20 30 40','+1.0 +1.5 +2.0 +2.5 +3.0']) {
        const {source,row,chart}=plottedPage({ticks});
        const parts=structuredRows([row],source);
        assert.deepEqual(parts.map(r=>r.role),['body','figureLabels','caption']);
        assert.equal(parts[1].figureLabel,'Fig. 3');
        for (const [text,key] of [['original','originalRange'],['translation','translationRange']]) {
            assert.equal(parts.map(r=>r[text]).join(''),row[text]);
            for (const r of parts) assert.equal(r[text],row[text].slice(r[key].location,r[key].location+r[key].length));
        }
        assert.deepEqual(parts.flatMap(r=>r.terms),row.terms);
        assert(parts.every(r=>r.sourceUnit===row.id));
        assert(parts[0].translation.includes('2.0 V') && parts[0].translation.includes('89.1%'));
        assert(parts[2].translation.startsWith('图3'));
        const standalone={...row,id:'0-1',original:chart.join(' '),translation:parts[1].translation.trim(),terms:[]};
        const full=structuredRows([standalone],source)[0];
        assert.equal(full.role,'figureLabels');assert.equal(full.id,standalone.id);
        assert.equal(full.original,standalone.original);assert.equal(full.translation,standalone.translation);
    }
});

test('tables, scientific results, weak plot evidence and ambiguous translated boundaries stay visible',()=>{
    const {source,row}=plottedPage();
    function unchanged(r,s) {
        const output=structuredRows([r],s);
        assert.equal(output.length,1);assert.equal(output[0].id,r.id);
        assert.notEqual(output[0].role,'figureLabels');assert.equal(output[0].translation,r.translation);
        assert.equal(output[0].original,r.original);assert.deepEqual(output[0].terms,r.terms);
    }
    unchanged(row,{...source,readingOrder:'table_layout'});
    unchanged(row,{...source,readingOrder:'content_stream + table_layout'});
    unchanged(row,{...source,blocks:source.blocks.map((b,i)=>i===3 ? {...b,blockType:'table'} : b)});
    for (const options of [{heading:'Table 3. Measured values.'},{type:'text'},{ticks:'3.9 9.2 2.1 12.8'},
        {inside:['The foil retained 72.8%']},{inside:['Unknown sample-specific observation']},
        {inside:['Table 2 Measured XRD values']}]) {
        const other=plottedPage(options);unchanged(other.row,other.source);
    }
    unchanged({...row,translation:row.translation.replace('0 10 20 30 40','0 10 22 30 40')},source);
    unchanged({...row,translation:row.translation.replace('0 2 4 6 8','0 2 9 6 8')},source);
    unchanged({...row,translation:row.translation.replace('对照 图3','对照 64.12% 图3')},source);
    unchanged({...row,translation:row.translation+' 0 10 20 30 40'},source);
    unchanged({...row,translation:row.translation.replace('图3','图30')},source);
    unchanged({...row,terms:[...row.terms,{en:'Control Fig. 3',zh:'对照 图3'}]},source);
});

test('existing cached and split unit IDs resolve phrase alignment locally without recaching or a model call',async t=>{
    const {h,state,events,args,root}=await fixture(t);
    const {source,row}=plottedPage();
    state.pageText=source.pageText;state.blocks=source.blocks;
    const batches=readingBatches(source);
    const key=createHash('sha256').update(JSON.stringify([3,args.projectId,args.documentId,args.indexRevision,args.page,batches])).digest('hex');
    const cache=path.join(root,'reading-cache',key+'.json'),bytes=JSON.stringify([[row]]);
    await fs.mkdir(path.dirname(cache),{recursive:true});await fs.writeFile(cache,bytes);
    const result=await h.literatureReadingPage(args);
    const align=(unit,language,selection)=>h.literatureAlignSelection({...args,unit,language,selection});
    const [body,chart,caption]=result.rows;
    assert.deepEqual(await align(body.id,'en','89.1%'),{text:'89.1%'});
    assert.deepEqual(await align(chart.id,'zh','响应（V）'),{text:'Response (V)'});
    assert.deepEqual(await align(caption.id,'en','Fig. 3'),{text:'图3'});
    assert.deepEqual(await align(row.id,'zh','图3'),{text:'Fig. 3'});
    assert.deepEqual(await align(body.id,'en','Response (V)'),{});
    assert.equal(await fs.readFile(cache,'utf8'),bytes);assert.equal(events.length,0);
});

test('a caption block and model tag cannot turn following prose into a figure legend',()=>{
    const caption = 'Fig. 4 | Current response.';
    const prose = 'Similarly, the formation energy became more exergonic and changed to −3.56 eV.';
    const pageText = caption+'\n'+prose;
    const rows=[{original:caption,translation:'图 4 电流响应。',role:'caption'},
        {original:prose,translation:'类似地，形成能变为 −3.56 eV。',role:'caption'}];
    const source={pageText,blocks:[{startOffset:0,endOffset:[...pageText].length,blockType:'caption',startsCaption:true}]};
    assert.deepEqual(structuredRows(rows,source).map(row=>row.role),['caption','body']);
});

test('a bilingual selection matches a contiguous scientific phrase offline even with reordered quantities',async t=>{
    const {h,state,events,args,root}=await fixture(t);
    const original='The sample delivered a capacity of 170.7 mAh at 27.4 mA and retained 81.8% after 200 cycles.';
    const translation='样品在27.4 mA下的容量为170.7 mAh，200次循环后保持率为81.8%。';
    state.pageText=original;state.blocks=[];
    const key=createHash('sha256').update(JSON.stringify([3,args.projectId,args.documentId,args.indexRevision,args.page,[original]])).digest('hex');
    const cache=path.join(root,'reading-cache',key+'.json');
    await fs.mkdir(path.dirname(cache),{recursive:true});
    await fs.writeFile(cache,JSON.stringify([[{id:'0-0',original,translation,terms:[],role:'body'}]]));
    const selection=translation.slice(3,-1);
    const result=await h.literatureAlignSelection({...args,unit:'0-0',language:'zh',selection,offset:3,allowModel:false});
    assert.deepEqual(result,{text:'170.7 mAh at 27.4 mA and retained 81.8%'});
    assert.deepEqual(await h.literatureAlignSelection({...args,unit:'0-0',language:'zh',selection,offset:4,allowModel:false}),{});
    assert.equal(events.length,0);
});
test('automatic translation, shared cache, and phrase alignment also work for previous subscriptions',async t=>{
    const {h,events,state,args}=await fixture(t);
    assert.equal((await h.literatureReadingPage(args)).complete,false);
    const result=await Promise.all([1,2,3].map(()=>h.literatureReadingPage({...args,translate:true})));
    assert.equal(events.length,1);assert.deepEqual(result[0].rows,result[2].rows);
    assert.deepEqual(result[0].rows.map(v=>v.translation),units.map(v=>v.zh));
    assert.equal((await h.literatureReadingPage({...args,translate:true})).complete,true);
    const align=(language,selection)=>h.literatureAlignSelection({...args,unit:'0-0',language,selection});
    assert.deepEqual(await align('en','specimen'),{text:'样品'});assert.deepEqual(await align('zh','样品'),{text:'specimen'});
    assert.equal(events.length,1);
    assert.deepEqual(await align('en','held'),{text:'保温'});assert.deepEqual(await align('en','held'),{text:'保温'});
    assert.equal(events.length,2);
    state.bad=true;
    const partial=await h.literatureReadingPage({...args,indexRevision:'rev2',translate:true});
    assert.equal(partial.remainingUnits,1);
    state.subscription=true;state.bad=false;
    const before=events.length;
    assert.deepEqual((await h.literatureReadingPage({...args,translate:true})).rows,result[0].rows);
    assert.equal(events.length,before);
    assert((await h.literatureReadingPage({...args,indexRevision:'rev2',translate:true})).complete);
    assert.equal(events.length,before+1);
});
test('reader RAG pins the document revision, validates literal evidence and declines invented source quotes',async t=>{
    const {h,state,args}=await fixture(t);
    const ask=()=>h.literatureAskReader({...args,question:'箔材在多少度下保温？'});
    state.subscription=true;
    const result=await ask();
    assert.equal(result.citations[0].page,2);assert.equal(result.citations[0].quote,units[1].original);
    assert.equal(result.citations[0].indexRevision,'rev1');
    state.bad=true;assert.deepEqual((await ask()).citations,[]);
});
test('reader identifies missing evidence in the question and completes clipped quotes only within their original block',async t=>{
    const {h,state,args}=await fixture(t);
    const ask=()=>h.literatureAskReader({...args,question:'是否有低温条件下的循环记录？'});
    state.reply={citations:[],missing:['低温条件下的循环记录','unverified 44%']};
    const missing=await ask();
    assert.match(missing.answer,/低温条件下的循环记录/);assert.doesNotMatch(missing.answer,/44%/);
    assert.deepEqual(missing.citations,[]);
    state.passage='The foil was held at 60 °C during';
    state.reply={answer:'60 °C',citations:[{id:0,quote:state.passage}]};
    state.pageText=state.passage+' the measurement. Another result follows.';
    assert.equal((await ask()).citations[0].quote,state.passage+' the measurement.');
    state.blocks=[{startOffset:0,endOffset:state.passage.length},{startOffset:state.passage.length,endOffset:state.pageText.length}];
    const cut=(await ask()).citations[0];
    assert.equal(cut.quote,state.passage);assert.equal(cut.excerpt,true);
});

test('one opening translates the entire paper with bounded parallel requests and reuses the cache', async t => {
    const directory=path.resolve(__dirname,'../build/reader-tests');
    await fs.mkdir(directory,{recursive:true});
    const root=await fs.mkdtemp(path.join(directory,'document-cache-'));
    t.after(()=>fs.rm(root,{recursive:true,force:true}));
    const sourceTexts=['An alloy has a uniform surface.','This is the figure caption.','References\n1. Indexed bibliography.',
        'The spectrum has a broad band.','Specimens were stable at ambient temperature.','The final sample was visibly fractured.'];
    const requests=[];
    let active=0,peak=0;
    const service={source:async args=>({page:args.page,indexRevision:'v1',
        pageText:sourceTexts[args.page-1],document:{pageCount:sourceTexts.length,
            pdfAttachment:{acquisition:{kind:'institution_browser',cloudAllowed:false}}}})};
    function attach() {
        const handlers={};
        installBilingualReader({root,handlers,library:async()=>service,completeJSON:async (messages,signal)=>{
            signal.throwIfAborted();
            const {segments}=JSON.parse(messages.at(-1).content);
            requests.push(segments.map(row=>row.text).join(' '));
            peak=Math.max(peak,++active);
            try {
                await new Promise(resolve=>setTimeout(resolve,75));
                return {units:segments.map(({id})=>({id,zh:'译文。',role:'body'}))};
            } finally {active--;}
        }});
        return handlers.literatureReadingPage;
    }
    const params={projectId:'library',documentId:'report',indexRevision:'v1',page:2};
    async function completed(read) {
        for(let attempt=0;attempt<100;attempt++){
            const state=await read({...params,prepare:true});
            if(state.preparation?.status==='completed')return state;
            assert.notEqual(state.preparation?.status,'paused',state.preparation?.issue);
            await new Promise(resolve=>setTimeout(resolve,10));
        }
        assert.fail('document preparation did not finish');
    }
    const read=attach();
    await Promise.all([read({...params,prepare:true}),read({...params,prepare:true})]);
    const result=await completed(read);
    assert.equal(result.preparation.completed,sourceTexts.length);
    assert.equal(result.rows.length,1);
    assert.equal(peak,4);
    assert.deepEqual(requests.slice().sort(),sourceTexts.filter((_,i)=>i!==2).sort());
    const reopened=attach();
    await completed(reopened);
    assert.equal(requests.length,5);
});

test('a missing sentence pauses its page while later pages finish and the failed page can retry',async t=>{
    const {root}=await fixture(t);
    const pages=['The first sample remained stable.','The second sample fractured.'];
    const handlers={};
    let failFirst=true;
    installBilingualReader({handlers,root,library:async()=>({source:async ({page})=>({
        page,pageText:pages[page-1],indexRevision:'v1',document:{pageCount:pages.length}})}),
        completeJSON:async messages=>{
            const {segments}=JSON.parse(messages.at(-1).content);
            return {units:failFirst && segments[0].text===pages[0] ? [] :
                segments.map(({id})=>({id,zh:'样品测试结果。'}))};
        }});
    const scope={projectId:'collection',documentId:'failed-page',indexRevision:'v1'};
    const read=(page,options={})=>handlers.literatureReadingPage({...scope,page,...options});
    async function until(page,predicate){
        for(let i=0;i<100;i++){
            const state=await read(page);
            if(predicate(state)) return state;
            await new Promise(resolve=>setTimeout(resolve,5));
        }
        assert.fail('translation preparation did not settle');
    }
    await read(1,{prepare:true});
    const second=await until(2,value=>value.preparation?.status==='completed');
    assert.equal(second.complete,true);
    assert.equal(second.preparation.completed,1);
    const first=await read(1);
    assert.equal(first.complete,false);
    assert.equal(first.preparation.status,'paused');
    failFirst=false;
    await read(1,{prepare:true,retry:true});
    const retried=await until(1,value=>value.preparation?.status==='completed');
    assert.equal(retried.complete,true);
    assert.equal(retried.preparation.completed,2);
});

test('a failed sentence cannot hold back later text on the same page and a retry requests just that sentence',async t=>{
    const {root,args}=await fixture(t);
    const first='The first electrode was polished.', second='The second electrode was measured.';
    const source={page:1,indexRevision:args.indexRevision,pageText:first+' '+second,document:{pageCount:1}};
    const handlers={}, requests=[];
    let available=false;
    installBilingualReader({root,handlers,library:async()=>({source:async()=>source}),completeJSON:async messages=>{
        const {segments}=JSON.parse(messages.at(-1).content);
        requests.push(segments.map(s=>s.text));
        if (!available && segments.some(s=>s.text===first)) return {units:[]};
        return {units:segments.map(s=>[s.id,s.text===first ? '已抛光第一片电极。' : '已测量第二片电极。'])};
    }});
    const read=options=>handlers.literatureReadingPage({...args,...options});
    async function until(predicate) {
        for(let n=0;n<100;n++) {
            const page=await read();
            if(predicate(page))return page;
            await new Promise(resolve=>setTimeout(resolve,5));
        }
        assert.fail('page preparation did not settle');
    }
    await read({prepare:true});
    const partial=await until(page=>page.preparation?.status==='paused');
    assert.deepEqual(partial.rows.map(r=>r.original),[second]);
    assert.equal(partial.preparation.missingUnits,1);
    assert.deepEqual(requests,[[first,second],[first],[second]]);
    available=true;
    await read({prepare:true,retry:true});
    assert.equal((await until(page=>page.complete)).rows.length,2);
    assert.deepEqual(requests.at(-1),[first]);
});

test('a transient empty translation is repaired automatically without another page opening',async t=>{
    const {root,args}=await fixture(t);
    const source={page:1,indexRevision:'r',pageText:'The sample was weighed.'};
    const handlers={};let calls=0;
    installBilingualReader({root,handlers,library:async()=>({source:async()=>source}),completeJSON:async messages=>{
        const {segments}=JSON.parse(messages.at(-1).content);
        return {units:[[segments[0].id,++calls===1?'':'称量了样品。']]};
    }});
    const page=await handlers.literatureReadingPage({...args,translate:true});
    assert.equal(page.complete,true);
    assert.equal(page.rows[0].translation,'称量了样品。');
    assert.equal(calls,2);
});

test('printed method headings split both the translation request and an older fused cache',async t=>{
    const {root,args}=await fixture(t);
    const label='Zero-gap CO electrolyser experiments', body='Gas was supplied to the cathode.';
    const pageText=[label,body,'TEA','The TEA model was calibrated.'].join('\n');
    const source={page:1,indexRevision:args.indexRevision,pageText,path:'/fixture.pdf'};
    const headers=[label,'TEA'];
    const key=createHash('sha256').update(JSON.stringify([3,args.projectId,args.documentId,args.indexRevision,1,readingBatches(source)])).digest('hex');
    const cache=path.join(root,'reading-cache',key+'.json');
    await fs.mkdir(path.dirname(cache),{recursive:true});
    await fs.writeFile(cache,JSON.stringify([[
        {id:'0-0',original:label+' '+body,translation:'零间隙CO电解槽实验：向阴极供气。',role:'body'},
        {id:'0-1',original:'TEA The TEA model was calibrated.',translation:'TEA TEA模型已校准。',role:'heading'}
    ]]));
    let geometry=0;
    const service={source:async request=>{
        if (!request.readPrintedHeadings) return source;
        geometry++;return {...source,readingHeadings:headers};
    }};
    const handlers={};installBilingualReader({root,handlers,library:async()=>service,completeJSON:async()=>assert.fail('offline repair')});
    const result=await handlers.literatureReadingPage(args);
    assert.equal(result.complete,true);
    assert.deepEqual(result.rows.map(r=>[r.original,r.translation,r.role]),[
        [label,'零间隙CO电解槽实验','heading'],[body,'向阴极供气。','body'],
        ['TEA','TEA','heading'],['The TEA model was calibrated.','TEA模型已校准。','body']]);
    const counterpart=await handlers.literatureAlignSelection({...args,unit:result.rows[0].id,language:'en',selection:label,allowModel:false});
    assert.equal(counterpart.text,'零间隙CO电解槽实验');
    assert.equal(geometry,1);
});

test('a verified multi-panel plot keeps solvent legends and scale factors outside the translation request',()=>{
    const {source}=plottedPage({inside:['a d g','ACN','DME','DMF','DMSO','× 10−2','−4 −3 −2 −1'],heading:'Fig. 3 | Water solvation.'});
    const units=translationPlan(source,readingBatches(source)).flat();
    assert.deepEqual(units.map(s=>s.text),['🔬 At 2.0 V the sample retained 89.1%.','Fig. 3 | Water solvation.']);
    assert.equal(alignedRows([{id:'x',text:'ACN DME DMF DMSO PC'}],{units:[['x','ACN DME DMF DMSO PC']]})[0].translation,'ACN DME DMF DMSO PC');
    assert.throws(()=>alignedRows([{id:'x',text:'The constants were obtained using experimental equilibrium data.'}],
        {units:[['x','这些常数 were obtained using experimental equilibrium data.']]}),/原文句子/);
});

test('consecutive translations shifted to a neighboring measurement are rejected while verified edges survive',()=>{
    const segments=[11,22,33,44,55,66].map((n,i)=>({id:String(i),text:'The sample was measured at '+n+' mV.'}));
    const units=[11,33,44,55,66,66].map((n,i)=>[String(i),'样品在 '+n+' mV 下测量。']);
    const rows=alignedRows(segments,{units},new Map(),true);
    assert.deepEqual(rows.map(r=>r.id),['0','5']);
});

test('reopening a partial page requests only missing sentences and reuses completed text',async t=>{
    const {root}=await fixture(t);
    const body='The specimen remained stable during heating. The sample fractured during compression.';
    const requests=[];
    function connect() {
        const handlers={};
        installBilingualReader({handlers,root,library:async()=>({source:async()=>({page:1,pageText:body,indexRevision:'r1'})}),
            completeJSON:async messages=>{
                const {segments}=JSON.parse(messages.at(-1).content);
                requests.push(segments);
                return {units:[{id:segments[0].id,zh:requests.length===1?'试样在加热时保持稳定。':'试样在压缩时断裂。'}]};
            }});
        return handlers.literatureReadingPage;
    }
    const args={projectId:'project',documentId:'partial-batch',indexRevision:'r1',page:1,translate:true};
    const partial=await connect()(args);
    assert.equal(partial.remainingUnits,1);
    assert.equal(partial.rows.length,1);
    const read=connect();
    const done=await read(args);
    assert.equal(done.complete,true);
    assert.deepEqual(done.rows.map(row=>row.translation),['试样在加热时保持稳定。','试样在压缩时断裂。']);
    assert.equal((await read(args)).complete,true);
    assert.deepEqual(requests.map(segments=>segments.map(segment=>segment.id)),[['0-0','0-1'],['0-1']]);
});

test('cached headlines are positioned separately from publication metadata and the following paragraph',()=>{
    const title='Pilot scale processing of layered cathodes';
    const heading='Coating and calendaring';
    const sentence='The coated electrodes were rolled before testing.';
    const doi='https://doi.org/10.1234/pilot';
    const rows=[
        {id:'0-0',original:doi+' Review article '+title,translation:doi+' 综述文章 层状正极的中试加工',role:'title'},
        {id:'0-1',original:heading+' '+sentence,translation:'涂布与辊压 涂布后的电极在测试前经过辊压。',role:'heading'},
        {id:'0-2',original:'Raman and electron microscopy confirmed the observations.',translation:'拉曼和电子显微分析证实了观察结果。',role:'note'},
    ];
    const source={document:{title},pageText:[doi,'Review article',title,heading,sentence,rows[2].original].join('\n')};
    const structured=structuredRows(rows,source);
    assert.deepEqual(structured.map(row=>[row.original,row.translation,row.role]),[
        [title,'层状正极的中试加工','title'],[heading,'涂布与辊压','heading'],
        [sentence,'涂布后的电极在测试前经过辊压。','body'],[rows[2].original,rows[2].translation,'body'],
    ]);
    assert.equal(structured[2].paragraph,true);
    for(const row of structured.slice(0,3)){
        const parent=rows.find(item=>item.id===row.sourceUnit);
        assert.equal(parent.original.slice(row.originalRange.location,row.originalRange.location+row.originalRange.length),row.original);
    }
});

test('cached citation markers are restored and only copied English needs a new request',async t=>{
    const {root}=await fixture(t);
    const pageText='The sample held its capacity during discharge26. A cost review was conducted with an average electricity price of twenty cents.';
    const requests=[];
    const handlers={};
    installBilingualReader({handlers,root,library:async()=>({source:async()=>({page:1,pageText,indexRevision:'r1'})}),
        completeJSON:async messages=>{
            const {segments}=JSON.parse(messages.at(-1).content);
            requests.push(segments.map(segment=>segment.id));
            if(requests.length===1) return {units:[['0-0','样品在放电中保持容量{{26}}。'],
                ['0-1','进行成本分析 with an average electricity price of twenty cents。']]};
            return {units:[['0-1','以平均每度电二十美分计算成本。']]};
        }});
    const args={projectId:'project',documentId:'mixed-language',page:1,translate:true};
    const partial=await handlers.literatureReadingPage(args);
    assert.equal(partial.complete,false);
    assert.equal(partial.rows[0].translation,'样品在放电中保持容量[26]。');
    const result=await handlers.literatureReadingPage(args);
    assert.equal(result.complete,true);
    assert.deepEqual(requests,[['0-0','0-1'],['0-1']]);
});

test('currency-delimited English stays translatable while inline TeX is restored verbatim',async t=>{
    const {root}=await fixture(t);
    const pageText='The cost fell from US$2.13 to US$1.63 per kg while $x^2 + y^2$ remained fixed.';
    const handlers={};
    installBilingualReader({handlers,root,library:async()=>({source:async()=>({page:1,pageText,indexRevision:'r1'})}),
        completeJSON:async messages=>{
            const {segments}=JSON.parse(messages.at(-1).content);
            assert.deepEqual(segments,[{id:'0-0',text:'The cost fell from US$2.13 to US$1.63 per kg while {{0}} remained fixed.'}]);
            return {units:[['0-0','每千克成本从 US$2.13 降至 US$1.63，而 {{0}} 保持固定。']]};
        }});
    const result=await handlers.literatureReadingPage({projectId:'p',documentId:'currency',page:1,translate:true});
    assert.equal(result.complete,true);
    assert.equal(result.rows[0].translation,'每千克成本从 US$2.13 降至 US$1.63，而 $x^2 + y^2$ 保持固定。');
});

test('variable stoichiometry and printed citations survive translation and cache reuse',async t=>{
    const {root}=await fixture(t);
    const formula='LiNi xCoyMn1−x−yO2';
    const pageText=`The electrode contains ${formula} [3–11] and LiCoO 2. Cycling stability improved12.`;
    const handlers={};
    let calls=0;
    installBilingualReader({handlers,root,library:async()=>({source:async()=>({page:1,pageText,indexRevision:'r1',
        citationAnchors:[{before:'Cycling stability improved',text:'12'}]})}),completeJSON:async messages=>{
        calls++;
        const {segments}=JSON.parse(messages.at(-1).content);
        assert.deepEqual(segments.map(segment=>segment.text),[
            'The electrode contains {{0}} {{1}} and {{2}}.','Cycling stability improved{{0}}.'
        ]);
        return {units:[[segments[0].id,'电极含{{0}}{{1}}和{{2}}。'],[segments[1].id,'循环稳定性改善{{0}}。']]};
    }});
    const args={projectId:'p',documentId:'chemical',page:1,translate:true};
    const translated=await handlers.literatureReadingPage(args);
    assert.equal(translated.complete,true);
    assert.deepEqual(translated.rows.map(row=>row.translation),[`电极含${formula}[3–11]和LiCoO 2。`,'循环稳定性改善12。']);
    assert.deepEqual((await handlers.literatureReadingPage(args)).rows,translated.rows);
    assert.equal(calls,1);
});
