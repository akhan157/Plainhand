// Reproducible dependency tracing check, not a substitute for `vercel build`.
//
//   node scripts/cloud/trace-build.mjs [--out <dir>]
//
// Writes the traced bundle to <dir> (default tmp/hosted-trace, which CI and
// `npm run build:cloud:trace` use) and its manifest beside it as <dir>-manifest.json.
import {nodeFileTrace} from '@vercel/nft';
import {cp, mkdir, readdir, stat, rm, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {parseArgs} from 'node:util';
const {values:options}=parseArgs({options:{out:{type:'string'}}});
const root=process.cwd();
if(options.out!==undefined&&!options.out.trim())throw new Error('--out needs a directory.');
const destination=path.resolve(root,options.out||'tmp/hosted-trace');
// The destination is deleted first, so it must never be the checkout or one of its parents.
const relativeToDestination=path.relative(destination,root);
if(destination===path.parse(destination).root||!relativeToDestination.startsWith('..')&&!path.isAbsolute(relativeToDestination))throw new Error('Refusing to trace into '+destination+': it contains the checkout.');
const manifest=destination+'-manifest.json';
await rm(destination,{recursive:true,force:true});
const {fileList,warnings}=await nodeFileTrace(['api/index.mjs','scripts/cloud/render-smoke.mjs'],{base:root,processCwd:root});
async function include(directory) {
 for(const entry of await readdir(directory,{withFileTypes:true})) {const name=path.join(directory,entry.name);if(entry.isDirectory())await include(name);else fileList.add(name);}
}
await include('plainhand/web');
await include('node_modules/@sparticuz/chromium/bin');
fileList.add('node_modules/pdfjs-dist/legacy/build/pdf.worker.mjs');
let bytes=0;
for(const file of fileList) {const target=path.join(destination,file);await mkdir(path.dirname(target),{recursive:true});await cp(file,target,{dereference:true});bytes+=(await stat(file)).size;}
for(const file of ['chromium.br','fonts.tar.br','al2023.tar.br','swiftshader.tar.br'])assertPresent('node_modules/@sparticuz/chromium/bin/'+file);
function assertPresent(file){if(!fileList.has(file))throw new Error('Missing required runtime asset: '+file);}
assertPresent('node_modules/pdfjs-dist/legacy/build/pdf.worker.mjs');
if(bytes>=250*1024*1024)throw new Error('Trace exceeds Vercel 250 MB function limit.');
await mkdir(path.dirname(manifest),{recursive:true});
await writeFile(manifest,JSON.stringify({bytes,files:fileList.size,warnings:[...warnings].map(w=>w.message)},null,2));
console.log(JSON.stringify({bytes,files:fileList.size,warnings:warnings.size,destination:path.relative(root,destination)||'.'}));
