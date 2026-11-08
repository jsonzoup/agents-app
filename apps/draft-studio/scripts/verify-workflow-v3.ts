import {mkdtemp,rm} from 'node:fs/promises';import {tmpdir} from 'node:os';import path from 'node:path';
import {StudioRepository} from '../lib/studio/repository';import {StudioService} from '../lib/studio/service';
const home=await mkdtemp(path.join(tmpdir(),'draft-v3-http-'));const repo=new StudioRepository(path.join(home,'db.sqlite'));const service=new StudioService(home,repo);
const g=globalThis as any;const priorService=g.__studioService,priorRepo=g.__draftStudioRepository;g.__studioService=service;g.__draftStudioRepository=repo;
try{const {studio}=await import('../server/studio');const p=service.createProject('隔离路由校验','article','p');await service.stages.flush();
const list=await studio.request(`http://127.0.0.1/stage-artifacts/project/${p.project.id}`);if(list.status!==200)throw Error('stage list '+list.status);const data=await list.json();
const diag=await studio.request(`http://127.0.0.1/stage-artifacts/project/${p.project.id}/diagnostics`);const d=await diag.json();if(diag.status!==200||d.schemaVersion!=='workflow-v3')throw Error('diagnostics route');
const file=await studio.request(`http://127.0.0.1/stage-artifacts/project/${p.project.id}/${data.items[0].id}`);if(file.status!==200)throw Error('read route');
const bad=await studio.request(`http://127.0.0.1/stage-artifacts/project/foreign/${data.items[0].id}`);if(bad.status!==403)throw Error('owner boundary');console.log(JSON.stringify({stageList:list.status,diagnostics:diag.status,artifactRead:file.status,foreignOwner:bad.status}));
}finally{g.__studioService=priorService;g.__draftStudioRepository=priorRepo;await service.close();repo.close();await rm(home,{recursive:true,force:true});}
