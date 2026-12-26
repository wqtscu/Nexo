'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const {root,build} = require('./test-paths.cjs');
const services = require('../../app/models/services.cjs');

test('notebook capture preserves raw materials, checks image/text evidence and rejects obsolete revisions',async () => {
  const dataRoot = await fs.mkdtemp(path.join(build,'capture-'));
  const actual = services.callDeepSeek;
  let answer,requests=0;
  services.callDeepSeek = async (_auth,_model,body) => {
    requests++;
    const result = await answer(body.messages[1].content);
    return {choices:[{finish_reason:'stop',message:{content:JSON.stringify(result)}}]};
  };
  const studio = require('../studio-core.cjs').createStudio({projectRoot:root,dataRoot,
    emit:()=>{},dialog:async()=>({canceled:true}),openPath:async()=>{},openExternal:async()=>{}});
  try {
    await studio.initialize();
    const h = studio.handlers;
    const project_id = (await h.notebookProjectCreate({name:'Synthetic capture'})).id;
    const other = (await h.notebookProjectCreate({name:'Other database'})).id;
    const notes = 'Legacy lab record stays private and unchanged';
    const text = 'Sample A was held at 25 ± 1 °C during calibration, then cooled to -20 °C. Charge 125.5 mAh.';
    let r = await h.notebookSave({project_id,payload:{name:'Fixture A',status:'running',notes,notesRTF:'e30=',researchLinks:[],captureText:text}});
    const args = () => ({project_id,id:r.id,expected_revision:r.revision});
    const call = () => h.notebookSummarizeCapture(args());
    await h.settingsSave({networkMode:'offline'});
    await assert.rejects(call(),/原始材料已保存/);
    assert.equal(requests,0);
    await h.settingsSave({model:'deepseek-flash',apiKey:'synthetic-only',networkMode:'cloud',cloudConsentVersion:1});
    const temp = {label:'Temperature',value:'25 ± 1',unit:'°C',source:'text',quote:'25 ± 1 °C'};
    answer = content => {
      assert.equal(JSON.parse(content).text,text);
      assert.ok(!content.includes(notes));
      return {summary:'Sample A held at target temperature.',quantities:[temp,{...temp,value:'250'},{...temp,value:'5'},{...temp,value:'20',quote:'20 °C'},{...temp,value:'25.5',unit:'mA',quote:'25.5 mA'}]};
    };
    r = await call();
    assert.equal(r.payload.captureAnalysis.quantities.length,1);
    assert.equal(r.payload.notesRTF,'e30=');
    assert.equal((await call()).revision,r.revision);
    assert.equal(requests,1);
    const png = path.join(dataRoot,'reading.png');
    // Generate a valid fixture with the bundled research runtime; bytes in the model request must match.
    const {execFileSync} = require('node:child_process');
    execFileSync(path.join(root,'work/.venv/bin/python'),['-c','from PIL import Image,ImageDraw; import sys; im=Image.new("RGB",(240,80),"white"); ImageDraw.Draw(im).text((10,20),"pH 7.0",fill="black"); im.save(sys.argv[1])',png]);
    const raw = await fs.readFile(png);
    r = await h.notebookAttach({...args(),path:png,captureImage:true});
    const imageId = r.payload.captureImageIds[0];
    await assert.rejects(h.notebookSummarizeCapture({...args(),project_id:other}));
    answer = content => {
      assert.equal(content[2].image_url.url,'data:image/png;base64,'+raw.toString('base64'));
      return {summary:'Sample A at 25 ± 1 °C, pH 7.0.',quantities:[temp,{label:'pH',value:'7.0',unit:'',source:'image-1',quote:'pH 7.0'}]};
    };
    r = await call();
    assert.equal(r.payload.captureAnalysis.quantities[1].source,imageId);
    const imageAndText = r.revision;
    r = await h.notebookSave({...args(),payload:{captureText:''}});
    assert.equal(r.payload.captureAnalysis,undefined);
    assert.ok((await h.notebookHistory({project_id,id:r.id})).revisions.find(v=>v.revision===imageAndText).payload.captureAnalysis);
    answer = content => {
      assert.equal(content.length,2);
      return {summary:'pH 7.0',quantities:[{label:'pH',value:'7.0',unit:'',source:'image-1',quote:'pH 7.0'}]};
    };
    r = await call();
    await h.settingsSave({model:'deepseek-v4-pro'});
    await assert.rejects(call(),/可识别的文字/);
    answer = content => {
      assert.deepEqual(JSON.parse(content),{source:'image-1',ocr:'pH 7.0'});
      return {summary:'pH 7.0',quantities:[{label:'pH',value:'7.0',unit:'',source:'image-1',quote:'pH 7.0'}]};
    };
    r = await h.notebookSummarizeCapture({...args(),ocr:{[imageId]:'pH 7.0'}});
    assert.equal(r.payload.captureAnalysis.usedOCR,true);
    r = await h.notebookSave({...args(),payload:{captureText:'Observation one',captureImageIds:[]}});
    answer = async () => {
      r = await h.notebookSave({...args(),payload:{captureText:'Newer observation'}});
      return {summary:'Obsolete',quantities:[]};
    };
    await assert.rejects(call(),/版本冲突/);
    const final = (await h.notebookState({project_id})).records.find(x=>x.id===r.id);
    assert.equal(final.payload.notes,notes);
    assert.equal(final.payload.captureText,'Newer observation');
    assert.deepEqual(final.payload.attachment_ids,[imageId]);
    assert.equal(final.payload.captureAnalysis,undefined);
    const {experimentContext}=await h.notebookOpenChat({project_id,id:r.id});
    assert.equal(experimentContext.notes,notes+'\n\nNewer observation');
    assert.equal(experimentContext.captureAnalysis,undefined);
    assert.ok(!JSON.stringify(experimentContext).includes(imageId));

    const txt = path.join(dataRoot,'log.md');
    await fs.writeFile(txt,'Calibration = 32.5 mV','utf8');
    r = await h.notebookAttach({...args(),path:txt,captureTextFile:true});
    assert.equal(r.payload.captureText,'Newer observation\n\nCalibration = 32.5 mV');
    assert.equal(r.payload.attachment_ids.length,2);
    r = await h.notebookAttach({...args(),path:txt,captureTextFile:true});
    assert.equal(r.payload.attachment_ids.length,2);
    assert.equal(r.payload.captureText.split('Calibration').length,2);
    assert.deepEqual(r.payload.captureImageIds,[]);
  } finally {
    services.callDeepSeek=actual;
    await studio.close();
    await fs.rm(dataRoot,{recursive:true,force:true});
  }
});
