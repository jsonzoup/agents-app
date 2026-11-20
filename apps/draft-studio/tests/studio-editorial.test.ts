import {test,expect} from 'bun:test';
import {mkdtemp,rm,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {StudioService} from '../lib/studio/service';
import {StudioRepository} from '../lib/studio/repository';
import {briefSchema,archiveDocument,topicGate,digest} from '../lib/studio/domain';
import {creativeCardSchema,videoNarrativeSchema,feedbackSchema,editorialReviewSchema,EDITORIAL_VERSION} from '../lib/studio/editorial-contract';
import {fixtureCard,handoff,narrative,seedEditorial,observations} from './fixtures/editorial';
import {toolFailure} from '../lib/studio/tool-errors';
const signal=new AbortController().signal;
test('card errors identify every exact quote mismatch and permit corrected input without weakening the gate',async()=>{const f=await fixture();try{
 const {service,repo}=f,{project,conversation}=service.createProject('逐字引文检查','article','exact-quotes');
 service.saveArticle(project.id,project.data.title,'这次，承认是真的，调查是真的，其余的还在传闻区。',1,'agent',undefined,undefined,'这次，承认是真的，调查是真的，其余还在传闻区。');
 const seeded=seedEditorial(service,project.id),tools=service.tools(conversation);
 const card={...seeded.card,surfacePromises:[...seeded.card.surfacePromises.filter(p=>p.surface!=='shortBody'),{surface:'shortBody' as const,quote:seeded.project.data.shortBody!,promise:'说明核实范围与传闻之间的区别',fulfillmentQuote:seeded.project.data.shortBody!}]};
 let failure:ReturnType<typeof toolFailure>|undefined;
 try{service.validateCreativeCard(project.id,card);}catch(error){failure=toolFailure(error);}
 expect(failure?.retryMode).toBe('correct_input');expect(failure?.retryable).toBe(false);
 expect(failure?.issues).toContainEqual(expect.objectContaining({path:`surfacePromises.${card.surfacePromises.length-1}.fulfillmentQuote`,code:'PROMISE_NOT_FULFILLED',actual:seeded.project.data.shortBody}));
 const corrected={...card,surfacePromises:card.surfacePromises.map(p=>({...p,fulfillmentQuote:seeded.project.data.body}))};
 expect(service.validateCreativeCard(project.id,corrected)).toEqual(corrected);
 const revision=repo.get('creative_brief',project.id)!.revision;
 await tools.creative_brief_save.execute({value:corrected,expectedRevision:revision,expectedContentRevision:seeded.project.revision,idempotencyKey:'corrected'},signal);
 expect(service.requireEditorial(project.id)).toEqual(corrected);
 const savedCard=repo.get('creative_brief',project.id)!;
 repo.put('creative_brief',project.id,{...savedCard.data,invalidatedBy:seeded.project.revision-1},savedCard.revision);
 expect(service.requireEditorial(project.id)).toEqual(corrected);
 const multiple={...corrected,selectedTitle:corrected.titlePromises[1].text,emotionalMovement:[{quote:'不在正文中的句子',feeling:'有所反思',reason:'读者需要知道判断的范围'}]};
 try{service.validateCreativeCard(project.id,multiple);throw new Error('must reject');}catch(error){expect(toolFailure(error).issues.map(i=>i.path)).toEqual(['selectedTitle','emotionalMovement.0.quote']);}
}finally{await f.close();}});
async function fixture(){const home=await mkdtemp(path.join(tmpdir(),'studio-editorial-v2-'));const repo=new StudioRepository(path.join(home,'db.sqlite'));const service=new StudioService(home,repo);return{home,repo,service,async close(){await service.close();repo.close();await rm(home,{recursive:true,force:true});}};}
test('new contract rejects old cards, scripts, missing observations and fabricated firsthand identity; calm prose is valid',()=>{
 expect(creativeCardSchema.safeParse({thesis:'old'}).success).toBe(false);
 expect(videoNarrativeSchema.safeParse({scenes:[{id:'a',narration:'old'}]}).success).toBe(false);
 expect(editorialReviewSchema.safeParse(observations('当前文章真实原句。').slice(1)).success).toBe(false);
 const card=fixtureCard({title:'标题',body:'当前正文中的判断。',channel:'article',status:'draft',contentHash:'hash'},[{documentId:'d',documentVersion:1,paragraphId:'p',quote:'原文证据'}]);
 expect(creativeCardSchema.parse(card).emotionalMovement).toEqual([]);
 expect(creativeCardSchema.safeParse({...card,identity:'participant'}).success).toBe(false);
 expect(creativeCardSchema.safeParse({...card,titlePromises:card.titlePromises.map(i=>({...i,angle:'change'}))}).success).toBe(false);
 const script=narrative([{id:'a',narration:'第一幕的解释'},{id:'a',narration:'第二幕的解释'}]);expect(videoNarrativeSchema.safeParse(script).success).toBe(false);
});
test('research refuses old brief and unsupported handoff references without converting stored history',async()=>{const f=await fixture();try{
 const {service,repo}=f,{conversation}=service.createResearch('解释具体变化的原因','r'),tools=service.tools(conversation);
 const incomplete=await tools.research_create.execute({brief:{question:'旧研究问题为何无效'},idempotencyKey:'old'},signal) as any;expect(incomplete.saved).toBe(false);expect(incomplete.issues.length).toBeGreaterThan(0);
 expect(repo.list('brief').total).toBe(0);
 const docs=['a','b'].map((id,i)=>archiveDocument(repo,{url:`https://${id}.example/report`,title:'原始研究',publisher:id,text:`独立资料${i}说明局部效率不代表整体交付。`}));
 const refs=docs.map(d=>({documentId:d.data.documentId,documentVersion:1,paragraphId:d.data.paragraphs[0].id,quote:d.data.text}));
 const brief=briefSchema.parse({editorial:handoff(refs),question:'局部效率为何不能代表交付',thesis:'局部效率不能直接代表完整流程的效果。',mechanism:'验收等待仍然可能成为完整流程中的瓶颈。',readerValue:'帮助团队判断应该优先优化哪个流程环节。',readerSituation:'预算有限的小团队',method:'mechanism',connectionReason:'对照局部速度与整体交付的不同约束。',alternatives:['任务难度差异'],bounds:['仅覆盖当前资料'],gaps:[],supports:refs,refutes:[],searchHistory:[],titles:[1,2,3].map(n=>({text:`代码提速后的交付问题${n}`,reason:'保留局部与整体的区别'})),lenses:['developer'],kind:'analysis',status:'accepted',decisionReason:'有具体决策解释价值'});
 expect(topicGate(repo,brief).accepted).toBe(true);
 expect(topicGate(repo,{...brief,editorial:undefined} as never).accepted).toBe(false);
 expect(topicGate(repo,{...brief,editorial:{...brief.editorial,unresolved:['缺少当前结论的关键依据']}}).accepted).toBe(false);
 const foreign=archiveDocument(repo,{url:'https://c.example/report',title:'另一个来源',publisher:'c',text:'尚未绑定到冻结包的资料。'});const ref={documentId:foreign.data.documentId,documentVersion:1,paragraphId:foreign.data.paragraphs[0].id,quote:foreign.data.text};
 await expect(tools.research_create.execute({brief:{...brief,editorial:handoff([ref])},idempotencyKey:'foreign'},signal)).rejects.toThrow('冻结证据包');
 expect(repo.list('brief').total).toBe(0);
}finally{await f.close();}});
test('card promises and emotions bind exact final text; edits invalidate card; video hook cannot bypass promise',async()=>{const f=await fixture();try{
 const {service,repo}=f,{project,conversation}=service.createProject('真实判断标题','article','p');service.saveArticle(project.id,project.data.title,'局部提速不能直接证明交付改善。',1);
 const seeded=seedEditorial(service,project.id),tools=service.tools(conversation);
 expect(()=>service.validateCreativeCard(project.id,{...seeded.card,selectedTitle:'并非当前标题'})).toThrow();
 expect(()=>service.validateCreativeCard(project.id,{...seeded.card,emotionalMovement:[{quote:'文中并不存在的故事',feeling:'人为制造的焦虑',reason:'没有任何可核实依据'}]})).toThrow('真实原句');
 expect(()=>service.validateCreativeCard(project.id,{...seeded.card,titlePromises:seeded.card.titlePromises.map(t=>({...t,fulfillmentQuote:'不在正文里的兑现原句'}))})).toThrow('兑现原句');
 const input={value:narrative([{id:'a',narration:'先解释局部变化'},{id:'b',narration:'再解释整体约束'}]),expectedRevision:0,expectedContentRevision:seeded.project.revision,idempotencyKey:'script'};
 await expect(tools.video_script_save.execute({...input,value:{...input.value,hook:'另外一个未经核对的开场'}},signal)).rejects.toThrow('跨形态承诺');
 const saved=await tools.video_script_save.execute(input,signal) as {data:{version:string}};expect(saved.data.version).toBe(EDITORIAL_VERSION);
 service.saveArticle(project.id,project.data.title,'这是用户补充后的真实新正文。',seeded.project.revision);
 expect(()=>service.requireEditorial(project.id)).toThrow('新版创作卡');expect(repo.get('video_script',project.id)?.data.stale).toBe(true);
}finally{await f.close();}});
test('real feedback preserves missing metrics, exact version and idempotency; voice preference has optimistic edits',async()=>{const f=await fixture();try{
 const {service,repo}=f,{project}=service.createProject('反馈测试','article','p');
 const value={projectRevision:1,channel:'微信公众号',recordedAt:new Date().toISOString(),source:'manual_platform' as const,period:'发布后24小时',metrics:{reads:0},readerQuotes:[{quote:'终于理解这个限制',context:'匿名读者在原文下的留言'}],authorReflection:'样本很少，不能据此判断标题原因',nextExperiment:'下次保持判断不变，测试更清楚的开头'};
 const first=service.saveEditorialFeedback(project.id,value,'one');expect(service.saveEditorialFeedback(project.id,value,'one')).toEqual(first);expect(service.editorialFeedback(project.id).total).toBe(1);
 expect(first.data.metrics).toEqual({reads:0});expect(Object.hasOwn(first.data.metrics,'shares')).toBe(false);
 expect(()=>service.saveEditorialFeedback(project.id,{...value,projectRevision:99},'foreign')).toThrow('版本不存在');expect(feedbackSchema.safeParse({...value,metrics:{reads:-1}}).success).toBe(false);
 const voice={stance:'先解释事实边界',readerRelationship:'把读者当作共同思考的人',preferred:['具体清楚的解释'],avoid:['没有依据的焦虑'],examples:[{text:'用户确认的表达范例。',reason:'平静且保留判断',authorship:'user_confirmed' as const}]};
 const saved=service.saveEditorialVoice(voice,0);expect(saved.revision).toBe(1);expect(()=>service.saveEditorialVoice(voice,0)).toThrow('记录已存在');expect(repo.get('editorial_voice','author')?.data.examples).toEqual(voice.examples);
}finally{await f.close();}});
test('old skill binding upgrades explicitly with original frozen snapshot intact, and current sessions stay immutable',async()=>{const f=await fixture();try{
 const {service,repo}=f,{conversation}=service.createProject('旧会话升级','article','p');const original=service.personaBinding(conversation);const previous=repo.get('assistant_binding',conversation.id)!;
 repo.put('assistant_binding',conversation.id,{...original,editorialVersion:undefined},previous.revision);
 const oldBytes=await readFile(path.join(f.home,original.root,'draft-studio-creator/SKILL.md'),'utf8');
 const upgraded=service.personaBinding(conversation);expect(upgraded.editorialVersion).toBe(EDITORIAL_VERSION);expect(upgraded.root).not.toBe(original.root);expect(upgraded.skills).toContain('draft-studio-editorial-v2');expect(upgraded.tools).toContain('editorial_feedback_save');
 expect(repo.get('assistant_binding_history',conversation.id)?.data.root).toBe(original.root);expect(await readFile(path.join(f.home,original.root,'draft-studio-creator/SKILL.md'),'utf8')).toBe(oldBytes);expect(service.personaBinding(conversation).root).toBe(upgraded.root);
}finally{await f.close();}},15000);

test('participant voice requires both firsthand research provenance and the matching user-confirmed original',async()=>{const f=await fixture();try{
 const {service,repo}=f,{project}=service.createProject('亲历叙述边界','article','participant');service.saveArticle(project.id,project.data.title,'我们在验收环节记录到了等待。',1);const seeded=seedEditorial(service,project.id);
 const voice={stance:'先解释事实边界',readerRelationship:'和读者共同判断',preferred:[],avoid:[],examples:[{text:'这是另一段用户确认的原文。',reason:'真实的用户表达',authorship:'user_confirmed' as const}]};service.saveEditorialVoice(voice,0);
 const card={...seeded.card,identity:'participant',firsthandEvidence:seeded.refs};expect(()=>service.validateCreativeCard(project.id,card)).toThrow('user_firsthand');
 const brief=repo.get('brief',seeded.project.data.briefId!)!;const data={...brief.data,editorial:{...handoff(seeded.refs),findings:[{...handoff(seeded.refs).findings[0],nature:'user_firsthand'}]}};
 repo.db.prepare("UPDATE studio_records SET data=? WHERE kind='brief' AND id=?").run(JSON.stringify(data),brief.id);repo.db.prepare("UPDATE studio_record_versions SET data=? WHERE kind='brief' AND id=? AND revision=?").run(JSON.stringify(data),brief.id,brief.revision);
 service.saveEditorialVoice({...voice,examples:[{...voice.examples[0],text:seeded.refs[0].quote}]},1);expect(service.validateCreativeCard(project.id,card).identity).toBe('participant');
}finally{await f.close();}});
