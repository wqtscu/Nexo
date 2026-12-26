'use strict';
const fs=require('node:fs/promises'),path=require('node:path'),{randomUUID}=require('node:crypto');
async function recover({artifact,paths,root,signal}){
 const base=await fs.realpath(artifact.out),request=JSON.parse(await fs.readFile(path.join(base,'request.json'),'utf8'));
 const within=name=>{if(typeof name!=='string'||path.isAbsolute(name)||name.split(/[\\/]/).includes('..'))throw Error('图形快照路径无效');return path.join(base,name)};
 const inputs=await Promise.all(request.inputs.map(async input=>{const file=within(input.data),metadata=within(input.metadata);if(await fs.realpath(file)!==file||await fs.realpath(metadata)!==metadata)throw Error('快照不允许符号链接');return {id:input.dataset_id,title:input.label,path:file,metadata};}));
 const code=await fs.readFile(path.join(base,'plot.py'),'utf8');let baseArtifact;
 try{if((await fs.lstat(path.join(base,'base'))).isDirectory())baseArtifact=path.join(base,'base')}catch(error){if(error.code!=='ENOENT')throw error}
 return require('./code-plot.cjs').execute({paths,job:path.join(root,'cache','code-jobs',randomUUID()),inputs,code,style:request.style||{},baseArtifact,interactionOnly:true,signal});
}
function operations(session,args){
 const wb=require('./workbench.cjs');const patch=wb.selectedEdits(session,args);wb.guard(session,patch,{targeted:true});
 const selection=session.selection,available=['region','multi'].includes(selection.kind)?selection.targets:[selection];
 return (args.edits||[{changes:args.changes,targetIds:args.targetIds,pointIndices:args.pointIndices}]).flatMap(edit=>{
  const ids=edit.targetIds||args.targetIds;const targets=ids?available.filter(t=>ids.includes(t.id)):available.filter(t=>selection.kind!=='region'||!['axes','curve'].includes(t.kind));
  return targets.map(target=>({target:{...target,...(edit.pointIndices?{point_indices:edit.pointIndices}:{})},changes:edit.changes}));
 });
}
function code(original,ops){return original+'\n# Nexo: edit only locally selected artists; retain source coordinates.\nimport json as _nexo_json\nfrom custom_interaction import apply_edits as _nexo_apply\n_nexo_apply(fig, _nexo_json.loads('+JSON.stringify(JSON.stringify(ops))+'))\n';}
module.exports={recover,operations,code};
