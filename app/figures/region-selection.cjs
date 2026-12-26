'use strict';
// Resolve the user's screen rectangle against immutable, locally rendered geometry.
const inside=(p,r)=>p[0]>=r[0]&&p[0]<=r[0]+r[2]&&p[1]>=r[1]&&p[1]<=r[1]+r[3];
function overlap(a,b){return Math.max(0,Math.min(a[0]+a[2],b[0]+b[2])-Math.max(a[0],b[0]))*Math.max(0,Math.min(a[1]+a[3],b[1]+b[3])-Math.max(a[1],b[1]));}
function segment(a,b,r){let lo=0,hi=1;for(let k=0;k<2;k++){const d=b[k]-a[k];if(Math.abs(d)<1e-12){if(a[k]<r[k]||a[k]>r[k]+r[k+2])return false;}else{let u=(r[k]-a[k])/d,v=(r[k]+r[k+2]-a[k])/d;lo=Math.max(lo,Math.min(u,v));hi=Math.min(hi,Math.max(u,v));if(lo>hi)return false;}}return true;}
// Resolve a loop separately from a brush; an unfinished loop must not become a brush.
function trimLoop(points){
 const area=ps=>Math.abs(ps.reduce((v,a,i)=>{const b=ps[(i+1)%ps.length];return v+a[0]*b[1]-b[0]*a[1]},0))/2;
 let best=null,bestArea=0;
 for(let i=0;i<points.length-3;i++)for(let j=i+2;j<points.length-1;j++){
  const a=points[i],b=points[i+1],c=points[j],d=points[j+1],dx=b[0]-a[0],dy=b[1]-a[1],ex=d[0]-c[0],ey=d[1]-c[1],det=dx*ey-dy*ex;
  if(Math.abs(det)<1e-12)continue;const u=((c[0]-a[0])*ey-(c[1]-a[1])*ex)/det,v=((c[0]-a[0])*dy-(c[1]-a[1])*dx)/det;
  if(u<0||u>1||v<0||v>1)continue;const loop=[[a[0]+u*dx,a[1]+u*dy],...points.slice(i+1,j+1)],size=area(loop);if(size>bestArea){best=loop;bestArea=size;}
 }
 // Ignore a small accidental knot. Keep the main enclosed loop and discard its lead-in tail.
 return best&&bestArea>=area(points)*.6?best:points;
}
function freehand(stroke){
 const input=stroke?.points,t=stroke?.tolerance;
 if(!Array.isArray(input)||input.length<2||input.length>512||!input.every(p=>Array.isArray(p)&&p.length===2&&p.every(v=>Number.isFinite(v)&&v>=0&&v<=1))||typeof stroke.closed!=='boolean'||!Array.isArray(t)||t.length!==2||!t.every(v=>Number.isFinite(v)&&v>0&&v<=.05))throw Error('圈画轨迹无效，请重新圈画');
 if(stroke.closed&&input.length<3)throw Error('请围绕目标画一个圈，或切换画笔划过目标');
 const pts=stroke.closed?trimLoop(input):input;
 const dist=(p,a,b)=>{const x=(p[0]-a[0])/t[0],y=(p[1]-a[1])/t[1],dx=(b[0]-a[0])/t[0],dy=(b[1]-a[1])/t[1],l=dx*dx+dy*dy,u=l?Math.max(0,Math.min(1,(x*dx+y*dy)/l)):0;return Math.hypot(x-u*dx,y-u*dy)};
 const edges=pts.slice(1).map((p,i)=>[pts[i],p]);if(stroke.closed)edges.push([pts.at(-1),pts[0]]);
 const contains=p=>{if(edges.some(([a,b])=>dist(p,a,b)<=(stroke.closed ? 0.1 : 1)))return true;if(!stroke.closed)return false;let yes=false;for(const [a,b] of edges)if((a[1]>p[1])!==(b[1]>p[1])&&p[0]<(b[0]-a[0])*(p[1]-a[1])/(b[1]-a[1])+a[0])yes=!yes;return yes};
 const cross=(a,b,c)=>(b[0]-a[0])*(c[1]-a[1])-(b[1]-a[1])*(c[0]-a[0]);
 const hits=(a,b)=>contains(a)||contains(b)||edges.some(([c,d])=>{const ac=cross(a,b,c),ad=cross(a,b,d),ca=cross(c,d,a),cb=cross(c,d,b);return ac*ad<0&&ca*cb<0||dist(c,a,b)<=(stroke.closed ? 0.1 : 1)||dist(d,a,b)<=(stroke.closed ? 0.1 : 1)});
 const lineCoverage=(a,b)=>Array.from({length:17},(_,i)=>contains([a[0]+(b[0]-a[0])*i/16,a[1]+(b[1]-a[1])*i/16])).filter(Boolean).length/17;
 const boundsHit=b=>{const [x,y,w,h]=b;if(!stroke.closed){const ps=[[x,y],[x+w,y],[x+w,y+h],[x,y+h]];return contains([x+w/2,y+h/2])||ps.some((p,i)=>hits(p,ps[(i+1)%4]))};if(!contains([x+w/2,y+h/2]))return false;let n=0;for(let i=0;i<7;i++)for(let j=0;j<5;j++)if(contains([x+w*(i+.5)/7,y+h*(j+.5)/5]))n++;return n/35>=.55};
 const xs=pts.map(p=>p[0]),ys=pts.map(p=>p[1]);return {contains,hits,boundsHit,lineCoverage,bounds:[Math.min(...xs),Math.min(...ys),Math.max(...xs)-Math.min(...xs),Math.max(...ys)-Math.min(...ys)]};
}
function resolve(scene,region,stroke){
 const shape=stroke?freehand(stroke):null;if(shape)region=shape.bounds;

 if(!shape&&(!Array.isArray(region)||region.length!==4||!region.every(Number.isFinite)||region[0]<0||region[1]<0||region[2]<=0||region[3]<=0||region[0]+region[2]>1.000001||region[1]+region[3]>1.000001))throw Error('框选区域无效，请在图中重新拖动');
 const contains=p=>shape?shape.contains(p):inside(p,region),hits=(a,b)=>shape?shape.hits(a,b):segment(a,b,region);
 const objects=scene.objects||[],targets=[],points=new Map(),curves=new Map();
 for(const o of objects){if(o.kind==='point'){if(!points.has(o.series))points.set(o.series,[]);points.get(o.series).push(o);}if(o.kind==='curve')curves.set(o.series,o);}
 for(const o of objects){if(['xlabel','ylabel','y2label','title','legend','annotation','component'].includes(o.kind)&&o.bounds){const b=o.bounds;const hit=o.vertices?.length ? o.connected ? o.vertices.some((v,i)=>i>0&&(shape&&(stroke.closed||o.component?.startsWith('spine_'))?shape.lineCoverage(o.vertices[i-1],v)>=.5:hits(o.vertices[i-1],v))):o.vertices.some(v=>contains(v)) : shape?shape.boundsHit(b):overlap(b,region)>=b[2]*b[3]*0.55&&overlap(b,region)>0;if(hit)targets.push(structuredClone(o));}}
 let count=0;for(const [series,list] of points){const chosen=list.filter(o=>contains(o.position));count+=chosen.length;
  if(chosen.length&&!scene.sampled)targets.push({id:'points:'+series,kind:'points',series,point_indices:chosen.map(o=>o.index),label:curves.get(series)?.label||series,count:chosen.length});
  const line=curves.get(series);const sorted=list.slice().sort((a,b)=>a.index-b.index);const edges=line?.connected===true&&!scene.sampled?sorted.filter((o,i)=>i>0&&o.index===sorted[i-1].index+1&&hits(sorted[i-1].position,o.position)).map(o=>o.index-1):[];const crossing=edges.length>0;
  if(crossing)targets.push({id:'segments:'+series,kind:'segments',series,segment_indices:edges,label:line.label,count:edges.length});
  if(line&&(chosen.length||crossing))targets.push({...structuredClone(line),scope:'entire_series'});
 }
 if(count>5000)throw Error('选区超过 5000 个点，请使用同系列全部点或同数据集全部点');
 // Axes are eligible only when their visible border intersects the rectangle.
 for(const o of objects.filter(o=>o.kind==='axes'&&o.bounds)){const [x,y,w,h]=o.bounds;if([[x,y,x+w,y],[x,y+h,x+w,y+h],[x,y,x,y+h],[x+w,y,x+w,y+h]].filter(v=>shape?shape.lineCoverage(v.slice(0,2),v.slice(2))>=.7:segment(v.slice(0,2),v.slice(2),region)).length>=3)targets.push(structuredClone(o));}
 // A child legend label/symbol is the target, not its entire container as well.
 if(targets.some(o=>o.component?.startsWith('legend_'))){const i=targets.findIndex(o=>o.kind==='legend');if(i>=0){const labels=objects.filter(o=>o.component?.startsWith('legend_text_'));if(!labels.length||!labels.every(o=>targets.some(t=>t.id===o.id)))targets.splice(i,1);else targets[i].scope='entire_legend';}}
 if(targets.length>80)throw Error('框选对象过多，请缩小区域');
 const primary=targets.filter(o=>o.kind!=='curve'&&o.kind!=='axes');
 const prefix=stroke?(stroke.closed?'已圈选':'已涂选'):'已框选';
 return {id:'region',kind:'region',bounds:region,...(stroke?{stroke:structuredClone(stroke)}:{}),targets,label:primary.length?`${prefix} · ${primary.length} 组对象${count?' / '+count+' 点':''}`:targets.length?prefix+' · 曲线或坐标':prefix+' · 此处暂无可编辑对象',note:scene.sampled?'此图点位清单经过抽样；不能对区域内数据点进行完整批量编辑。可选择整个系列或文字，或缩小源数据范围后重新绘图。':targets.length?'优先修改选区内对象；只有用户明确要求整条曲线时才选择 scope=entire_series。':'选区内未找到支持的图形对象；请重新框选或解释当前操作无法完成。'};
}
module.exports={resolve,inside,segment,freehand,trimLoop};
