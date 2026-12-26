// Startup must never follow historical external paths. Only verified, managed snapshots are reopened.
const fs=require('node:fs/promises'),path=require('node:path'),crypto=require('node:crypto');
const {COPYFILE_FICLONE}=require('node:fs').constants;

async function sha256File(file, signal) {
    signal?.throwIfAborted();
    const handle = await fs.open(file, 'r');
    try {
        const hash = crypto.createHash('sha256');
        const buffer = Buffer.allocUnsafe(256 * 1024);
        for (;;) {
            signal?.throwIfAborted();
            const {bytesRead} = await handle.read(buffer, 0, buffer.length, null);
            if (bytesRead === 0) return hash.digest('hex');
            hash.update(buffer.subarray(0, bytesRead));
        }
    } finally {
        await handle.close();
    }
}

const inside=(file,base)=>typeof file==='string'&&path.resolve(file).startsWith(path.resolve(base)+path.sep);
function managed(entry,root){return inside(entry.path,path.join(root,'datasets'))&&inside(entry.metadata,path.join(root,'datasets'))}
async function copyDataset(dataFile, metadataFile, root) {
    const parent = path.join(root, 'datasets');
    const target = path.join(parent, crypto.randomUUID());
    await fs.mkdir(parent, {recursive: true, mode: 0o700});
    await fs.mkdir(target, {mode: 0o700});
    try {
        const file = path.join(target, 'data.csv');
        const metadata = path.join(target, 'data.metadata.json');
        await fs.copyFile(dataFile, file, COPYFILE_FICLONE);
        await fs.copyFile(metadataFile, metadata, COPYFILE_FICLONE);
        await fs.chmod(file, 0o600);
        await fs.chmod(metadata, 0o600);
        return {path: file, metadata};
    } catch (error) {
        await fs.rm(target, {recursive: true, force: true});
        throw error;
    }
}
async function recoverEntries(sessions,root,resources){
 const recovered=new Map();let migrated=0,unavailable=0;
 for(const s of sessions){const versions=[...(s.versions||[]),...[...(s.figures||[]),...(s.deletedFigures||[])].flatMap(f=>f.versions||[])];if(!s.datasetEntries&&s.datasetPath)s.datasetEntries=[{id:s.datasetId||crypto.randomUUID(),path:s.datasetPath,metadata:s.metadataPath}];
  for(const e of s.datasetEntries||[]){if(managed(e,root)){delete e.unavailable;continue}
   const version=versions.find(v=>v.datasetId===e.id)||((s.datasetEntries.length===1)?versions.find(v=>v.project?.input_sha256):null);
   const dataHash=e.cached?.sha256||version?.project?.input_sha256,metaHash=e.cached?.metadata_sha256||version?.project?.metadata_sha256;
   let destination=recovered.get(dataHash+'|'+metaHash);
   if(!destination&&dataHash&&metaHash){const candidates=[{path:path.join(resources,'faraday_rate_curves.csv'),metadata:path.join(resources,'faraday_rate_curves.metadata.json')}];
    for(const v of versions)if(inside(v.out,path.join(root,'projects')))candidates.push({path:path.join(v.out,'input.csv'),metadata:path.join(v.out,'metadata.json')});
    for (const candidate of candidates) {
     try {
      if (await sha256File(candidate.metadata) !== metaHash || await sha256File(candidate.path) !== dataHash) continue;
      destination = await copyDataset(candidate.path, candidate.metadata, root);
      recovered.set(dataHash+'|'+metaHash, destination);
      break;
     } catch { /* Try the next saved version. */ }
    }
   }
   if(destination){Object.assign(e,destination);if(e.cached)Object.assign(e.cached,destination);delete e.unavailable;migrated++;if(s.datasetId===e.id){s.datasetPath=e.path;s.metadataPath=e.metadata}}
   else{e.unavailable='历史外部数据没有可核实的本地副本，请通过导入按钮重新选择原数据。';unavailable++}
  }
 }
 return {migrated,unavailable};
}
module.exports={inside,managed,sha256File,copyDataset,recoverEntries};
