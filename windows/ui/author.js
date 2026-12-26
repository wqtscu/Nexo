import {call,toast} from './shell.js'

export async function share(item){
 const {base64}=await call('windows.exportAgent',{ref:item.ref})
 const filename=item.ref.id.replace(/[^a-zA-Z0-9_-]+/g,'-')+'.nexoagent'
 if(await call('host.save',{name:filename,base64}))toast('已导出工具，分享前请核对样例数据是否可公开。')
}
export {author} from './workflow-editor.js'
