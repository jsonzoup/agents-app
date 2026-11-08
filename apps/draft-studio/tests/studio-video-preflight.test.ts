import {seedEditorial,narrative,observations} from "./fixtures/editorial";
import {test,expect} from 'bun:test';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {StudioRepository} from '../lib/studio/repository';
import {StudioService} from '../lib/studio/service';
import {digest} from '../lib/studio/domain';
import {validateSceneCode} from '../lib/studio/video-contract';

test('reject JavaScript and mismatched scene order before accepting a scene',()=>{
 expect(()=>validateSceneCode('"use strict"; const canvas = 1;')).toThrow('Python');
 const code='from manimlib import *\nclass DraftVideoScene(Scene):\n    def construct(self):\n        self.mark_scene("s1")\n        self.wait(20)\n        self.mark_scene("__end__")';
 expect(()=>validateSceneCode(code,['s2'])).toThrow('顺序');
 expect(()=>validateSceneCode(code,['s1'])).not.toThrow();
});

test('video preparation selects exact intact current voices, exposes malformed scripts and never queues generation',async()=>{
 const home=await mkdtemp(path.join(tmpdir(),'studio-video-preflight-')),repo=new StudioRepository(path.join(home,'db.sqlite')),service=new StudioService(home,repo);
 try{
  const {project}=service.createProject('fixture','article','create');
  const code='from manimlib import *\nclass DraftVideoScene(Scene):\n    def construct(self):\n        self.mark_scene("s1")\n        self.wait(20)\n        self.mark_scene("__end__")';
  seedEditorial(service,project.id);
  const scenes=[{id:'s1',narration:'same narration',duration:20},{id:'s2',narration:'second narration',duration:12}];
  repo.put('video_script',project.id,{...narrative(scenes),contentRevision:1,stale:false},0);
  repo.put('scene_variant',`${project.id}:portrait`,{contentRevision:1,sceneCode:code,stale:false},0);
  const save=(role:string)=>service.artifacts.save({ownerType:'project',ownerId:project.id,sourceRevision:1,bytes:Buffer.from(role),extension:'bin',mime:'application/octet-stream',role,title:role});
  const audio=await save('narration'),timing=await save('word_timestamps');
  for(const asset of [audio,timing])repo.put('media_provenance',`voice:${asset.id}`,{sceneId:'s1',narrationHash:digest(scenes[0].narration)},0);
  repo.put('job','good',{kind:'voice_generate',ownerType:'project',ownerId:project.id,state:'succeeded',input:{sceneId:'s1',narration:scenes[0].narration,contentRevision:1},result:{audioAssetId:audio.id,timestampAssetId:timing.id},config:{}},0);
  repo.put('job','unknown',{kind:'voice_generate',ownerType:'project',ownerId:project.id,state:'failed',submission:'unknown',input:{sceneId:'s1',narration:scenes[0].narration,contentRevision:1},config:{}},0);
  const prepared=await service.prepareVideo(project.id,'portrait');
  expect(prepared.scenes[0]).toMatchObject({...scenes[0],audioAssetId:audio.id,timestampAssetId:timing.id});
  expect(prepared.gaps).toContain('缺少同方向封面');expect(prepared.gaps.some(g=>g.includes('s2'))).toBe(true);
  expect(repo.list('job').total).toBe(2);
  expect(repo.list('intent').total).toBe(0);
  repo.put('video_script',project.id,{contentRevision:1,scenes:{invalid:true}},1);
  await expect(service.prepareVideo(project.id,'portrait')).rejects.toThrow();
 }finally{await service.close();repo.close();await rm(home,{recursive:true,force:true});}
},15000);

test('cover completion binds once through durable receipt without waking a model or replacing user selection',async()=>{
 const home=await mkdtemp(path.join(tmpdir(),'studio-cover-receipt-')),repo=new StudioRepository(path.join(home,'db.sqlite')),service=new StudioService(home,repo);
 try{
  const {project,conversation}=service.createProject('fixture','article','create');
  const cover=await service.artifacts.save({ownerType:'project',ownerId:project.id,sourceRevision:1,bytes:Buffer.from('cover'),extension:'png',mime:'image/png',role:'cover',title:'cover',format:'cover_portrait',width:1024,height:1536});
  repo.put('execution_budget',conversation.id,{status:'settled'},0);
  service.jobs.register('image_generate',async()=>({assetId:cover.id,stale:false}));
  const job=service.jobs.submit({kind:'image_generate',ownerType:'project',ownerId:project.id,conversationId:conversation.id,input:{projectId:project.id,format:'cover_portrait',contentRevision:1},config:{}},'cover');
  await service.jobs.wait(job.id,5000);await service.jobs.deliver();
  expect(repo.get<any>('composition',project.id)?.data.value.coverPortrait).toBe(cover.id);
  const rev=repo.get('composition',project.id)!.revision;await service.jobs.deliver();expect(repo.get('composition',project.id)!.revision).toBe(rev);
  expect(repo.list('intent').total).toBe(0);
 }finally{await service.close();repo.close();await rm(home,{recursive:true,force:true});}
},15000);

test('prepare reuses an intact unbound directional cover without regenerating or changing layout',async()=>{
 const home=await mkdtemp(path.join(tmpdir(),'studio-cover-preflight-')),repo=new StudioRepository(path.join(home,'db.sqlite')),service=new StudioService(home,repo);
 try{
  const {project}=service.createProject('fixture','article','create');
  const save=async(ownerId:string,format:string,width:number,height:number)=>{
   const a=await service.artifacts.save({ownerType:'project',ownerId,sourceRevision:1,bytes:Buffer.from(ownerId+format),extension:'png',mime:'image/png',role:'cover',title:'cover',format,width,height});
   repo.put('media_provenance',`image:${a.id}`,{model:'gpt-image-2'},0);return a;
  };
  const portrait=await save(project.id,'cover_portrait',1024,1536);
  const landscape=await save(project.id,'cover_landscape',1536,1024);
  await save('other-project','cover_portrait',1024,1536);
  seedEditorial(service,project.id);
  const p=await service.prepareVideo(project.id,'portrait'),l=await service.prepareVideo(project.id,'landscape');
  expect(p.coverAssetId).toBe(portrait.id);expect(l.coverAssetId).toBe(landscape.id);expect(p.compositionRevision).toBe(0);
  expect(repo.get('composition',project.id)).toBeUndefined();expect(repo.list('job').total).toBe(0);
  repo.put('asset',portrait.id,{...portrait.data,stale:true},portrait.revision);
  expect((await service.prepareVideo(project.id,'portrait')).coverAssetId).toBeUndefined();
 }finally{await service.close();repo.close();await rm(home,{recursive:true,force:true});}
},15000);
