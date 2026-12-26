'use strict';
function referenceFilename(dataset){
 const original=dataset.sourceFilename||dataset.context?.original_filename;
 const name=original||String(dataset.title||'').replace(/\s·\s.*$/,'');
 // Native references need a display name, never the original full filesystem path.
 return String(name).split(/[\\/]/).pop();
}
module.exports={referenceFilename};
