const {test}=require('node:test'),assert=require('node:assert/strict'),{createRegistry,findCitation}=require('../../app/literature/literature-context.cjs');
const hit={projectId:'project-a',documentId:'paper-a',page:3,chunkId:'chunk-a',sha256:'a'.repeat(64),title:'Synthetic paper',text:'An observation under explicitly described conditions.'};
test('alternate citation links use real source locators and validate visible page labels',()=>{
 const r=createRegistry({projectId:'project-a',runId:'run-a'});r.add(hit);
 const out=r.finalize('[第3页](citation:L1)');
 assert.equal(out.citations.length,1);
 assert(!out.text.includes('citation:'));
 assert(out.text.includes('research-assistant://literature/'));
 assert(r.pageConflicts('[第99页](citation:L1)').length);
 assert(r.finalize('[第99页](citation:L1)').unverified.length);
 for(const text of ['[原文](citation:L999)','[原文](citation:invented)']){
  const invalid=r.finalize(text);
  assert.equal(invalid.citations.length,0);
  assert(invalid.unverified.length);
  assert(!invalid.text.includes('citation:'));
 }
});
test('publisher links cannot misdirect a verified PDF citation to another paper',()=>{
 const r=createRegistry({projectId:'project-a',runId:'run-a'});
 r.add({...hit,doi:'10.1234/correct'});
 const answer='观察结果 [L1]。 [论文页面](https://publisher.example/wrong-paper)。';
 assert.deepEqual(r.sourceLinkConflicts(answer),['external-source-link-unverified']);
 const out=r.finalize(answer);
 assert(!out.text.includes('publisher.example'));
 assert.equal(out.citations.length,1);
 assert(out.text.includes('research-assistant://literature/'));
 assert.deepEqual(out.unverified,['external-source-link-unverified']);
 const verified='结果 [L1]。 [DOI](https://doi.org/10.1234/correct)';
 assert.deepEqual(r.sourceLinkConflicts(verified),[]);
 assert(r.finalize(verified).text.includes('https://doi.org/10.1234/correct'));
 assert(r.sourceLinkConflicts('结果 [L1] https://doi.org/10.1234/wrong').length);
 assert.equal(r.finalize('工具网站 https://example.org').text,'工具网站 https://example.org');
});
test('citations originate from project-scoped immutable page evidence and deduplicate',()=>{const r=createRegistry({projectId:'project-a',runId:'run-a'});assert.equal(r.add(hit).citation,'[L1]');assert.equal(r.add(hit).citation,'[L1]');assert.equal(r.count,1);assert.throws(()=>r.add({...hit,projectId:'project-b'}));assert.throws(()=>r.add({...hit,sha256:''}));assert.throws(()=>r.add({...hit,page:0}));const out=r.finalize('Evidence [L1](https://untrusted.example). Unknown [L9].');assert.equal(out.citations.length,1);assert.deepEqual(out.unverified,['L9']);assert(!out.text.includes('https://'));assert(out.text.includes('research-assistant://literature/'));assert(out.text.includes('引用未核验'));assert(!JSON.stringify(out).includes('path'));});

test('joint evidence rejects altered quantities while keeping verified record excerpts and equivalent notation',async()=>{
 const {reviewJointEvidence}=require('../../app/literature/joint-evidence-review.cjs');
 const excerpt='The median resistance increase was 8 ohms when tested.';
 const validRecord={record:1,quote:'环境温度 25 °C'};
 const invalidRecord={record:1,quote:'环境温度 95 °C'};
 const source={marker:'L1',title:'Synthetic',page:3,excerpt,qualityWarnings:[]};
 let attempts=0;
 const request=async body=>{
  attempts++;
  if(attempts===2)assert.match(body.messages[0].content,/earlier result missed the required format/);
  return {choices:[{finish_reason:'stop',message:{content:JSON.stringify(attempts===1?{assessment:[]}:{
   assessment:[],columnStats:[],recordFacts:[validRecord,invalidRecord],
   findings:[
    {marker:'L1',quote:excerpt,claim:'作者报告电阻增量中位数为8000欧姆。'},
    {marker:'L1',quote:excerpt,claim:'作者报告电阻增量中位数为8.00欧姆。'}
   ]})}}]};
 };
 const result=await reviewJointEvidence({instruction:'核对实验记录和论文的数值',draft:'',sources:[source],computed:[],snapshot:{
  dataset:{title:'无关原表',rows:3,fields:['x','y']},
  records:[{title:'H17',revision:2,status:'running',notes:'本次测量环境温度 25 °C。'}],analyses:[]
 },request});
 assert.match(result.text,/H17（v2，running）原记：环境温度 25 °C/);
 assert.match(result.text,/为8\.00欧姆。 \[L1\]/);
 assert.doesNotMatch(result.text,/95 °C|8000欧姆|3 行，2 列/);
 assert.deepEqual(result.quotes,[{marker:'L1',quote:excerpt}]);
 assert.equal(attempts,2);
});

test('joint evidence needs the passage on the reopened physical page, not just the retrieval window',async()=>{
 const {reviewJointEvidence,containsQuote}=require('../../app/literature/joint-evidence-review.cjs');
 const excerpt='The median resistance increase was 8 ohms when tested.';
 const sources=[{marker:'L1',title:'Indexed paper',page:1,excerpt,qualityWarnings:[]},{marker:'L2',title:'Indexed paper',page:2,excerpt,qualityWarnings:[]}];
 const pages={L1:'The resistance was not measured in this protocol.',L2:'The median resistance increase was 8\nohms when tested.'};
 const result=await reviewJointEvidence({instruction:'核对论文的原文页',draft:'',sources,computed:[],snapshot:{dataset:{title:'样本',rows:3,fields:['x']},records:[],analyses:[]},
  verifyQuote:async(marker,quote)=>containsQuote(pages[marker],quote),request:async()=>({choices:[{finish_reason:'stop',message:{content:JSON.stringify({assessment:[],findings:sources.map(({marker})=>({marker,quote:excerpt,claim:'作者报告电阻增量中位数为8欧姆。'}))})}}]})});
 assert.deepEqual(result.quotes,[{marker:'L2',quote:excerpt}]);
 assert.doesNotMatch(result.text,/\[L1\]/);
});

test('paper lookup and reviewable proposal accept ordinary phrasing without treating local record reads as papers',()=>{
 const {needsPaperEvidence,wantsExperimentProposal}=require('../../app/literature/joint-evidence-review.cjs');
 assert.equal(needsPaperEvidence('这篇文章的测试条件能用在我的数据上吗？请核对论文的参数。',true),true);
 assert.equal(needsPaperEvidence('这两个值先从原始记录核对，不要查论文。',true),false);
 assert.equal(needsPaperEvidence('把实验记录里的原文摘出来。',false),false);
 assert.equal(needsPaperEvidence('Cite the attached paper.', false), true);
 assert.equal(needsPaperEvidence('Please cite these linked articles.', false), true);
 assert.equal(needsPaperEvidence("Don't cite the attached paper.", true), false);
 assert.equal(needsPaperEvidence("Do not cite an attached article.", true), false);
 assert.equal(wantsExperimentProposal('给我一个能区分漂移原因的交叉验证方案。'),true);
 assert.equal(wantsExperimentProposal('请先讨论两种方法，不要给我方案。'),false);
});

test('a request to list selected records without templates does not create an experiment plan',()=>{
 const {wantsExperimentProposal}=require('../../app/literature/joint-evidence-review.cjs');
 assert(!wantsExperimentProposal('把归档记录藏起来，列出本次关联中目前可见的实验，不含方案模板。'));
 assert(wantsExperimentProposal('我想把这份建议放进实验计划但不确认已经做过，演练采纳后去哪看。'));
});

test('unnamed temperature evidence clarifies verified choices, then remembers the explicitly selected paper',async()=>{
 const {choosePaper,clarification}=require('../../app/literature/paper-scope.cjs');
 const documents=[{id:'ceramic',title:'Ceramic setup and stability'},{id:'battery',title:'Lifetime of battery cells'}];
 const pageText='The bath was held at 30 degrees Celsius.';
 const projectId='project-evidence';
 const library={documents:async()=>({items:documents}),search:async()=>({items:documents.map(document=>({documentId:document.id,page:2,indexRevision:'v1',sha256:'abcd',excerpt:pageText}))}),
  source:async args=>{assert.equal(args.expectedSha256,'abcd');return {document:documents.find(row=>row.id===args.documentId),pageText};}};
 const resolve=(instruction,messages=[])=>choosePaper({library,projectId,instruction,messages});
 const ambiguity=await resolve('对照论文写的温度和我这次记录。');
 assert.deepEqual(ambiguity.choices.map(item=>item.documentId),['ceramic','battery']);
 assert.match(clarification(ambiguity,{records:[{title:'实测',revision:2,notes:'环境温度 25 °C。'}]},'请用中文'),/25 °C[\s\S]*哪一篇/);
 const picked=await resolve('选第一篇。',[{role:'assistant',kind:'agent',literatureChoices:{projectId,documents:ambiguity.choices}}]);
 assert.equal(picked.selected.documentId,'ceramic');
 assert.equal((await resolve('这篇论文里的温度是多少？',[{role:'assistant',literatureTarget:{projectId,...picked.selected}}])).selected.documentId,'ceramic');
 assert.equal((await resolve('看看《Lifetime of battery cells》的温度。')).selected.documentId,'battery');
 assert.deepEqual(await resolve('不要用《Lifetime of battery cells》。'),{});
});

test('explicit quantity rewrites compare only with a verified original value',async()=>{
 const {reviewJointEvidence}=require('../../app/literature/joint-evidence-review.cjs');
 const excerpt='The median resistance increase was 8 ohms when tested.';
 const sources=[{marker:'L1',title:'Evidence',page:1,excerpt,qualityWarnings:[]}];
 const snapshot={dataset:{title:'Data',rows:4,fields:['Signal']},records:[],analyses:[]};
 const requestFor=claim=>async()=>({choices:[{finish_reason:'stop',message:{content:JSON.stringify({assessment:[],findings:[{marker:'L1',quote:excerpt,claim}]})}}]});
 const result=(instruction,{claim='原文报告 8 Ω。',verifyQuote}={})=>reviewJointEvidence({instruction,draft:'',sources,computed:[],snapshot,request:requestFor(claim),verifyQuote});
 const instruction='论文写的是 8 Ω，写成 8000 Ω 能挂原引文吗？';
 const rejectedClaim=await result(instruction,{claim:'可以把 8 Ω 写成 8000 Ω。'});
 assert.match(rejectedClaim.text,/8000 Ω 会改变数值/);
 assert.doesNotMatch(rejectedClaim.text,/可以把 8 Ω 写成/);
 assert.deepEqual(rejectedClaim.quotes,[{marker:'L1',quote:excerpt}]);
 const unavailable=await result(instruction,{verifyQuote:async()=>false});
 assert.doesNotMatch(unavailable.text,/8000 Ω 会改变数值/);
 assert.deepEqual(unavailable.quotes,[]);
 assert.match((await result('写成 8.00 欧姆还能用同一个引文吗？')).text,/数值相同[\s\S]*不会增加原文的测量精度/);
});

test('a requested local temperature range comes from selected statistics even without a model-supplied metric',()=>{
 const {renderLocalResults}=require('../../app/literature/joint-evidence-review.cjs');
 const snapshot={dataset:{title:'Data',rows:4,fields:['Signal','TempC']},analyses:[{result:{summary:[{field:'TempC',min:14,max:27}]}}]};
 const text=renderLocalResults(snapshot,[],'对照论文条件，求表里的温度范围。');
 assert.match(text,/TempC · 最小值 14/);
 assert.match(text,/TempC · 最大值 27/);
 assert.doesNotMatch(renderLocalResults({...snapshot,dataset:{...snapshot.dataset,fields:['TempC','Temperature']}},[],'求表里的温度范围。'),/最小值|最大值/);
 assert.doesNotMatch(renderLocalResults(snapshot,[],'求表里的温度 25 °C 以上的范围。'),/最小值|最大值/);
});

test('joint review recovers citations from a smaller reply while preserving the selected table header',async()=>{
 const {reviewJointEvidence}=require('../../app/literature/joint-evidence-review.cjs');
 const excerpt='Reported values apply only to the 530 nanometre filter.';
 let attempts=0;
 const result=await reviewJointEvidence({instruction:'先核对这版表头，再核对文献的原文页。',draft:'',sources:[{marker:'L1',title:'Spectral test',page:2,excerpt,qualityWarnings:[]}],computed:[],
  snapshot:{dataset:{title:'数据',rows:3,fields:['Signal','Gain']},records:[],analyses:[]},verifyQuote:async()=>true,request:async body=>{
   attempts++;
   if(attempts===3){assert.doesNotMatch(body.messages[1].content,/"dataset"|"draft"/);assert.equal(body.max_tokens,1000);}
   const review=attempts<3?{assessment:[]}:{findings:[{marker:'L1',quote:excerpt,claim:'数值仅适用于 530 nm 滤光片。'}]};
   return {choices:[{finish_reason:'stop',message:{content:JSON.stringify(review)}}]};
  }});
 assert.match(result.text,/当前数据表头：Signal、Gain/);
 assert.match(result.text,/530 nm 滤光片。 \[L1\]/);
 assert.deepEqual(result.quotes,[{marker:'L1',quote:excerpt}]);
});
test('historical citation lookup uses saved assistant evidence only and cannot cross chat',()=>{const r=createRegistry({projectId:'project-a',runId:'run-a'});r.add(hit);const f=r.finalize('Evidence [L1]');const chat={messages:[{role:'assistant',...f}]};assert.equal(findCitation(chat,f.citations[0].id).sha256,hit.sha256);assert.throws(()=>findCitation({messages:[]},f.citations[0].id));assert.throws(()=>findCitation({messages:[{role:'user',citations:f.citations}]},f.citations[0].id));assert.throws(()=>findCitation(chat,'../paper.pdf'));});

test('malformed and oversized numeric citation markers cannot evade provenance validation',()=>{const r=createRegistry({projectId:'project-a',runId:'run-a'});r.add(hit);const out=r.finalize('[L10000] [L0] [L01] [L999999999999999999999999999999]');assert.equal(out.citations.length,0);assert.equal(out.unverified.length,4);assert.equal((out.text.match(/引用未核验/g)||[]).length,4);});

test('original section labels and extraction warnings survive saved evidence without inventing a journal structure',()=>{const r=createRegistry({projectId:'project-a',runId:'run-a'});const evidence=r.add({...hit,sectionTitle:'Main',sectionRole:'main',pageLabel:'S2',qualityWarnings:['复杂表格需查看原 PDF','复杂表格需查看原 PDF'],path:'/private/source.pdf'});assert.equal(evidence.sectionTitle,'Main');assert.equal(evidence.sectionRole,'main');assert.equal(evidence.pageLabel,'S2');assert.equal(evidence.qualityWarnings.length,1);const saved=r.finalize('Evidence [L1]').citations[0];assert.deepEqual(saved.qualityWarnings,evidence.qualityWarnings);assert.equal(saved.sectionTitle,'Main');assert(!JSON.stringify(saved).includes('/private/'));const unknown=r.add({...hit,chunkId:'chunk-b',sectionRole:'invented',sectionTitle:'3. New physical regime',qualityWarnings:'invalid'});assert.equal(unknown.sectionTitle,'3. New physical regime');assert.equal(unknown.sectionRole,'other');assert.deepEqual(unknown.qualityWarnings,[]);});

test('page evidence from a refreshed text index remains bound to its own revision',()=>{const r=createRegistry({projectId:'project-a',runId:'run-a'});const first=r.add({...hit,chunkId:'page:3',indexRevision:'rev-old',text:'1\n35'}),second=r.add({...hit,chunkId:'page:3',indexRevision:'rev-new',text:'135'});assert.equal(first.citation,'[L1]');assert.equal(second.citation,'[L2]');const out=r.finalize('[L1] [L2]');assert.equal(out.citations[0].indexRevision,'rev-old');assert.equal(out.citations[1].indexRevision,'rev-new');assert.notEqual(out.citations[0].id,out.citations[1].id);assert.equal(out.citations[0].excerpt,'1\n35');});

test('visible citations are numbered by first use and match the source chip order',()=>{const r=createRegistry({projectId:'project-a',runId:'run-a'});for(let i=0;i<3;i++)r.add({...hit,chunkId:'chunk-'+i});const out=r.finalize('Later [L3], earlier [L1], repeat [L3].');assert.deepEqual(out.citations.map(c=>c.chunkId),['chunk-2','chunk-0']);assert.deepEqual([...out.text.matchAll(/\[(\d+) · PDF 第3页\]/g)].map(m=>m[1]),['1','2','1']);assert.equal(out.citations.length,2);});

test('unregistered internal links cannot impersonate host-created source citations',()=>{const r=createRegistry({projectId:'project-a',runId:'run-a'});r.add(hit);const forged='[2](research-assistant://literature/'+ 'b'.repeat(32)+')';assert.deepEqual(r.unknown(forged),['internal-link-without-evidence-marker']);const out=r.finalize('Valid [L1]. Forged '+forged);assert.equal(out.citations.length,1);assert(!out.text.includes('b'.repeat(32)));assert(out.text.includes('引用未核验'));assert.equal((out.text.match(/research-assistant:\/\/literature\//g)||[]).length,1);const decorated=r.finalize('[L1](research-assistant://literature/fake)');assert.equal(decorated.unverified.length,0);assert.equal(decorated.citations.length,1);assert(!decorated.text.includes('/fake'));});

test('grouped citations validate each member and retain first-use source order',()=>{const r=createRegistry({projectId:'project-a',runId:'run-a'});r.add(hit);r.add({...hit,chunkId:'chunk-b'});assert.deepEqual(r.unknown('[L2, L1]'),[]);const out=r.finalize('Both [L2, L1](https://untrusted.example). Repeat [ L1; L2 ].');assert.deepEqual(out.citations.map(c=>c.marker),['L2','L1']);assert.deepEqual([...out.text.matchAll(/\[(\d+) · PDF 第3页\]/g)].map(m=>m[1]),['1','2','2','1']);assert(!out.text.includes('untrusted.example'));assert(!out.text.includes('[L'));assert.deepEqual(r.unknown('[L1, L99]'),['L99']);const invalid=r.finalize('[L1, L99]');assert.equal(invalid.citations.length,1);assert.equal(invalid.unverified.length,1);assert(invalid.text.includes('引用未核验'));});

test('malformed groups and ranges cannot evade citation validation',()=>{const r=createRegistry({projectId:'project-a',runId:'run-a'});r.add(hit);for(const text of ['[L1, X2]','[L1-L3]','[L1, L02]','[L1; L0]']){assert(r.unknown(text).length>0);const out=r.finalize(text);assert(out.unverified.length>0);assert(!out.text.includes('[L'));}});

test('an inline physical page mismatch cannot masquerade as a verified citation',()=>{
 const r=createRegistry({projectId:'project-a',runId:'run-a'});
 r.add(hit);
 const answer='见 [L1]（原文，第7页图7），另见 [L1]，第3页。';
 assert.deepEqual(r.pageConflicts(answer),['[L1] opens PDF page 3, answer says page 7']);
 const saved=r.finalize(answer);
 assert.match(saved.text,/引用页码待核验/);
 assert.doesNotMatch(saved.text,/第7页/);
 assert.match(saved.text,/\[1 · PDF 第3页\]\(research-assistant:/);
 assert.equal(saved.citations[0].page,3);
 assert.equal(saved.unverified.length,1);
});

test('a page mentioned before its citation is checked within the same clause',()=>{
 const r=createRegistry({projectId:'project-a',runId:'run-a'});
 r.add(hit);
 const answer='第 4 页还提到图7 [L1]；第 3 页正文 [L1]。另见第7页。新的说明 [L1]。';
 assert.deepEqual(r.pageConflicts(answer),['[L1] opens PDF page 3, answer says page 4']);
 const saved=r.finalize(answer);
 assert.match(saved.text,/页码未确认还提到图7 〔引用页码待核验〕/);
 assert.match(saved.text,/另见第7页。新的说明 \[1 · PDF 第3页\]/);
 assert.equal(saved.citations.length,1);
});

test('printed page labels are distinct from physical pages and remain attached to the quote',()=>{
 const r=createRegistry({projectId:'project-a',runId:'run-a'});
 r.add({...hit,page:4,pageLabel:'699',excerpt:'The reported result was confirmed by the calibration measurement.'});
 r.pinQuote('L1','The reported result was confirmed');
 assert.deepEqual(r.pageConflicts('见第 699 页 [L1]'),[]);
 assert.equal(r.pageConflicts('见 PDF 第 699 页 [L1]').length,1);
 assert.equal(r.pageConflicts('See PDF page 699 [L1]').length,1);
 const result=r.finalize('见第 699 页 [L1]');
 assert.match(result.text,/PDF 第4页/);
 assert.equal(result.citations[0].pageLabel,'699');
 assert.equal(result.citations[0].highlightQuote,'The reported result was confirmed');
});

test('a library selected during a turn becomes readable while old citations stay pinned',()=>{
 const r=createRegistry({runId:'create-and-read'});assert.throws(()=>r.add(hit),/来源/);
 r.bindProject('project-a');r.add(hit);r.bindProject('project-b');
 assert.throws(()=>r.add({...hit,chunkId:'wrong'}),/来源/);
 r.add({...hit,projectId:'project-b',documentId:'paper-b',chunkId:'chunk-b'});
 assert.deepEqual(r.finalize('[L1] [L2]').citations.map(c=>c.projectId),['project-a','project-b']);
});
