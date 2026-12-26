'use strict';

const normalize=value=>String(value||'').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu,' ').trim();
const temperature={
    mention:/温度|\btemperature\b/iu,
    evidence:/[+−-]?\d+(?:\.\d+)?\s*(?:°\s*[CF]|℃|℉|degrees?\s+(?:Celsius|Fahrenheit)|摄氏度|华氏度)(?![a-z])/iu,
    queries:['degrees Celsius','temperature control water bath chamber','°C temperature','温度 摄氏度'],
};
const genericPaper=/(?:^|[，。；！!?;\n])\s*(?:请|先|帮我|想知道)?\s*(?:对照|参考|核对|查看|看看|结合|按|照|读)?\s*(?:(?:这|那)(?:篇|份)|该)?(?:论文|文献|文章)(?:中|里|写|记|提到|报|说|给)|\b(?:the|this|that) (?:paper|article|study)\b.{0,28}\b(?:says?|reports?|states?|lists?|measured|temperature)\b/iu;
const demonstrative=/(?:(?:这|那)(?:篇|份)|该)(?:论文|文献|文章)|(?:上面|刚才|之前)(?:那篇|这篇)|\b(?:this|that|previous) (?:paper|article|study)\b/iu;
const multiple=/(?:其他|另外|另一|两|多|各|分别).{0,6}(?:篇|论文|文献)|\b(?:other|another|both|several|multiple) (?:papers?|articles?|studies)\b/iu;
const chineseCounts='零一二三四五六七八九十';
const chineseCountPattern='一二两三四五六七八九十';
const englishCounts='zero one two three four five six seven eight nine ten eleven twelve'.split(' ');
const countPattern=`(?:[1-9]\\d{0,2}|${englishCounts.slice(1).join('|')})`;
const specimen=/试片|试样|样品|样本|\b(?:coupons?|specimens?|samples?|tiles?)\b/iu;
const comparison=/同一|一块|一片|一个|不同|独立|重复|\b(?:same|one|separate|independent|repeats?|repeated)\b/iu;
const specimenDesign=/(?:同一[块片个份]?|一[块片个份]|单[块片个份]|不同|独立|各|每[块片个份]?)(?:的)?(?:试片|试样|样品|样本)|\b(?:same|one|single|separate|different|independent|each) (?:\w+ ){0,2}(?:coupons?|specimens?|samples?|tiles?)\b|\b(?:per|for each) (?:coupon|specimen|sample|tile)\b/iu;

function measurementCount(text){
    text=text.normalize('NFKC');
    if(!specimen.test(text)||!comparison.test(text))return null;
    const numeral=text.match(/(?:论文|文献|文章)(?:中|里)?的?[^,。!?\n]{0,14}?(?<![0-9一二两三四五六七八九十])([0-9]+|[一二两三四五六七八九十]+)\s*次(?:技术|重复|独立)?(?:测量|测试|实验)/u)?.[1];
    const chinese=numeral?.replaceAll('两','二').match(/^([一二三四五六七八九])?(十)?([一二三四五六七八九])?$/u);
    const count=chinese?.[2]?(chinese[1]?chineseCounts.indexOf(chinese[1]):1)*10+(chinese[3]?chineseCounts.indexOf(chinese[3]):0):
        Number(numeral)||chineseCounts.indexOf(numeral?.replace('两','二')||'零');
    if(count>0&&count<1000)return count;
    const english=text.match(new RegExp(`\\b(?:paper|article|study)\\b[^.!?\\n]{0,44}?\\b(${countPattern}) (?:technical |repeated |independent )?(?:measurements?|tests?|readings?|replicates?)\\b`,'iu'))?.[1];
    return english?Number(english)||englishCounts.indexOf(english.toLowerCase()):null;
}

function specimenMeasurement(count){
    const tokens=[String(count),englishCounts[count]].filter(Boolean);
    const quantifier=`\\b(?:${tokens.join('|')})\\b`;
    const tens=Math.floor(count/10),ones=count%10;
    const word=count<10?chineseCounts[count]:count<100?`${tens===1?'':chineseCounts[tens]}十${ones?chineseCounts[ones]:''}`:null;
    const chineseNumber=`(?:${[count,word,count===2?'两':null].filter(Boolean).join('|')})`;
    const measurement=new RegExp([
        `${quantifier}\\s+(?:(?:technical|repeated|independent|replicate)\\s+){0,2}(?:measurements?|tests?|readings?|replicates?)\\b`,
        `\\b(?:measur\\w+|test\\w*|repeat\\w*)\\s+${quantifier}\\s+times?\\b`,
        `(?<![\\d${chineseCountPattern}])${chineseNumber}\\s*次(?:技术|重复|独立)?(?:测量|测试|实验)`,
        `(?:重复|测量|测试|测)了?\\s*${chineseNumber}\\s*次`,
    ].join('|'),'iu');
    const queries=[...tokens.map(value=>`${value} technical repeated measurements coupon specimen sample`),
        'same coupon independent specimens repeated measurements', `${count}次测量 同一试片 独立试样`];
    const matches=page=>String(page||'').normalize('NFKC').split(/(?<=[.!?])\s+|[。！？]/u)
        .some(sentence=>measurement.test(sentence)&&specimenDesign.test(sentence));
    return {queries, measurement, matches};
}

function exactMention(text,document){
    const normalized=` ${normalize(text)} `,title=normalize(document.title),doi=normalize(document.doi);
    return Boolean(title.length>=6&&(normalized.includes(` ${title} `)||/\p{Script=Han}/u.test(title)&&normalized.includes(title))||doi&&normalized.includes(` ${doi} `));
}

function identity(document){
    return {documentId:document.id||document.documentId,title:document.title,doi:document.doi||''};
}

async function choosePaper({library,projectId,instruction,messages}){
    if(multiple.test(instruction)||/(?:别|不要|不用|不必|无需)(?:再)?(?:引用|用|读|看|选)\s*《|\b(?:don't|do not) (?:select|use|cite|read)\b/iu.test(instruction))return {};
    const previous=messages.findLast(row=>row.role==='assistant'&&row.kind==='agent');
    const ordinal=instruction.trim().match(/^(?:就|用|选|选用)?第([123一二三])(?:篇|个)(?:$|[\s。！!，,：:])/u);
    const position=ordinal&&({'一':1,'二':2,'三':3}[ordinal[1]]??Number(ordinal[1]));
    const option=position&&previous?.literatureChoices?.projectId===projectId&&previous.literatureChoices.documents[position-1];
    const named=instruction.match(/10\.\d{4,9}\/[^\s\]）),。；;]+/iu)?.[0]||instruction.match(/《([^》]{6,})》/u)?.[1];
    const documents=(await library.documents({projectId,limit:150,...(named?{query:named}:{})})).items||[];
    const exact=documents.filter(document=>exactMention(instruction,document));
    if(exact.length===1)return {selected:identity(exact[0]),explicit:true};
    if(exact.length>1)return {};
    async function currentDocument(reference){
        if(!reference)return null;
        const visible=documents.find(document=>document.id===reference.documentId);
        if(visible)return identity(visible);
        const source=await library.source({projectId,documentId:reference.documentId,page:1,evidenceOnly:true}).catch(()=>null);
        return source?.document?identity(source.document):null;
    }
    const chosen=await currentDocument(option);
    if(chosen)return {selected:chosen,explicit:true};
    const count=measurementCount(instruction);
    if(count||genericPaper.test(instruction)||demonstrative.test(instruction)){
        const relevant=messages.findLast(row=>row.role==='assistant'&&
            (row.literatureTarget?.projectId===projectId||row.citations?.some(citation=>citation.projectId===projectId)));
        let anchor=relevant?.literatureTarget?.projectId===projectId?relevant.literatureTarget:null;
        if(!anchor&&relevant?.citations){
            const question=messages.find(row=>row.role==='user'&&row.runId===relevant.runId);
            const exactPrior=relevant.citations.filter(citation=>citation.projectId===projectId&&exactMention(question?.text,citation));
            if(new Set(exactPrior.map(item=>item.documentId)).size===1)anchor=exactPrior[0];
        }
        const prior=await currentDocument(anchor);
        if(prior)return {selected:prior};
    }
    const repeat=count&&specimenMeasurement(count);
    if(!repeat&&(!genericPaper.test(instruction)||!temperature.mention.test(instruction)))return {};
    const queries=repeat?.queries||temperature.queries;
    const {items}=await library.search({projectId,queries,limit:30,retrieval:'hybrid',distinctPages:true});
    const candidates=new Map();
    for(const hit of items){
        if(candidates.has(hit.documentId)||!(repeat?.measurement||temperature.evidence).test(hit.excerpt))continue;
        const source=await library.source({projectId,documentId:hit.documentId,page:hit.page,indexRevision:hit.indexRevision,expectedSha256:hit.sha256,evidenceOnly:true}).catch(()=>null);
        if(!source)continue;
        if(repeat?!repeat.matches(source.pageText):!temperature.evidence.test(source.pageText))continue;
        candidates.set(hit.documentId,{...identity(source.document),...(repeat?{matchingPage:hit.page}:{})});
        if(candidates.size===3)break;
    }
    if(repeat&&candidates.size===1)return {selected:candidates.values().next().value};
    return candidates.size>1?{choices:[...candidates.values()],...(repeat?{count}:{measurement:temperature.evidence})}:{};
}

function clarification({choices,measurement,count},snapshot,instruction){
    const clean=value=>String(value||'').replace(/[\[\]<>`\r\n]/g,' ').trim();
    const records=(measurement?snapshot?.records||[]:[]).flatMap(record=>{
        const passage=String(record.notes||'').match(/[^。！？;；\n]*[。！？;；]?/gu)?.find(part=>measurement.test(part));
        return passage?[`- ${clean(record.title)}（v${record.revision}）原记：${clean(passage)}`]:[];
    });
    const chinese=/\p{Script=Han}/u.test(instruction);
    const query=count?(chinese?`以下论文都报告了 ${count} 次测量。你想核对哪一篇？`:`Several papers report ${count} measurements. Which one should I check?`):
        (chinese?'以下论文都报告了温度。请指定要对照哪一篇。':'More than one paper reports temperature. Which article should I compare?');
    return [...records,query,...choices.map((paper,index)=>`${index+1}. ${clean(paper.title)}`)].join('\n');
}

module.exports={choosePaper,clarification,measurementCount,specimenMeasurement};
