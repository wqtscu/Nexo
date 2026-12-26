'use strict';
const path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const {createClient}=require('./background-client.cjs');
function directoryFor(dataRoot){
 const absolute=path.resolve(dataRoot),qa=path.join(os.homedir(),'Library/Application Support/Research Assistant QA');
 // Isolated QA must never start or access the user's real background instance.
 if(absolute.startsWith(qa+path.sep)||absolute.startsWith(path.resolve(__dirname,'../../build/local-candidates')+path.sep))return path.join(absolute,'background');
 return path.join(os.homedir(),'Library/Application Support/Research Assistant','Background',crypto.createHash('sha256').update(absolute).digest('hex').slice(0,20));
}
function install({handlers,projectRoot,root,directory}){
 let client;
 function current(){const destination=directory||directoryFor(root());if(!client||client.directory!==destination)client=createClient({projectRoot,directory:destination});return client}
 handlers.backgroundStatus=()=>current().status();
 handlers.backgroundStart=()=>current().start();
 handlers.backgroundStop=()=>current().stop();
 for(const action of ['state','startSession','stopSession','createTask','upsertTask','pauseTask','resumeTask','runNow','cancelRun','markInboxRead'])handlers['background'+action[0].toUpperCase()+action.slice(1)]=(args={})=>current().call(action,args);
 return {directory:()=>current().directory};
}
module.exports={install,directoryFor};
