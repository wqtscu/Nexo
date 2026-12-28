'use strict';
// The Windows host owns process lifetime, DPAPI and native dialogs.
// Use exactly the desktop JSON-lines server and its lock and cancellation rules.
const path=require('node:path'),fs=require('node:fs'),os=require('node:os');
const root=path.join(__dirname,'..');
const profile=path.join(process.env.LOCALAPPDATA||path.join(os.homedir(),'AppData','Local'),'Nexo');
const data=path.resolve(process.env.VOLTF_NATIVE_DATA||path.join(profile,'native-data'));
Object.assign(process.env,{
 VOLTF_ROOT:root,VOLTF_NATIVE_DATA:data,NEXO_NATIVE_UI:'1',NEXO_STORE_BUILD:'0',
 NEXO_INITIAL_UI_LANGUAGE:'zh-Hans',NEXO_AGENT_CATALOG:path.join(root,'resources','agent-catalog'),
 NEXO_WORKFLOW_DATA:process.env.NEXO_WORKFLOW_DATA||path.join(profile,'workflow-data'),
 PYTHONUTF8:'1',PYTHONDONTWRITEBYTECODE:'1'
});
if(process.platform==='win32'){
 // Keep the worker bound to this app, regardless of inherited host settings.
 const labelHost=path.join(root,'Nexo.exe');
 if(fs.existsSync(labelHost))process.env.NEXO_SAMPLE_LABEL_HOST=labelHost;
 else delete process.env.NEXO_SAMPLE_LABEL_HOST;
 process.env.VOLTF_PYTHON ||= path.join(root,'runtime','python','python.exe');
 process.env.NEXO_WORKFLOW_PYTHON=process.env.VOLTF_PYTHON;
}
fs.mkdirSync(data,{recursive:true,mode:0o700});
try{
 fs.writeFileSync(path.join(data,'settings.json'),JSON.stringify({networkMode:'offline',preferences:{language:'zh-Hans',providerSharksEnabled:false}}),{flag:'wx',mode:0o600});
}catch(e){if(e.code!=='EEXIST')throw e}
require('../shared/server.cjs');
