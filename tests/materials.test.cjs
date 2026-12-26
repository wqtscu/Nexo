const test=require('node:test'),assert=require('node:assert/strict');
const {build,route}=require('../app/agent/prompt-skills.cjs');
const {parsePatch}=require('../app/models/services.cjs');
const {validateCalibration}=require('../app/figures/materials-skill.cjs');
const defaults=require('../resources/config-contract.json').default;
test('material edit feedback includes changed contours and analysis methods',()=>{
 const {describe}=require('../app/figures/edit-feedback.cjs');
 const before={...defaults,materials:{overlay_color:'#ff0000',contour_width:1,operation:'segment'}};
 const after=structuredClone(before);after.materials.overlay_color='#0072b2';after.materials.contour_width=1.2;
 assert.deepEqual(describe(before,after),['轮廓样式']);
 after.materials.operation='denoise';assert.deepEqual(describe(before,after),['轮廓样式','材料分析参数']);
});
test('measurement statistics questions use the verified read-only route',()=>{
 const {isInterpretation}=require('../app/analysis/interpretation-service.cjs');
 for(const text of ['查询区域面积的均值、中位数与最大值，说明标定局限。','哪个峰的 FWHM 最大？','区域等效直径平均多少？','mean area of detected regions'])assert.equal(isInterpretation(text),true,text);
 for(const text of ['把面积最大的一组改成蓝色','计算均值并标注在图中','重新绘图并比较峰宽'])assert.equal(isInterpretation(text),false,text);
});
test('materials instructions are routed only for relevant data or requests',()=>{
 const normal=build('将图例移到左上角',defaults,{},[],'test',null);
 assert(!normal.messages[0].content.includes('Materials characterization extension'));
 const cfg={...defaults,plot_type:'xrd',materials:{fit:'none'}};
 const material=build('局部 pseudo-Voigt 拟合，窗口半宽 0.4 度',cfg,{kind:'xrd'},[],'test',null);
 assert(material.messages[0].content.includes('HALF width'));
 assert(!material.messages[0].content.includes('Combined valid example'));
 assert(material.messages[0].content.includes('Rietveld'));
});
test('blue spectrum and red contours receive the exact color schema',()=>{
 assert(route('谱线改成深蓝色').includes('curves'));
 assert(route('轮廓改成红色').includes('curves'));
});
test('a response cannot mix a claimed success message with parameter changes',()=>{
 const response=content=>({choices:[{finish_reason:'stop',message:{content:JSON.stringify(content)}}]});
 assert.throws(()=>parsePatch(response({message:'done',materials:{fit:'pseudo_voigt'}})),/只能单独/);
 assert.deepEqual(parsePatch(response({materials:{fit:'pseudo_voigt'}})),{materials:{fit:'pseudo_voigt'}});
});
test('physical calibration cannot be fabricated by the model',()=>{
 assert.throws(()=>validateCalibration({materials:{pixel_size:2}},'没有标定，请换成 nm'),/明确提供/);
 validateCalibration({materials:{pixel_size:2}},'仪器元数据为 2 nm/px');
 assert.throws(()=>validateCalibration({materials:{pixel_size:50}},'分割最小面积为50像素，没有标定'),/明确提供/);
 assert.throws(()=>validateCalibration({materials:{pixel_size:2,unit:'nm'}},'像素尺寸为 2 um'),/明确提供/);
 validateCalibration({materials:{wavelength_angstrom:1.5406}},'波长为 1.5406 Å');
 validateCalibration({materials:{pixel_size:null}},'移除标定');
});
