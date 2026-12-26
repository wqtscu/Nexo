// Reproducible local bundle of stackedlol/ascii-sharks, MIT (drewdi, 2026).
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {stripTypeScriptTypes} from 'node:module';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const ambient=path.join(root,'resources/ambient'),out=path.join(ambient,'ocean');
const names=['math','species','world','renderer','engine'];
const source=JSON.parse(await fs.readFile(path.join(ambient,'SOURCE.json'),'utf8'));
let bundle='/* stackedlol/ascii-sharks | MIT | Copyright (c) 2026 drewdi. See ../LICENSE.txt. */\n(()=>{\n"use strict";\n';
for(const name of names){
 const input=await fs.readFile(path.join(ambient,'upstream',name+'.ts'),'utf8');
 const sha256=crypto.createHash('sha256').update(input).digest('hex');
 const entry=source.vendoredFiles.find(x=>x.path==='upstream/'+name+'.ts');
 if(entry&&entry.sha256!==sha256)throw Error('Vendored upstream changed: '+name);
 if(!entry)source.vendoredFiles.push({path:'upstream/'+name+'.ts',upstreamPath:'src/'+name+'.ts',sha256});
 // Parameter properties are syntax sugar; explicitly lower only these three
 // pinned constructors before type stripping (also works with Node 26).
 let lowered=input.replace('constructor(private canvas: HTMLCanvasElement) {','private canvas: HTMLCanvasElement; constructor(canvas: HTMLCanvasElement) { this.canvas=canvas;')
  .replace('constructor(private canvas: HTMLCanvasElement, sharks?: SharkSpec[]) {','private canvas: HTMLCanvasElement; constructor(canvas: HTMLCanvasElement, sharks?: SharkSpec[]) { this.canvas=canvas;')
  .replace(/constructor\(\s*private sharkSpecs: SharkSpec\[\] = DEFAULT_SHARKS,\s*private fishCount\?: number,\s*\) \{\}/,'private sharkSpecs: SharkSpec[]; private fishCount?: number; constructor(sharkSpecs: SharkSpec[] = DEFAULT_SHARKS, fishCount?: number) { this.sharkSpecs=sharkSpecs; this.fishCount=fishCount; }');
 let js=stripTypeScriptTypes(lowered,{mode:'strip'});
 const exports=[...js.matchAll(/export\s+(?:const|let|var|function|class)\s+(\w+)/g)].map(x=>x[1]);
 js=js.replace(/import\s*\{([^}]+)\}\s*from\s*["']\.\/(\w+)["'];?/g,(_,items,dependency)=>`const {${items}}=${dependency};`).replace(/\bexport\s+(?=(?:const|let|var|function|class)\b)/g,'');
 if(/\bimport\s/.test(js)||/\bexport\s/.test(js))throw Error('Unbundled module syntax: '+name);
 bundle+=`const ${name}=(()=>{\n${js}\nreturn {${exports.join(',')}};\n})();\n`;
}
const adapter=await fs.readFile(path.join(out,'adapter.js'),'utf8');
bundle+=adapter+'\n})();\n';
await fs.writeFile(path.join(out,'ocean.js'),bundle);
source.adaptation={generator:'scripts/build-ascii-ocean.mjs',minimumGeneratorNode:'22.13',runtime:'Local Canvas World + AsciiRenderer + OceanEngine, all five upstream modules transformed without algorithm edits',entry:'ocean/index.html',script:'ocean/ocean.js',format:'ordinary IIFE; no ESM loader, fetch, RPC or network',providerKinds:['hammerhead','zebra','classic','tiger','thresher'],description:'Full real-time upstream boids, pursuit, follow-the-leader 20-joint spine, banking fins, travelling wave, original glyph shading and wake diffusion. Local adapter only gates provider state, lifecycle, palette compositing, layout and per-provider rendered-glyph collision acceptance. Reachable collision recovery steers the original pursuit mechanism and translates the historical spine through raster-checked free corridors; unavailable poses remain frozen. Visible unfocused hosts continue scheduling. Boundary turns may dip partly offscreen as in the upstream scene. No precomputed pose bank.',bundleBytes:Buffer.byteLength(bundle),bundleSha256:crypto.createHash('sha256').update(bundle).digest('hex')};
await fs.writeFile(path.join(ambient,'SOURCE.json'),JSON.stringify(source,null,2)+'\n');
console.log(`Bundled five pinned upstream modules and local adapter: ${Buffer.byteLength(bundle)} bytes`);
