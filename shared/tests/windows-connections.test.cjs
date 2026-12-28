'use strict'
const test=require('node:test')
const assert=require('node:assert/strict')
const {dispatch}=require('../../windows/protocol.cjs')
const id='__host_key__:'+'b'.repeat(32)
function setup(){
 const service={channel:'byok',managedAvailable:true,connected:false,credentialID:'nexo-managed-'+'a'.repeat(64),modelIDs:['api']}
 const state={networkMode:'offline',commercial:service,modelOptions:{models:[{id:'api',provider:'qwen'},{id:'plan',provider:'chatgpt'}]}}
 let verified=0,requests=0
 const h={settingsGet:async()=>state,
  commercialCredentialLoad:async p=>{if(p.verify)verified++;service.connected=!!p.token},
  commercialSetChannel:async p=>{service.channel=p.channel},
  commercialStatus:async()=>{
   requests++
   return {account:{remainingMilliCredits:1500,spentMilliCredits:-5,private:'omit',models:[
    {model:'api',inputTokens:1,outputTokens:2,chargedMilliCredits:3,extra:'ignore'},{model:'other'}]}}
  }}
 return {service,state,counts:()=>[verified,requests],h,call:(method,params={},rid='ui')=>dispatch(h,{id:rid,method,params})}
}
test('platform credentials require native scope, the current gateway and permission to verify',async()=>{
 const {service,state,call,counts}=setup()
 const request={token:['nexo','q'.repeat(40)].join('_'),verify:true,credentialID:service.credentialID}
 const load=(params,rid=id)=>call('commercialCredentialLoad',params,rid)
 assert.equal(await call('windows.managedID',{},id),service.credentialID)
 await assert.rejects(load(request,'ui'))
 await assert.rejects(load(request))
 await assert.rejects(load({...request,verify:false,credentialID:'other'}))
 await assert.rejects(load({...request,verify:false,token:'wrong'}))
 assert.equal(await load({...request,verify:false}),true)
 await assert.rejects(call('commercialStatus',{confirmed:true}))
 assert.deepEqual(counts(),[0,0])
 state.networkMode='cloud'
 assert.equal(await load(request),true)
 await assert.rejects(call('commercialStatus'))
 const record=await call('commercialStatus',{confirmed:true})
 assert.deepEqual(counts(),[1,1])
 assert.deepEqual(record,{remainingMilliCredits:1500,spentMilliCredits:null,heldMilliCredits:null,
  models:[{model:'api',inputTokens:1,cachedTokens:null,outputTokens:2,chargedMilliCredits:3}]})
 const route={channel:'managed',model:'api',confirmed:true}
 for(const patch of [{confirmed:false},{model:'plan'},{channel:'other'}])await assert.rejects(call('commercialSetChannel',{...route,...patch}))
 await call('commercialSetChannel',route)
 assert.equal(service.channel,'managed')
 await load({...request,token:'',verify:false})
 assert.equal(service.channel,'byok')
 assert.equal(service.connected,false)
 await assert.rejects(call('commercialSetChannel',route))
})
test('compatibility file changes stay inside the native request boundary',async()=>{
 const {call,h}=setup()
 const events=[]
 for(const name of ['credentialsFileOpen','credentialsFileReload','credentialsFileSave']){
  h[name]=async()=>{events.push(name);return {private:'never return'}}
  await assert.rejects(call(name))
  if(name!=='credentialsFileSave')assert.equal(await call(name,{},id),true)
 }
 const save=patch=>call('credentialsFileSave',{provider:'qwen',apiKey:'x'.repeat(16),...patch},id)
 for(const patch of [{provider:'chatgpt'},{apiKey:'short'},{qwenRegion:'other'}])await assert.rejects(save(patch))
 assert.equal(await save({qwenRegion:'intl'}),true)
 assert.deepEqual(events,['credentialsFileOpen','credentialsFileReload','credentialsFileSave'])
})
