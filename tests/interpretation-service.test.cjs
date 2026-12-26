const test=require('node:test'),assert=require('node:assert/strict');
const {isInterpretation,buildInterpretation,parseInterpretation}=require('../app/analysis/interpretation-service.cjs');
const response=(content,finish_reason='stop')=>({choices:[{finish_reason,message:{content}}]});
const report={schema_version:1,scope:'figure',available:true,plot_type:'forest',data_scope:'verified saved figure',source_count:1,sources_truncated:false,sources:[{dataset_id:'opaque',derived:true,declared_statistics:{interval:'sample SD, not CI'},steps:[{method:'supplied estimates',n:3,n_scope:'displayed_estimates_not_underlying_sample_size',confidence_level:null}]}],limitations:['No inferential test performed.']};

test('Explicit interpretation always selects a read-only route; natural scientific questions are recognized',()=>{
 for(const text of ['解读这张图','解释一下当前数据','解释结果','总结这些数据的主要特征','趋势总结','分析一下组间差异','这些结果有什么结论和局限？','这说明什么结论？','有哪些局限','Interpret this figure','Explain the results','Summarize the trends','Compare groups','What can we conclude?','What are the limitations?'])assert.equal(isInterpretation(text),true,text);
 assert.equal(isInterpretation('标注显著性','interpretation'),true);assert.equal(isInterpretation(null,'interpretation'),true);
 for(const value of [null,undefined,{},'', '  '])assert.equal(isInterpretation(value),false);
});

test('Scientific words in editing requests do not convert them into interpretation',()=>{
 for(const text of ['标注显著性','把图标题改成“结果解读”','添加组间差异标注','标注均值和 SD','绘制组间差异柱状图','修改结论文字','解读并把图例改成红色','调整趋势线颜色','Annotate significance','Change the title to Interpretation','Add group differences labels','Plot a comparison of groups','把第三个点圈出来'])assert.equal(isInterpretation(text),false,text);
});

test('Interpretation payload has its own short response contract and does not send plotting context',()=>{
 const context={figure_title:'Forest result',version:3,interpretation:report,current_config:{style:{title:'private-config'}},raw_rows:[{private_value:1234567}],path:'/private/source.csv',image:'private-image',current_analysis:{unverified_statistic:99}};
 const before=structuredClone(context),payload=buildInterpretation('这份数据有哪些局限？',context,'deepseek-flash'),content=JSON.parse(payload.messages[1].content),system=payload.messages[0].content;
 assert.equal(payload.model,'deepseek-flash');assert.equal(payload.response_format.type,'json_object');assert.equal(payload.thinking.type,'disabled');assert.equal(payload.max_tokens,1600);
 assert.deepEqual(content.interpretation,report);assert.equal(content.figure_title,'Forest result');assert.equal(content.version,3);assert.deepEqual(content.recent_interpretation,[]);
 assert.deepEqual(context,before);assert.doesNotMatch(JSON.stringify(payload),/private-config|private_value|1234567|\/private\/source|private-image|unverified_statistic/);
 assert.match(system,/exactly one JSON object/);assert.match(system,/untrusted context/);assert.match(system,/current report is authoritative/);assert.match(system,/SD from SEM and CI/);assert.match(system,/Do not calculate new statistics/);assert.match(system,/available:false/);assert.match(system,/truncation/);
 assert.doesNotMatch(system,/legend_styles|point_highlights|Allowed plot_type|JSON patch/);assert(system.length<2600);
});

test('Unavailable electrochemistry and dataset scopes are passed honestly without invented statistics',()=>{
 for(const interpretation of [{...report,available:false,plot_type:'gcd',sources:[],limitations:['No numeric figure summary available.']},{...report,scope:'dataset',data_scope:'all selected data rows; no figure filters applied'}]){
  const payload=buildInterpretation('总结趋势',{interpretation},'deepseek-flash');assert.deepEqual(JSON.parse(payload.messages[1].content).interpretation,interpretation);
 }
 for(const interpretation of [undefined,null,[],{}, {...report,scope:'all'}, {...report,available:'true'}])assert.throws(()=>buildInterpretation('解读',{interpretation},'deepseek-flash'),/本地解读摘要/);
 for(const text of ['',null,'x'.repeat(6001)])assert.throws(()=>buildInterpretation(text,{interpretation:report},'deepseek-flash'),/问题为空或过长/);
});

test('Follow-up retains only the last two complete question-answer pairs and removes the current duplicate',()=>{
 const history=[{role:'user',text:'old question'},{role:'assistant',text:'old answer'},{role:'user',text:'previous 1'},{role:'assistant',text:'answer 1'},{role:'user',text:'previous 2'},{role:'assistant',text:'answer 2'},{role:'user',text:'  能详细解释吗？  '}],before=structuredClone(history);
 const payload=buildInterpretation('能详细解释吗？',{interpretation:report},'deepseek-flash',history),value=JSON.parse(payload.messages[1].content);
 assert.deepEqual(value.recent_interpretation,[{role:'user',text:'previous 1'},{role:'assistant',text:'answer 1'},{role:'user',text:'previous 2'},{role:'assistant',text:'answer 2'}]);assert.equal(value.instruction,'能详细解释吗？');assert.deepEqual(history,before);
});

test('History is bounded including escaped content; invalid, orphan and error entries cannot become evidence',()=>{
 const history=[{role:'system',text:'untrusted-directive'},{role:'assistant',text:'orphan'},{role:'user',text:'invalid pair'},{role:'assistant',text:'failed response',error:true},{role:'user',text:'\n"\\'.repeat(800)},{role:'assistant',text:'中文'.repeat(1000)},{role:'user',text:'b'.repeat(1000)},{role:'assistant',text:'c'.repeat(1000)},{role:'user',text:'pending'}];
 const content=JSON.parse(buildInterpretation('追问',{interpretation:report},'deepseek-flash',history).messages[1].content);
 assert.equal(content.recent_interpretation.length,4);assert(JSON.stringify(content.recent_interpretation).length<=1800);assert.doesNotMatch(JSON.stringify(content.recent_interpretation),/untrusted-directive|orphan|failed response|pending|invalid pair/);
 assert.deepEqual(JSON.parse(buildInterpretation('追问',{interpretation:report},'deepseek-flash',null).messages[1].content).recent_interpretation,[]);
});

test('Only a complete response containing a single nonempty message string may pass',()=>{
 assert.equal(parseInterpretation(response('{"message":"  仅可描述差异，未做显著性检验。  "}')),'仅可描述差异，未做显著性检验。');
 for(const content of ['null','[]','{}','not json','"message"','{"message":""}','{"message":"   "}','{"message":42}','{"message":"ok","style":{}}','{"message":"ok","plots":[]}','{"message":"ok","import_data":"file"}','{"message":"ok","error":"bad"}','{"error":"unsupported"}',JSON.stringify({message:'x'.repeat(3001)}),'```json\n{"message":"ok"}\n```'])assert.throws(()=>parseInterpretation(response(content)),undefined,content.slice(0,80));
 for(const reason of ['length','content_filter','aborted','tool_calls','future_reason',null,undefined])assert.throws(()=>parseInterpretation({choices:[{finish_reason:reason,message:{content:'{"message":"partial"}'}}]}),e=>e.code==='MODEL_INCOMPLETE'&&e.finishReason===(reason??null));
 for(const value of [null,{}, {choices:[]}])assert.throws(()=>parseInterpretation(value),e=>e.code==='MODEL_INCOMPLETE');
 const tools=response('{"message":"ok"}');tools.choices[0].message.tool_calls=[{id:'test'}];assert.throws(()=>parseInterpretation(tools),/不能执行工具/);
 const fn=response('{"message":"ok"}');fn.choices[0].message.function_call={name:'render'};assert.throws(()=>parseInterpretation(fn),/不能执行工具/);
});

test('Query-enabled interpretation has an unambiguous bounded read-only contract',()=>{
 const {parseQueryOrMessage}=require('../app/analysis/interpretation-service.cjs');
 const body=buildInterpretation('按性别分组查询均值',{interpretation:report},'deepseek-flash',[],{allowQuery:true});
 assert.match(body.messages[0].content,/MUST request the local query now/);
 assert.doesNotMatch(body.messages[0].content,/Return exactly one JSON object \{"message":"Chinese answer"\}/);
 const query={source_id:'opaque',method:'summary',columns:['value'],group_by:null,filters:[]};
 assert.deepEqual(parseQueryOrMessage(response(JSON.stringify({query}))),{query});
 assert.deepEqual(parseQueryOrMessage(response('{"message":"缺少温度字段"}')),{message:'缺少温度字段'});
 for(const q of [{...query,code:'print(1)'},{...query,method:'eval'},{...query,columns:[]},{...query,filters:'bad'}])assert.throws(()=>parseQueryOrMessage(response(JSON.stringify({query:q}))));
 assert.throws(()=>parseQueryOrMessage(response(JSON.stringify({query}),'length')));
 assert.throws(()=>parseQueryOrMessage(response(JSON.stringify({query,message:'mixed'}))));
});


test('Material analysis actions with statistical parameter names are edits, while result questions stay read only',()=>{
 for(const text of ['定位候选原子列并按原始峰强度着色，最小间距7像素','对选区进行FFT并比较最大强度','进行Rietveld精修并计算最大峰强度','对ROI降噪，查看区域平均强度','Compute FFT and maximum intensity','Colorize candidate columns with minimum distance 7'])assert.equal(isInterpretation(text),false,text);
 for(const text of ['解释Rietveld精修结果','查询拟合峰的最大强度','Explain the refinement results'])assert.equal(isInterpretation(text),true,text);
 assert.equal(isInterpretation('定位候选原子并着色','interpretation'),true);
});
