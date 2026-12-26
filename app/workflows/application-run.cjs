'use strict';

// Private adapter called by the companion UI. Scientific execution and input
// validation use the same pinned workflow and isolation as ordinary chat.
const {createLibrary} = require('./library.cjs');
const {localInputs} = require('./service.cjs');
const {refOf, requireThat} = require('./contract.cjs');
const {runTrial} = require('./draft-trial.cjs');

(async()=>{
    const chunks=[];
    for await (const chunk of process.stdin) chunks.push(chunk);
    const {directory,root,ref,draft,parameters,files,validationError}=JSON.parse(Buffer.concat(chunks));
    const library=createLibrary({directory,projectRoot:root});
    try {
        let run;
        if (draft) {
            const active = library.draft(draft.id);
            requireThat(active.revision === draft.revision && refOf(active.workflow).digest === ref.digest, '草稿已更新，请重新打开预览');
            run = await runTrial(library, active, parameters, files, {validationError});
        } else {
            if (validationError) throw Error(validationError);
            run = await library.run({ref, inputs:await localInputs(parameters,files),record:false});
        }
        console.log(JSON.stringify({outputs:run.outputs}));
    } finally {
        library.close();
    }
})().catch(error=>{
    console.log(JSON.stringify({error:String(error.message||error).slice(0,1000)}));
    process.exitCode=1;
});
