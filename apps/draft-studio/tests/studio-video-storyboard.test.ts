import {seedEditorial,narrative,observations} from "./fixtures/editorial";
import {test,expect} from 'bun:test';
import {mkdtemp,rm,readFile,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {validateStoryboard,storyboardFrame,storyboardBeatStarts,renderStoryboard,type Storyboard} from '../lib/studio/video-storyboard';
import {StudioRepository} from '../lib/studio/repository';
import {StudioService} from '../lib/studio/service';
import {StudioJobs} from '../lib/studio/jobs';
import {validateVideoWords} from '../lib/studio/video-timing';
const board:Storyboard={scenes:[{id:'s1',layout:'contrast',headline:'生成更快，核验更忙？',items:[{label:'生成',detail:'先完成可用初版'},{label:'核验',detail:'事实边界依然保留'}]},{id:'s2',layout:'steps',headline:'把核验写进流程',items:[{label:'拆任务'},{label:'找证据'},{label:'定责任'}]}]};
test('invalid word content and overlapping speech fail before rendering',()=>{
 expect(()=>validateVideoWords(undefined)).toThrow('时间戳');
 expect(()=>validateVideoWords([{text:3,begin_time:0,end_time:10}])).toThrow('时间戳');
 expect(()=>validateVideoWords([{text:'甲',begin_time:0,end_time:200},{text:'乙',begin_time:100,end_time:300}])).toThrow('重叠');
 expect(()=>validateVideoWords([{text:'甲',begin_time:0,end_time:200},{text:'乙',begin_time:200,end_time:300}])).not.toThrow();
});
test('structured frames escape content and validate exact script order and screen density',()=>{
 expect(validateStoryboard(board,['s1','s2'])).toEqual(board);
 expect(()=>validateStoryboard(board,['s2','s1'])).toThrow('顺序');
 expect(()=>validateStoryboard({...board,scenes:board.scenes.map(s=>({...s,headline:'字'.repeat(23)}))},['s1','s2'])).toThrow();
 const svg=storyboardFrame({...board.scenes[0],headline:'<script> & "'},1,{width:720,height:1280},1,2);
 expect(svg).toContain('&lt;script&gt;');expect(svg).not.toContain('<script>');expect(svg).toContain('01 / 02');
 const anchored={...board.scenes[0],items:[board.scenes[0].items[0],{...board.scenes[0].items[1],cue:'核验'}]};
 const words=[{text:'生成',begin_time:0,end_time:1000,begin_index:0,end_index:2},{text:'核验',begin_time:7200,end_time:8500,begin_index:2,end_index:4}];
 expect(storyboardBeatStarts(anchored,12,words)).toEqual([0,7.2]);
 expect(storyboardBeatStarts({...anchored,items:[anchored.items[0],{...anchored.items[1],cue:'核 验！'}]},12,words)).toEqual([0,7.2]);
 expect(storyboardBeatStarts(anchored,12,[])).toEqual([0,6]);
});
test('scene save accepts a board without code, respects script revision and prepare uses only its dependencies',async()=>{
 const home=await mkdtemp(path.join(tmpdir(),'studio-board-tools-')),repo=new StudioRepository(path.join(home,'db.sqlite')),service=new StudioService(home,repo);
 try{
  const {project,conversation}=service.createProject('fixture','article','create'),tools=service.tools(conversation),signal=new AbortController().signal;
  seedEditorial(service,project.id);
  repo.put('video_script',project.id,{...narrative(board.scenes.map(s=>({id:s.id,narration:'测试口播',duration:12}))),contentRevision:project.revision,stale:false},0);
  await expect(tools.video_render_submit.execute({spec:{orientation:'portrait'},expectedRevision:1,sectionRevision:0,idempotencyKey:'missing-board'},signal)).rejects.toThrow('尚未保存画面分镜');
  const args={value:{orientation:'portrait',renderer:'storyboard',storyboard:board},expectedRevision:0,expectedContentRevision:1,idempotencyKey:'board'};
  await tools.scene_save.execute(args,signal);
  expect(repo.get('scene_variant',`${project.id}:portrait`)?.data.renderer).toBe('storyboard');
  const prepared=await service.prepareVideo(project.id,'portrait');expect(prepared.renderer).toBe('storyboard');
  expect(prepared.dependencies.map(d=>d.name).sort()).toEqual(['caption-font','ffmpeg','ffprobe']);
  expect(prepared.gaps.some(g=>g.includes('场景代码'))).toBe(false);
  await expect(tools.scene_save.execute({...args,idempotencyKey:'wrong',expectedRevision:1,value:{...args.value,storyboard:{scenes:board.scenes.toReversed()}}},signal)).rejects.toThrow('顺序');
  expect(repo.get('scene',project.id)?.revision).toBe(1);
 }finally{await service.close();repo.close();await rm(home,{recursive:true,force:true});}
});
test('storyboard rendering resumes verified scenes but never trusts a corrupted checkpoint',async()=>{
 const work=await mkdtemp(path.join(tmpdir(),'studio-board-cache-'));const calls:string[][]=[];
 try{
  const input={board,scenes:board.scenes.map(s=>({id:s.id,duration:12})),geometry:{width:180,height:320},work,signal:new AbortController().signal,checkpoint:()=>{},command:async(_b:string,args:string[])=>{calls.push(args);await writeFile(args.at(-1)!,Buffer.from('video'));}};
  await renderStoryboard(input);expect(calls).toHaveLength(3);
  expect(JSON.parse((await readFile(path.join(work,'boundaries.jsonl'),'utf8')).split('\n').at(-1)!)).toEqual({id:'__end__',time:24});
  calls.length=0;await renderStoryboard(input);expect(calls).toHaveLength(1);
  await writeFile(path.join(work,'board-0.mp4'),'broken');calls.length=0;await renderStoryboard(input);expect(calls).toHaveLength(2);
 }finally{await rm(work,{recursive:true,force:true});}
});

test('alternating directions exposes render revisions and does not invalidate an unchanged direction',async()=>{
 const home=await mkdtemp(path.join(tmpdir(),'studio-direction-revisions-')),repo=new StudioRepository(path.join(home,'db.sqlite')),service=new StudioService(home,repo);
 try{
  const {project,conversation}=service.createProject('fixture','article','create'),tools=service.tools(conversation),signal=new AbortController().signal;
  seedEditorial(service,project.id);
  repo.put('video_script',project.id,{...narrative(board.scenes.map(s=>({id:s.id,narration:'测试口播',duration:12}))),contentRevision:project.revision,stale:false},0);
  const save=(orientation:string,revision:number,key:string)=>tools.scene_save.execute({value:{orientation,renderer:'storyboard',storyboard:board},expectedRevision:revision,expectedContentRevision:1,idempotencyKey:key},signal) as Promise<any>;
  expect(await save('portrait',0,'p')).toMatchObject({revision:1,sectionRevision:1,contentRevision:1,orientation:'portrait'});
  expect(await save('landscape',1,'l')).toMatchObject({revision:2,sectionRevision:1,orientation:'landscape'});
  const movie=await service.artifacts.save({ownerType:'project',ownerId:project.id,sourceRevision:1,bytes:Buffer.from('movie'),role:'video',format:'video_portrait',mime:'video/mp4',extension:'mp4',title:'fixture'});
  expect(await save('portrait',2,'p-again')).toMatchObject({revision:3,sectionRevision:1});
  expect(repo.get('asset',movie.id)?.data.stale).not.toBe(true);
  expect(await save('portrait',3,'noop')).toMatchObject({revision:3,sectionRevision:1});
  const prep=await service.prepareVideo(project.id,'portrait');expect(prep.sectionRevision).toBe(1);
  await expect(tools.video_render_submit.execute({spec:{orientation:'portrait'},expectedRevision:1,sectionRevision:3,idempotencyKey:'wrong-global'},signal)).rejects.toThrow('方向场景');
 }finally{await service.close();repo.close();await rm(home,{recursive:true,force:true});}
});
test('covers unblock video before a queued illustration batch without starving speech',async()=>{
 const home=await mkdtemp(path.join(tmpdir(),'studio-cover-priority-')),repo=new StudioRepository(path.join(home,'db.sqlite'));
 const jobs=new StudioJobs(repo,3,undefined,{image_generate:2,voice_generate:1});const started:string[]=[];let release!:()=>void;
 const barrier=new Promise<void>(r=>{release=r;});
 try {
  jobs.register('image_generate',async input=>{started.push((input as any).format);await barrier;return{};});
  jobs.register('voice_generate',async()=>{started.push('voice');await barrier;return{};});
  for(let i=0;i<4;i++)jobs.submit({kind:'image_generate',ownerType:'project',ownerId:'p',input:{format:'cards'},config:{}},`card-${i}`);
  jobs.submit({kind:'image_generate',ownerType:'project',ownerId:'p',input:{format:'cover_portrait'},config:{}},'cover');
  jobs.submit({kind:'voice_generate',ownerType:'project',ownerId:'p',input:{},config:{}},'voice');
  for(let i=0;i<50&&started.length<3;i++)await new Promise(r=>setTimeout(r,10));
  expect(started).toContain('cover_portrait');expect(started).toContain('voice');expect(started.filter(s=>s==='cards')).toHaveLength(1);
 }finally{release();await jobs.close();repo.close();await rm(home,{recursive:true,force:true});}
});
test('a completed cover notifies the agent while unrelated image jobs are still running',async()=>{
 const home=await mkdtemp(path.join(tmpdir(),'studio-cover-notice-')),repo=new StudioRepository(path.join(home,'db.sqlite')),service=new StudioService(home,repo);
 const notices:string[]=[];service.submit=async(_c,text)=>{notices.push(text);return{} as never;};
 let release!:()=>void;const barrier=new Promise<void>(r=>{release=r;});
 try{
  const {project,conversation}=service.createProject('fixture','article','p');
  const asset=await service.artifacts.save({ownerType:'project',ownerId:project.id,bytes:Buffer.from('fixture'),role:'cover',format:'cover_portrait',width:1024,height:1536,mime:'image/png',extension:'png',title:'cover',sourceRevision:1});
  service.jobs.register('image_generate',async raw=>{if((raw as any).format==='cards')await barrier;return{assetId:asset.id};});
  const card=service.jobs.submit({kind:'image_generate',ownerType:'project',ownerId:project.id,conversationId:conversation.id,input:{projectId:project.id,contentRevision:1,format:'cards'},config:{}},'card');
  const cover=service.jobs.submit({kind:'image_generate',ownerType:'project',ownerId:project.id,conversationId:conversation.id,input:{projectId:project.id,contentRevision:1,format:'cover_portrait'},config:{}},'cover');
  await service.jobs.wait(cover.id,5000);await service.jobs.deliver();
  expect(service.jobs.read(card.id).data.state).toBe('running');
  expect(notices).toHaveLength(1);expect(notices[0]).toContain(cover.id);expect(notices[0]).not.toContain(card.id);
  release();await service.jobs.wait(card.id,5000);await service.jobs.deliver();expect(notices).toHaveLength(2);
 }finally{release();await service.close();repo.close();await rm(home,{recursive:true,force:true});}
});

test('a regenerated video binds despite stale prior media while retaining the other direction',async()=>{
 const home=await mkdtemp(path.join(tmpdir(),'studio-video-rebind-')),repo=new StudioRepository(path.join(home,'db.sqlite')),service=new StudioService(home,repo);
 try {
  const {project,conversation}=service.createProject('fixture','article','p');
  repo.put('conversation_archive',conversation.id,{archivedAt:new Date().toISOString()},0);
  const asset=async(role:string,format:string,width:number,height:number)=>service.artifacts.save({ownerType:'project',ownerId:project.id,bytes:Buffer.from(format+role),role,format,width,height,mime:role==='video'?'video/mp4':'image/png',extension:role==='video'?'mp4':'png',title:role,sourceRevision:project.revision});
  const tall=await asset('cover','cover_portrait',1024,1536),wide=await asset('cover','cover_landscape',1536,1024),oldMovie=await asset('video','old',1080,1920),other=await asset('video','video_landscape',1920,1080),card=await asset('illustration','cards',1024,1536);
  service.saveComposition(project.id,{cards:[card.id],coverPortrait:tall.id,coverLandscape:wide.id,videos:{portrait:{assetId:oldMovie.id,coverAssetId:tall.id},landscape:{assetId:other.id,coverAssetId:wide.id}}},0,project.revision,'layout');
  for(const entry of [oldMovie,card])repo.put('asset',entry.id,{...entry.data,stale:true},entry.revision);
  const movie=await asset('video','video_portrait',1080,1920),variant=repo.put('scene_variant',`${project.id}:portrait`,{projectId:project.id,stale:false},0);
  service.jobs.register('video_render',async()=>({movieAssetId:movie.id,stale:false}));
  const job=service.jobs.submit({kind:'video_render',ownerType:'project',ownerId:project.id,conversationId:conversation.id,input:{projectId:project.id,contentRevision:project.revision,sceneId:variant.id,sectionRevision:variant.revision,spec:{orientation:'portrait',coverAssetId:tall.id}},config:{}},'render');
  await service.jobs.wait(job.id,5000);await service.jobs.deliver();
  const layout=service.composition(project.id).layout;
  expect(layout?.data.stale).toBe(false);expect(layout?.data.value.cards).toEqual([]);
  expect(layout?.data.value.videos?.portrait?.assetId).toBe(movie.id);
  expect(layout?.data.value.videos?.landscape?.assetId).toBe(other.id);
  expect(repo.get('asset',oldMovie.id)?.data.stale).toBe(true);expect(repo.list('intent').total).toBe(0);
 }finally{await service.close();repo.close();await rm(home,{recursive:true,force:true});}
});


test('regenerated cover replaces the original binding but preserves a later user selection',async()=>{
 const home=await mkdtemp(path.join(tmpdir(),'studio-cover-rebind-')),repo=new StudioRepository(path.join(home,'db.sqlite')),service=new StudioService(home,repo);
 try{
  const {project,conversation}=service.createProject('fixture','article','p');
  const make=(name:string)=>service.artifacts.save({ownerType:'project',ownerId:project.id,bytes:Buffer.from(name),role:'cover',format:'cover_landscape',width:1536,height:654,mime:'image/png',extension:'png',title:name,sourceRevision:project.revision});
  const old=await make('old'),fresh=await make('fresh'),manual=await make('manual'),late=await make('late');
  service.saveComposition(project.id,{coverLandscape:old.id},0,project.revision,'old');
  service.jobs.register('image_generate',async input=>({assetId:(input as any).output}));
  const submit=(output:string,previousCoverId:string,key:string)=>service.jobs.submit({kind:'image_generate',ownerType:'project',ownerId:project.id,conversationId:conversation.id,input:{projectId:project.id,contentRevision:project.revision,format:'cover_landscape',output,previousCoverId},config:{}},key);
  const first=submit(fresh.id,old.id,'first');await service.jobs.wait(first.id,5000);await service.jobs.deliver();
  expect(repo.get<any>('composition',project.id)?.data.value.coverLandscape).toBe(fresh.id);
  const layout=repo.get<any>('composition',project.id)!;service.saveComposition(project.id,{coverLandscape:manual.id},layout.revision,project.revision,'manual');
  const second=submit(late.id,old.id,'late');await service.jobs.wait(second.id,5000);await service.jobs.deliver();
  expect(repo.get<any>('composition',project.id)?.data.value.coverLandscape).toBe(manual.id);
 }finally{await service.close();repo.close();await rm(home,{recursive:true,force:true});}
});
