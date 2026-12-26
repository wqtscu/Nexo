'use strict';
// Compact facts about rendered artists, not an inference from the model's patch.
function presentation(scene={}) {
 const objects=Array.isArray(scene.objects)?scene.objects:[],axes=objects.filter(o=>o.kind==='axes');
 const legends=objects.filter(o=>o.kind==='legend').slice(0,8).map(o=>{
  const b=o.bounds,a=(axes.find(a=>a.id?.split(':')[1]===o.id?.split(':')[1])||axes[0])?.bounds;
  if(!Array.isArray(b)||b.length!==4||!Array.isArray(a)||a.length!==4)return {id:o.id,placement:'unknown'};
  const [x,y,w,h]=b,[ax,ay,aw,ah]=a,epsilon=.001;
  return {id:o.id,placement:y+h<=ay+epsilon?'above':y>=ay+ah-epsilon?'below':x+w<=ax+epsilon?'left':x>=ax+aw-epsilon?'right':'inside',fully_visible:x>=0&&y>=0&&x+w<=1.001&&y+h<=1.001};
 });
 return {axes:axes.map(a=>({id:a.id,role:a.axis_role,inset_id:a.inset_id,xlim:a.xlim,ylim:a.ylim,bounds:a.bounds})),series:objects.filter(o=>o.kind==='curve').slice(0,40).map(o=>({key:o.series,axis:o.axis_role,connected:o.connected,...o.current_style})),legends};
}
module.exports={presentation};
