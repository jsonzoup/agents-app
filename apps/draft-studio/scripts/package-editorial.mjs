import {mkdtemp,mkdir,readFile,writeFile,readdir,copyFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import JSZip from 'jszip';
import {fileURLToPath} from 'node:url';
const app=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const stage=await mkdtemp(path.join(tmpdir(),'draft-editorial-pack-'));
const root=path.join(stage,'package');await mkdir(root);
const allow=['package.json','index.js','cordis.patch.yml','locale/en.json','locale/zh.json','icon.svg','README.md','LICENSE'];
for(const relative of allow){const target=path.join(root,relative);await mkdir(path.dirname(target),{recursive:true});const bytes=await readFile(path.join(app,'plugin/editorial',relative));await writeFile(target,bytes.toString('utf8').replace(/^\uFEFF/,''));}
const skillRoot=path.join(app,'harness/skills/draft-studio-editorial-v2');
const skillFiles=['SKILL.md','references/contracts.md','references/editorial-method.md','references/review.md'];
for(const relative of skillFiles){const target=path.join(root,'skills/draft-studio-editorial-v2',relative);await mkdir(path.dirname(target),{recursive:true});await copyFile(path.join(skillRoot,relative),target);}
const workflowTarget=path.join(root,'skills/draft-studio-workflow-v3');await mkdir(workflowTarget,{recursive:true});await copyFile(path.join(app,'harness/skills/draft-studio-workflow-v3/SKILL.md'),path.join(workflowTarget,'SKILL.md'));
const sums={};async function walk(dir,prefix=''){for(const entry of (await readdir(dir,{withFileTypes:true})).sort((a,b)=>a.name.localeCompare(b.name))){const key=prefix+entry.name;if(entry.isDirectory())await walk(path.join(dir,entry.name),key+'/');else sums[key]=createHash('sha256').update(await readFile(path.join(dir,entry.name))).digest('hex');}}
await walk(root);await writeFile(path.join(root,'SHA256SUMS.json'),JSON.stringify(sums,null,2)+'\n');
const output=path.join(app,'releases');await mkdir(output,{recursive:true});
// No dependency install or lifecycle scripts, only the explicit clean staging directory.
const packed=spawnSync(process.platform==='win32'?'npm.cmd':'npm',['pack',root,'--ignore-scripts','--json','--pack-destination',output],{encoding:'utf8',shell:process.platform==='win32',windowsHide:true});
if(packed.status!==0)throw new Error('Plugin npm pack failed: '+packed.stderr);
const result=JSON.parse(packed.stdout)[0];
const expected=new Set([...Object.keys(sums),'SHA256SUMS.json']);
for(const item of result.files)if(!expected.delete(item.path))throw new Error('Unexpected packed file: '+item.path);
if(expected.size)throw new Error('Missing packed resources: '+[...expected]);
const zip=new JSZip();for(const relative of [...Object.keys(sums),'SHA256SUMS.json'].sort())zip.file(relative,await readFile(path.join(root,relative)),{date:new Date('2026-01-01T00:00:00Z'),createFolders:false});
const zipPath=path.join(output,'draft-studio-workflow-v3-3.0.0.zip');await writeFile(zipPath,await zip.generateAsync({type:'nodebuffer',compression:'DEFLATE'}));
const tgzPath=path.join(output,result.filename);const artifacts={version:'workflow-v3',files:result.files.length,tgz:tgzPath,zip:zipPath,sha256:{tgz:createHash('sha256').update(await readFile(tgzPath)).digest('hex'),zip:createHash('sha256').update(await readFile(zipPath)).digest('hex')}};
// The unique temporary staging directory contains only this task’s copies.
if(path.dirname(stage)!==tmpdir()||!path.basename(stage).startsWith("draft-editorial-pack-"))throw new Error("Unexpected staging path");
await rm(stage,{recursive:true,force:true});
await writeFile(path.join(output,'workflow-v3-package.json'),JSON.stringify(artifacts,null,2)+'\n');console.log(JSON.stringify(artifacts,null,2));
