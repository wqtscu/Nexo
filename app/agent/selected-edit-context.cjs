'use strict';

const kinds = {
 point: {
  name: /(?:选中的?点|选的点|这个点|这点|该点|\b(?:this|selected) point\b)/iu,
  action: /颜色|涂|蓝|绿|红|形状|三角|方块|菱形|圆点|透明|放大|缩小|\b(?:color|colour|marker|symbol|size|triangle|diamond)\b/iu,
  inquiry: /(?:什么|哪种)(?:颜色|形状)|多大|是什么样|\bwhat (?:shape|colou?r|size)\b/iu,
  fields: ['color','marker','marker_pt','marker_face','marker_edge','marker_edge_pt','alpha'],
 },
 legend: {
  name: /图例|\blegend\b/iu,
  action: /挪|移|右下|右上|左下|左上|字号|字体|标题|几列|列数|\b(?:move|position|corner|font|title|columns)\b/iu,
  inquiry: /(?:在|放)哪(?:儿|里)?|几列|字号多大|\bwhere is|how many columns\b/iu,
  fields: ['position','font_pt','columns','title'],
 },
 curve: {
  name: /(?:这条线|这条曲线|选中的?曲线|这根线|\b(?:this|selected) (?:line|curve)\b)/iu,
  action: /线宽|弄细|变细|变粗|弄粗|颜色|虚线|实线|点划线|透明|\b(?:color|colour|thinner|thicker|dashed|solid|opacity)\b/iu,
  inquiry: /(?:什么|哪种)(?:颜色|线型)|多粗|\bwhat (?:colou?r|line style)\b/iu,
  fields: ['color','line_pt','line_style','alpha'],
 },
};

function editContext(selection, instruction) {
 const rule = kinds[selection?.kind];
 if (!rule || !selection.id || instruction.length>140) return null;
 const referencesOtherObject = Object.values(kinds).some(other=>other!==rule&&other.name.test(instruction));
 const clauses = instruction.trim().split(/[，,；;。!?！？\n]+/u).map(part=>part.trim()).filter(Boolean);
 const inquiry = clauses.at(-1)||'';
 const readOnly = !referencesOtherObject && rule.name.test(instruction) && rule.inquiry.test(inquiry) &&
  clauses.slice(0,-1).every(part=>/^(?:先)?(?:别|不要|不用|不必|无需)|^(?:don't|do not)\b/iu.test(part)) &&
  !/(?:然后|再改|设为|换成|改成|挪|移动|涂|换个|替换|\b(?:change|move|edit|replace)\b)/iu.test(inquiry);
 const action = instruction.trim()
  .replace(/[,，。!?！？]?\s*(?:其[他它]|别的)(?:都|就)?(?:别动|不要动|不动|不变|照旧|保持原样|保持不变)[。!?！？]?$/u,'')
  .replace(/[。!?！？]$/u,'').trim();
 if (!readOnly && (
     !/(?:把|换成|改[成回]|调成|设为|涂|挪|移动|放大|缩小|弄[细粗]|变[细粗]|改[细粗]|\b(?:change|make|set|turn|move|paint|resize)\b)/iu.test(action) ||
     /[，、,；;。！？!?\n]|同时|顺便|另外|再把|并|以及|所有|整组|系列|数据源|拟合|计算|画图|出图|论文|实验|之前|上一[个张次轮]|刚才|保持一致|跟.{0,22}一样|一起|别|不要|不用|不必|无需|禁止|去掉|删|隐藏|标题栏|误差棒|\b(?:also|then|and|all|series|dataset|same|previous|don't|do not|remove|hide)\b/iu.test(action) ||
     !rule.name.test(action) || !rule.action.test(action) ||
     referencesOtherObject ||
     /网格|坐标轴|刻度|背景|\b(?:grid|axes|background)\b/iu.test(action))) return null;
 const {id,kind,current_style,editable} = selection;
 const allowed = rule.fields.filter(field => !editable?.length || editable.includes(field));
 if (!allowed.length) return null;
 return {
  selection:{id,kind,current_style:Object.fromEntries(allowed.filter(key => current_style?.[key] !== undefined).map(key => [key,current_style[key]]))},
  allowed,
  readOnly,
  originalArtifactId:selection.artifactId,
  completed:/\p{Script=Han}/u.test(instruction) ? '已更新所选对象。' : 'Updated the selected object.',
 };
}

function refersToSameEdit(selection, text) {
 const instruction=text
  .replace(/^(?:等等|等一下|想了一下|我想了想|对了|那就)[，,]\s*/u,'')
  .replace(/(?:(?:刚才|刚刚)?那个|同一个?)点/gu,'这个点')
  .replace(/(?:(?:刚才|刚刚)那条|同一条)(曲线|线)/gu,'这条$1')
  .replace(/(?:(?:刚才|刚刚)(?:那个|的)?|同一个?)图例/gu,'图例');
 const result=editContext(selection,instruction);
 return Boolean(result&&!result.readOnly);
}

module.exports={editContext,refersToSameEdit};
