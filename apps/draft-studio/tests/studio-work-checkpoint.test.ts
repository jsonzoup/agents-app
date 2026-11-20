import {test,expect} from 'bun:test';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {StudioRepository} from '../lib/studio/repository';
import {workCheckpoint} from '../lib/studio/work-checkpoint';

test('authoritative checkpoint keeps complete IDs and independent revisions after summaries and excludes other owners',async()=>{
 const home=await mkdtemp(path.join(tmpdir(),'studio-work-checkpoint-')),repo=new StudioRepository(path.join(home,'db.sqlite'));
 try{
  const c=repo.conversation('project','p');repo.put('project','p',{title:'test'},0);repo.put('project','p',{title:'changed'},1);
  const jobId='4ba1e671-9cb2-428f-bc9a-948da3af23b5',assetId='a'.repeat(64);
  repo.put('job',jobId,{kind:'image_generate',ownerType:'project',ownerId:'p',state:'succeeded',input:{contentRevision:2,format:'cover_portrait'},config:{apiKey:'must-not-leak'},result:{assetId}},0);
  repo.put('job','other-project',{kind:'image_generate',ownerType:'project',ownerId:'other',state:'succeeded',input:{},result:{assetId:'other'}},0);
  const before=workCheckpoint(repo,c)!;expect(before.contentRevision).toBe(2);expect(before.compositionRevision).toBe(0);
  expect(before.jobs.items.map(j=>j.id)).toEqual([jobId]);expect(JSON.stringify(before)).toContain(assetId);expect(JSON.stringify(before)).not.toContain('must-not-leak');
  repo.put('composition','p',{value:{coverPortrait:assetId},contentRevision:2},0);
  expect(workCheckpoint(repo,c)!.compositionRevision).toBe(1);
  expect(workCheckpoint(repo,repo.conversation('research','r'))).toBeUndefined();
 }finally{repo.close();await rm(home,{recursive:true,force:true});}
});

test('checkpoint retains current illustrations despite newer stage records and exposes old images for explicit revalidation',async()=>{
 const home=await mkdtemp(path.join(tmpdir(),'studio-checkpoint-images-')),repo=new StudioRepository(path.join(home,'db.sqlite'));
 try{
  const c=repo.conversation('project','p');repo.put('project','p',{title:'test'},0);
  const image={ownerType:'project',ownerId:'p',sourceRevision:1,stale:false,mime:'image/png',role:'illustration',format:'rich_article'};
  repo.put('asset','current-illustration',image,0);
  repo.put('asset','old-illustration',{...image,sourceRevision:0,stale:true},0);
  repo.put('asset','foreign-illustration',{...image,ownerId:'other',stale:true},0);
  for(let i=0;i<25;i++)repo.put('asset',`stage-${i}`,{...image,role:'stage_snapshot',mime:'application/json'},0);
  const checkpoint=workCheckpoint(repo,c)!;
  expect(checkpoint.assets.items.map(a=>a.id)).toEqual(['current-illustration']);
  expect(checkpoint.assets.total).toBe(1);
  expect(checkpoint.historicalImages.items.map(a=>a.id)).toEqual(['old-illustration']);
  expect(checkpoint.historicalImages.guidance).toContain('image_reuse');
  expect(checkpoint.historicalImages.guidance).toContain('实际查看');
 }finally{repo.close();await rm(home,{recursive:true,force:true});}
});
