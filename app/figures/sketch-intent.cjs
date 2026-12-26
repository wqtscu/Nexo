'use strict';
const wb=require('./workbench.cjs');
const distance=(a,b)=>Math.hypot(a[0]-b[0],a[1]-b[1]);
function capture(scene,previous,stroke,artifactId){
 if(!Array.isArray(stroke?.points)||stroke.points.length<2||stroke.points.length>512||stroke.points.some(p=>!Array.isArray(p)||p.length!==2||p.some(v=>!Number.isFinite(v)||v<0||v>1)))throw Error('手绘轨迹无效，请在图内重新画');
 const prior=previous?.kind==='sketch'&&previous.artifactId===artifactId?previous.strokes:[];
 if(prior.length>=8)throw Error('一次最多保留 8 笔，请先应用或清除手绘提示');
 const strokes=[...prior,stroke.points],points=strokes.flat(),xs=points.map(p=>p[0]),ys=points.map(p=>p[1]);
 const bounds=[Math.min(...xs),Math.min(...ys),Math.max(...xs)-Math.min(...xs),Math.max(...ys)-Math.min(...ys)];
 if(Math.max(bounds[2],bounds[3])<.003)throw Error('轨迹过短，请画出目标位置或方向');
 return {id:'sketch',kind:'sketch',artifactId,label:`手绘提示 · ${strokes.length} 笔`,bounds,strokes,note:'Temporary gesture, not exported. User can name an object to move here, or ask to turn this gesture into a vector annotation. Coordinates are normalized to the displayed figure, top-left origin.'};
}
function arrow(strokes,aspect=1){
 const dist=(a,b)=>Math.hypot((a[0]-b[0])*aspect,a[1]-b[1]);
 // Shaft is the longest stroke; an arrowhead returning toward the shaft must
 // not shorten it. Project the farthest tip back onto the first-to-tip axis.
 const shaft=[...strokes].sort((a,b)=>Math.max(...b.map(p=>dist(p,b[0])))-Math.max(...a.map(p=>dist(p,a[0]))))[0];
 const start=shaft[0],tip=shaft.reduce((far,p)=>dist(start,p)>dist(start,far)?p:far,start);
 if(dist(start,tip)<.01)throw Error('箭头太短，无法确定方向；请从起点向终点重新画');
 return {start,tip};
}
function patch(s,scene,{action,color='#333333',line_pt=1.3,text='',reverse=false},instruction,{direct=false}={}){
 const selection=s.selection;wb.checkVersion(s,selection?.artifactId);
 if(selection.kind!=='sketch')throw Error('请先使用“随手画”在图中标记');
 const active=String(instruction||'').split(/[，,。;；\n]/).filter(v=>!/(不要|不改|保持|不变|do not|unchanged)/i.test(v)).join(' ');
 if(!direct){const words={move_legend:/图例|legend/i,arrow:/箭头|arrow/i,ellipse:/圆|圈|椭圆|circle|ellipse/i,line:/线|line/i,freehand:/手绘|笔迹|原样|轨迹|freehand|stroke|sketch/i};if(!words[action]?.test(active))throw Error('请说明手绘提示的用途，例如“图例移到圈内”或“变成箭头”');}
 if(!/^#[0-9a-f]{6}$/i.test(color)||!Number.isFinite(line_pt)||line_pt<.1||line_pt>8||typeof text!=='string'||text.length>200)throw Error('标注颜色、线宽或文字无效');
 const [x,y,w,h]=selection.bounds,axis=scene.objects.find(o=>o.id==='axes:0');
 if(!axis)throw Error('当前图尚不支持手绘定位，请打开单张图后操作');
 const [l,t,aw,ah]=axis.bounds,style={};
 // Freeze the currently rendered geometry so a new annotation cannot move axes.
 if(!s.config.style.margins)style.margins=[l,l+aw,1-t-ah,1-t].map(v=>Math.max(0,Math.min(1,v)));
 if(action==='move_legend'){
  if(!scene.objects.some(o=>o.kind==='legend'))throw Error('当前图没有图例，未新增或改变其他对象');
  style.legend='center';style.legend_bbox=[(x+w/2-l)/aw,1-(y+h/2-t)/ah];
  if(style.legend_bbox.some(v=>Math.abs(v)>2))throw Error('圈示位置距离绘图区过远，请靠近图内');
  return {style};
 }
 if(action==='arrow'){
  let {start,tip}=arrow(selection.strokes,scene.aspect);if(reverse)[start,tip]=[tip,start];
  return {style,edit_operations:[{target:'annotations',action:'add',values:{text,x:start[0],y:1-start[1],arrow_to:[tip[0],1-tip[1]],coordinate:'figure',color,line_pt,arrow_style:'-|>'}}]};
 }
 const common={coordinate:'figure',color,line_pt,fill:'none'};let shapes;
 if(action==='ellipse')shapes=[{...common,type:'ellipse',x:x+w/2,y:1-y-h/2,width:w,height:h}];
 else if(action==='line'){const {start,tip}=arrow(selection.strokes,scene.aspect);shapes=[{...common,type:'line',x:start[0],y:1-start[1],width:tip[0]-start[0],height:start[1]-tip[1]}]}
 else if(action==='freehand')shapes=selection.strokes.map(points=>({...common,type:'path',points:points.map(([x,y])=>[x,1-y]),x:0,y:0,width:0,height:0}));
 else throw Error('未知手绘操作');
 return {style,edit_operations:shapes.map(values=>({target:'shapes',action:'add',values}))};
}
function context(selection){if(selection?.kind!=='sketch')return null;return {strokes:selection.strokes.length,bounds:selection.bounds,arrow:arrow(selection.strokes),actions:['move_legend','arrow','ellipse','line','freehand']};}
module.exports={capture,patch,context,arrow};
