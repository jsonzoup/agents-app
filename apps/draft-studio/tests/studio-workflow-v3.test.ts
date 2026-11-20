import {test,expect} from 'bun:test';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {StudioRepository} from '../lib/studio/repository';
import {StudioService} from '../lib/studio/service';
import {archiveDocument,digest} from '../lib/studio/domain';
import {seedEditorial,handoff,fixtureCard} from './fixtures/editorial';
import {reviewPlan,REVIEW_POLICY} from '../lib/studio/review-plan';
import {handleStudioMcp} from '../lib/studio/mcp';
const signal=new AbortController().signal;
async function fixture(){const home=await mkdtemp(path.join(tmpdir(),'workflow-v3-'));const repo=new StudioRepository(path.join(home,'db.sqlite'));const service=new StudioService(home,repo);return{home,repo,service,async close(){await service.close();repo.close();await rm(home,{recursive:true,force:true});}};}
test('stage snapshots commit atomically, survive materialization/recovery, enforce owner and byte integrity',async()=>{const f=await fixture();try{
 const {service,repo,home}=f;const p=service.createProject('阶段产物','article','p');
 const before=repo.list('stage_artifact').total;
 expect(()=>repo.transaction(()=>{repo.put('project',p.project.id,{...p.project.data,body:'回滚内容'},1);throw new Error('rollback');})).toThrow();
 expect(repo.list('stage_artifact').total).toBe(before);
 const saved=service.saveArticle(p.project.id,'阶段产物','原稿内容需要保留。',1);await service.stages.flush();
 const page=service.stages.list('project',p.project.id);expect(page.total).toBe(2);const row=page.items.find(x=>x.data.sourceRevision===saved.revision)!;
 expect(row.data.state).toBe('ready');expect((await service.stages.read(row.id,'project',p.project.id)).lines.join('\n')).toContain('原稿内容');
 expect(()=>service.stages.diff(row.id,row.id,'project','another')).toThrow('当前任务');
 const asset=repo.get<any>('asset',row.data.readableAssetId!)!;await writeFile(path.join(home,asset.data.relativePath),'corrupt');
 await expect(service.stages.read(row.id,'project',p.project.id)).rejects.toThrow('校验');
}finally{await f.close();}});
test('model tools expose explicit schemas, split create/update, reuse selected evidence and refuse foreign handles',async()=>{const f=await fixture();try{
 const {service,repo}=f,p=service.createProject('具体研究问题','article','p'),t=service.tools(p.conversation);
 expect(t.research_save).toBeUndefined();expect(t.image_generate_submit).toBeUndefined();expect(t.voice_generate_submit).toBeUndefined();
 const schema=await t.tool_contract_read.execute({name:'creative_brief_save'},signal) as any;
 expect(schema.schema.properties.value.properties.reader).toBeDefined();
 const doc=archiveDocument(repo,{url:'https://unit.example/original',title:'原始资料',publisher:'Unit',text:'公开资料说明局部效率不能代表整体结果。'}),ref={documentId:doc.data.documentId,documentVersion:1,paragraphId:doc.data.paragraphs[0].id,quote:doc.data.text};
 const selected=await t.evidence_select.execute(ref,signal) as any;
 const brief={question:'局部效率为什么不能代表整体',thesis:'局部效率不能证明整体交付同步改善。',mechanism:'等待与验收环节仍会影响最终交付。',readerValue:'帮助小型团队选择应该优化的实际环节。',readerSituation:'小团队需要决定预算',method:'mechanism',connectionReason:'比较不同环节对完整交付的影响。',alternatives:['任务难度不同'],bounds:['仅限当前资料'],gaps:[],supports:[{evidenceId:selected.evidenceId}],refutes:[],searchHistory:[],titles:[1,2,3].map(n=>({text:`局部效率与整体结果${n}`,reason:'保留当前样本边界'})),lenses:['developer'],kind:'official_announcement',sourceAttribution:'原始资料自述',status:'accepted',decisionReason:'具有具体决策价值',editorial:{...handoff([ref]),findings:[{...handoff([ref]).findings[0],evidence:[{evidenceId:selected.evidenceId}]}]}};
 const {editorial,...rest}=brief;
 const draft=await t.research_create.execute({brief:{...rest,editorial:{version:'editorial-v2'}},idempotencyKey:'draft'},signal) as any;
 expect(draft.saved).toBe(false);expect(draft.issues.some((i:any)=>i.path==='brief.editorial.findings')).toBe(true);expect(repo.list('brief').total).toBe(0);
 const replay=await t.research_create.execute({brief:{...rest,editorial:{version:'editorial-v2'}},idempotencyKey:'draft'},signal) as any;expect(replay.draftId).toBe(draft.draftId);
 const resumed=await t.research_create.execute({draftId:draft.draftId,expectedDraftRevision:draft.revision,brief:{editorial},idempotencyKey:'finish-draft'},signal) as any;expect(repo.get<any>('brief',resumed.id)?.data.thesis).toBe(brief.thesis);
 expect(t.research_create.schema.safeParse({brief,idempotencyKey:'create'}).success).toBe(true);
 const created=await t.research_create.execute({brief,idempotencyKey:'create'},signal) as any;expect(repo.get<any>('brief',created.id)!.data.supports).toEqual([ref]);
 const other=service.createProject('另一个作品','article','other');await expect(service.tools(other.conversation).research_create.execute({brief,idempotencyKey:'foreign'},signal)).rejects.toThrow('当前任务');
 await expect(t.research_patch.execute({id:created.id,brief:{thesis:'改变后的完整论点仍需真实依据。'},expectedRevision:99,idempotencyKey:'stale'},signal)).rejects.toThrow('currentRevision');
}finally{await f.close();}});
test('media plan does no generation, derives inputs, and stale plans cannot submit',async()=>{const f=await fixture();try{
 const {service,repo}=f,p=service.createProject('媒体版本问题','article','p');service.saveArticle(p.project.id,p.project.data.title,'局部提速不能代表整体结果。',1);seedEditorial(service,p.project.id);
 const t=service.tools(p.conversation),project=repo.get<any>('project',p.project.id)!;
 repo.put('visual_spec',p.project.id,{purpose:'说明流程约束',style:'清晰的信息图',bounds:[],contentRevision:project.revision,stale:false},0);
 const plan=await t.media_prepare.execute({images:[{id:'cover',preset:'cover_landscape',prompt:'用清晰的对比说明局部与整体流程差异'}],sceneIds:[]},signal) as any;
 expect(repo.list('job').total).toBe(0);service.saveArticle(project.id,'更新标题',project.data.body,project.revision);
 await expect(t.image_submit.execute({planId:plan.planId,itemId:'cover'},signal)).rejects.toThrow('过期');expect(repo.list('job').total).toBe(0);
}finally{await f.close();}});
test('same content revision does not make a changed visual specification safe for an old plan',async()=>{const f=await fixture();try{
 const {service,repo}=f,p=service.createProject('媒体句柄恢复','article','p');service.saveArticle(p.project.id,p.project.data.title,'局部提速不能代表整体结果。',1);seedEditorial(service,p.project.id);
 const t=service.tools(p.conversation),project=repo.get<any>('project',p.project.id)!;
 repo.put('visual_spec',p.project.id,{purpose:'说明流程约束',style:'清晰的信息图',bounds:[],contentRevision:project.revision,stale:false},0);
 const plan=await t.media_prepare.execute({images:[{id:'cover',preset:'cover_landscape',prompt:'用清晰的对比说明局部与整体流程差异'}],sceneIds:[]},signal) as any;
 const visual=repo.get<any>('visual_spec',p.project.id)!;repo.put('visual_spec',p.project.id,{...visual.data,style:'完全不同的视觉风格'},visual.revision);
 await expect(t.image_submit.execute({planId:plan.planId,itemId:'cover'},signal)).rejects.toThrow('过期');
 expect(repo.list('job').total).toBe(0);
 }finally{await f.close();}});
test('delta review inheritance is conservative and invalidated by body, evidence or policy changes',()=>{
 const current:any={title:'原题',body:'完整论点',shortTitle:'短题',contentHash:'a',evidenceHash:'e'};const report={id:'r',reviewPolicy:REVIEW_POLICY,contextHash:'same',coverage:{text:true},status:'failed'};
 expect(reviewPlan({...current,shortTitle:'新短题'},current,report,'same').mode).toBe('delta');
 expect(reviewPlan({...current,title:'新标题'},current,report,'same').mode).toBe('delta');
 expect(reviewPlan(current,current,report,'same').mode).toBe('delta');
 expect(reviewPlan({...current,body:'新的论点'},current,report,'same').mode).toBe('full');
 expect(reviewPlan({...current,evidenceHash:'new'},current,report,'same').mode).toBe('full');
 expect(reviewPlan({...current,shortTitle:'新短题'},current,report,'changed').mode).toBe('full');
});
test('schema errors remain actionable after MCP and preserve invalid candidate separately',async()=>{const f=await fixture();try{
 const {service,repo}=f,p=service.createProject('参数校验','article','p');const token=service.token(p.conversation);
 const response=await handleStudioMcp(new Request('http://127.0.0.1/mcp',{method:'POST',headers:{authorization:`Bearer ${token}`,'content-type':'application/json',accept:'application/json, text/event-stream'},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'creative_brief_save',arguments:{value:{wrong:true},expectedRevision:0,expectedContentRevision:1,idempotencyKey:'bad'}}})}),service);
 const body=await response.json();expect(body.result.isError).toBe(true);expect(body.result.content[0].text).toContain('value.reader');expect(body.result.content[0].text).toContain('correct_input');expect(repo.get('creative_brief',p.project.id)).toBeUndefined();expect(repo.list('tool_candidate').total).toBe(1);
}finally{await f.close();}});

test('atomic article/card commit rolls back invalid edits and all staged versions, preserving valid revision conflicts',async()=>{const f=await fixture();try{
 const {service,repo}=f,p=service.createProject('原题','article','p');service.saveArticle(p.project.id,'原题','局部效率不能代表完整交付。',1);const seed=seedEditorial(service,p.project.id),tools=service.tools(p.conversation);
 const previous=repo.get<any>('project',p.project.id)!,before=repo.list('stage_artifact').total;
 const args={article:{title:'新题',body:previous.data.body,expectedRevision:previous.revision},card:{...seed.card,selectedTitle:'不匹配'},expectedCardRevision:1,idempotencyKey:'bad-atomic'};
 await expect(tools.article_commit.execute(args,signal)).rejects.toThrow();expect(repo.get('project',p.project.id)).toEqual(previous);expect(repo.list('stage_artifact').total).toBe(before);
 const card=fixtureCard({...previous.data,title:'新题'},seed.refs);const valid={...args,card,idempotencyKey:'good-atomic'};
 const saved=await tools.article_commit.execute(valid,signal) as any;expect(saved.project.revision).toBe(previous.revision+1);expect(service.requireEditorial(p.project.id).selectedTitle).toBe('新题');expect(await tools.article_commit.execute(valid,signal)).toEqual(saved);
}finally{await f.close();}});

test('new model entrypoints respect disabled capabilities and contract inspection cannot reveal disabled tool',async()=>{const f=await fixture();try{
 const {service}=f;const catalog=await service.personaCatalog();const value=structuredClone(catalog.profile.data);value.areas.media.tools=value.areas.media.tools.filter(name=>!['image_submit','voice_submit'].includes(name));value.areas.writing.tools=value.areas.writing.tools.filter(name=>name!=='article_save');
 await service.savePersona(value,catalog.profile.revision);const p=service.createProject('关闭能力','article','p'),tools=service.tools(p.conversation);expect(tools.image_submit).toBeUndefined();expect(tools.voice_submit).toBeUndefined();expect(tools.article_commit).toBeUndefined();await expect(tools.tool_contract_read.execute({name:'image_submit'},signal)).rejects.toThrow('没有该工具');
}finally{await f.close();}});

test('reviewer reads only frozen paragraphs including metadata absent from quote; checkpoints preserve exact newline quotes',async()=>{const f=await fixture();try{
 const {repo}=f;const {installReviewerTools}=await import('../lib/studio/reviewer-tools');const c=repo.conversation('research','review:fixture'),defs:any={};installReviewerTools({tools:{register:(spec:any)=>{defs[spec.name]=spec;}}} as any,repo,c);
 const doc=archiveDocument(repo,{url:'https://example.unit/full',title:'报道',publisher:'报道方',text:'11月李某在报道中表示，数据量为十亿。'});const ref={documentId:doc.data.documentId,documentVersion:1,paragraphId:doc.data.paragraphs[0].id,quote:'数据量为十亿。'};
 repo.put('brief','frozen',{ownerId:'r',thesis:'第一行\n第二行'},0);repo.put('review_input',c.id,{ownerId:'r',briefId:'frozen',revision:1,evidenceRefs:[ref],inputHash:'hash'},0);
 const read=await defs.evidence_read.execute({documentId:ref.documentId,version:1,paragraphId:ref.paragraphId,offset:0,limit:6000});expect(read.text).toContain('11月李某');await expect(defs.evidence_read.execute({documentId:ref.documentId,paragraphId:ref.paragraphId,version:1,offset:-1})).rejects.toThrow();await expect(defs.evidence_read.execute({documentId:ref.documentId,paragraphId:ref.paragraphId,version:2,offset:0,limit:6000})).rejects.toThrow('冻结包');
 await defs.review_checkpoint_save.execute({checked:['事实'],findings:[{quote:'第一行\n第二行',reason:'需要检查范围'}],remaining:['标题']});expect(repo.get('review_checkpoint',c.id)?.data.status).toBe('incomplete');
}finally{await f.close();}});

test('diagnostics merge overlapping parent and review time and export no raw content or credentials',async()=>{const f=await fixture();try{
 const {service,repo}=f;const {executionDiagnostics}=await import('../lib/studio/execution-diagnostics');const p=service.createProject('诊断','article','p'),child=repo.conversation('research','review:diagnostic');repo.put('execution_parent',child.id,{conversationId:p.conversation.id},0);
 for(const c of [p.conversation,child])repo.append(c.id,'execution.model',{elapsedMs:1000,review:c===child,usage:undefined,prompt:'secret',apiKey:'secret'});
 repo.append(p.conversation.id,'execution.tool',{name:'research_create',stage:'research',elapsedMs:200,errorCode:'INVALID_TOOL_ARGUMENTS',args:'secret'});
 const d=executionDiagnostics(repo,'project',p.project.id);expect(d.models).toHaveLength(2);expect(d.timing.modelUnionMs).toBeLessThan(2000);expect(d.models.every(m=>m.usageReported===false)).toBe(true);expect(JSON.stringify(d)).not.toContain('secret');
}finally{await f.close();}});

test('dedicated reviewer settings freeze separately and public descriptions omit both credentials',async()=>{const f=await fixture();try{
 const {service}=f;await service.settings.save({chat:{model:'writer',url:'https://writer.example/v1',apiKey:'writer-secret'},reviewer:{model:'review',url:'https://review.example/v1',apiKey:'review-secret'}});const snap=await service.settings.bindSession('draft-test');expect(snap.reviewer?.model).toBe('review');expect(JSON.stringify(await service.settings.public())).not.toContain('secret');expect(JSON.stringify(service.settings.describe(snap))).not.toContain('secret');await service.settings.freezeSession('draft-review-test',snap);expect((await service.settings.bindSession('draft-review-test')).reviewer).toEqual(snap.reviewer);
}finally{await f.close();}});

test('MCP root errors fence only the failed path and explicit contract recovery resets attempts',async()=>{const f=await fixture();try{
 const {StudioExecutionBudget,toolDependencyFingerprint}=await import('../lib/studio/execution-budget'),{service,repo}=f,p=service.createProject('阶段恢复','article','p'),budget=new StudioExecutionBudget(repo);budget.start(p.conversation);
 const t=service.tools(p.conversation),error={code:'VERSION_CONFLICT'};budget.failure(p.conversation,'mcp__draft_studio__article_save',error,true,'batch1');budget.failure(p.conversation,'mcp__draft_studio__article_save',error,true,'batch2');
 expect(budget.status(p.conversation)?.reason).toBeUndefined();await expect(t.article_save.execute({title:'原题',body:'保留的正文',expectedRevision:1,idempotencyKey:'a'},signal)).rejects.toThrow('连续两轮');
 await t.tool_contract_read.execute({name:'article_save'},signal);expect(repo.get('execution_failures',`${p.conversation.id}:article_save`)?.data.count).toBe(0);
 budget.failure(p.conversation,'mcp__draft_studio__article_save',error,true,'batch3');expect(repo.get('execution_failures',`${p.conversation.id}:article_save`)?.data.count).toBe(1);
 const hash=toolDependencyFingerprint(repo,p.conversation);repo.put('video_script',p.project.id,{scenes:[],contentRevision:1,stale:false},0);expect(toolDependencyFingerprint(repo,p.conversation)).not.toBe(hash);
 budget.failure(p.conversation,'mcp__draft_studio__article_save',error,true,'batch4');expect(repo.get('execution_failures',`${p.conversation.id}:article_save`)?.data.count).toBe(1);
}finally{await f.close();}});

test('failed stage file writes retain committed source and recover idempotently from the outbox',async()=>{const f=await fixture();try{
 const {service,repo}=f;const save=service.artifacts.save.bind(service.artifacts);let fail=true;service.artifacts.save=(async(...args:Parameters<typeof save>)=>{if(fail)throw new Error('disk unavailable');return save(...args);}) as typeof save;
 const p=service.createProject('落盘恢复','article','p');await service.stages.flush();expect(service.stages.list('project',p.project.id).items[0].data.state).toBe('failed');expect(repo.get('project',p.project.id)).toBeDefined();
 fail=false;service.stages.recover();await service.stages.flush();const stages=service.stages.list('project',p.project.id);expect(stages.total).toBe(1);expect(stages.items[0].data.state).toBe('ready');const assets=repo.list('asset').total;service.stages.recover();await service.stages.flush();expect(repo.list('asset').total).toBe(assets);
}finally{await f.close();}});

test('long artifact lines have lossless character cursors and absent searches do not return unrelated text',async()=>{const f=await fixture();try{
 const p=f.service.createProject('长结果','article','p'),original='begin-'+('x'.repeat(45000))+'-tail-marker';const id=f.service.stages.captureResult('project',p.project.id,'document_read',{text:original});await f.service.stages.flush();
 const row=f.repo.get<any>('stage_artifact',id)!,asset=await f.service.artifacts.read(row.data.readableAssetId);let offset=0,column=0,joined:string[]=[];
 for(let attempts=0;attempts<30;attempts++){const page=await f.service.stages.read(id,'project',p.project.id,offset,200,undefined,column);joined.push(...page.lines);if(page.nextOffset===null)break;offset=page.nextOffset;column=page.nextCharacterOffset;}
 // Newline only separates physical lines; long-line fragments preserve every character.
 expect(joined.join('')).toBe(asset.bytes.toString('utf8').split('\n').join(''));expect(joined.join('')).toContain('-tail-marker');
 const missing=await f.service.stages.read(id,'project',p.project.id,0,100,'does-not-exist');expect(missing.matched).toBe(false);expect(missing.lines).toEqual([]);
}finally{await f.close();}});

test('reviewer configuration can be explicitly disabled without changing frozen tasks or losing writer settings',async()=>{const f=await fixture();try{
 await f.service.settings.save({chat:{model:'writer',url:'https://writer.example/v1',apiKey:'writer-key'},reviewer:{model:'review',url:'https://review.example/v1',apiKey:'review-key'}});
 const old=await f.service.settings.bindSession('draft-old');await f.service.settings.save({reviewer:null});expect((await f.service.settings.snapshot()).reviewer).toBeUndefined();expect((await f.service.settings.bindSession('draft-old')).reviewer).toEqual(old.reviewer);expect((await f.service.settings.bindSession('draft-new')).chat.model).toBe('writer');
 expect(await f.service.settings.refreshTextForTask('draft-old')).toBe(true);expect((await f.service.settings.bindSession('draft-old')).reviewer).toBeUndefined();
}finally{await f.close();}});

test('prevalidation MCP failures are present in downloadable tool diagnostics',async()=>{const f=await fixture();try{
 const p=f.service.createProject('参数诊断','article','p');await handleStudioMcp(new Request('http://127.0.0.1/mcp',{method:'POST',headers:{authorization:`Bearer ${f.service.token(p.conversation)}`,'content-type':'application/json',accept:'application/json, text/event-stream'},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'article_save',arguments:{wrong:true}}})}),f.service);
 const {executionDiagnostics}=await import('../lib/studio/execution-diagnostics');expect(executionDiagnostics(f.repo,'project',p.project.id).errors['article_save:INVALID_TOOL_ARGUMENTS']).toBe(1);
}finally{await f.close();}});
