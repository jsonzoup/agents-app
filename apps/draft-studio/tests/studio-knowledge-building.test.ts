import { test, expect } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { StudioRepository } from "../lib/studio/repository";
import { StudioJobs } from "../lib/studio/jobs";
import { archiveDocument } from "../lib/studio/domain";
import { KnowledgeBuilding, knowledgeBuildCoverage } from "../lib/studio/knowledge-building";
import { entityCategory, entityCatalog } from "../lib/studio/entity-catalog";
import { studioAnalytics } from "../lib/studio/analytics";
import { StudioService } from "../lib/studio/service";
import { createServer } from "node:http";
import { handleStudioMcp } from "../lib/studio/mcp";
import { LlmAdapter, ToolCallId, type StreamChunk } from "@deepseek-ai/dsh-llm";

test("knowledge extraction is version-idempotent, bounded, evidence-checked and does not auto-retry failures", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "studio-build-")), repo = new StudioRepository(path.join(home, "db.sqlite")), jobs = new StudioJobs(repo);
  let runs = 0;
  const build = new KnowledgeBuilding(repo, jobs, title => ({ run: repo.put("research", `run-${++runs}`, {title, status:"queued"}, 0) }));
  try {
    const docs = Array.from({length:4}, (_, i) => archiveDocument(repo,{url:`https://example.com/ai/${i}`,title:`AI ${i}`,publisher:"example",text:`Alpha builds an AI model number ${i}.\n\nThe model is public.`}));
    expect(knowledgeBuildCoverage(repo)).toMatchObject({pending:4,completed:0});
    const job = build.tick()!; expect(build.tick()).toBeUndefined();
    expect(build.status("run-1")).toHaveLength(3);
    const item = build.status("run-1")[0], doc = repo.get<any>("document_version", item.id)!.data;
    const ref = {documentId:doc.documentId,documentVersion:doc.version,paragraphId:doc.paragraphs[0].id,quote:doc.paragraphs[0].text};
    repo.put("knowledge_entity","alpha",{name:"Alpha",type:"company",evidence:[ref]},0);
    expect(()=>build.finishDocument("run-1",item.documentId,item.version,["missing"],[],"Missing entity")).toThrow();
    expect(()=>build.finishDocument("run-1",docs.find(d=>d.data.documentId!==item.documentId)!.data.documentId,999,["alpha"],[],"Wrong version")).toThrow();
    build.finishDocument("run-1",item.documentId,item.version,["alpha"],[],"Read the original and saved its company.");
    expect(build.finishDocument("run-1",item.documentId,item.version,["alpha"],[],"Read the original and saved its company.").revision).toBe(3);
    build.fail("run-1","Provider unavailable"); jobs.update(job.id,{state:"failed"});
    expect(knowledgeBuildCoverage(repo)).toMatchObject({completed:1,failed:2,pending:1});
    build.setEnabled(false); expect(build.tick()).toBeUndefined();
    build.track(doc); expect(knowledgeBuildCoverage(repo).completed).toBe(1);
    const next = archiveDocument(repo,{url:doc.url,title:doc.title,publisher:"example",text:"A new AI model release with different original content."});
    build.track(next.data); expect(knowledgeBuildCoverage(repo).pending).toBe(2);
    repo.put("deleted_owner",`document:${next.data.documentId}`,{},0);
    expect(knowledgeBuildCoverage(repo).total).toBe(3);
    build.setEnabled(true); expect(build.retryFailed()).toBe(2); expect(knowledgeBuildCoverage(repo).failed).toBe(0);
    expect(build.tick()).toBeDefined(); expect(runs).toBe(2);
  } finally { await jobs.close();repo.close();await rm(home,{recursive:true,force:true}); }
});

test("analytics separates discovery, maintenance, adoption and deduplicated sniff documents; compound entity types do not disappear", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "studio-stats-")), repo = new StudioRepository(path.join(home,"db.sqlite"));
  try {
    const doc = archiveDocument(repo,{url:"https://example.com/ai",title:"AI release",publisher:"example",text:"Alpha released a model for developers."});
    const evidence = [{documentId:doc.data.documentId,documentVersion:1,paragraphId:doc.data.paragraphs[0].id,quote:doc.data.text}];
    for(const id of ["Alpha","alpha"])repo.put("knowledge_entity",id,{name:id,type:"人工智能公司 / 大语言模型研发机构",evidence},0);
    repo.put("knowledge_entity","oss",{name:"Harness²",type:"研究框架/开源软件",evidence},0);
    for(const id of ["hot1","hot2","research1","source","review:one","skill","entity","build"]){repo.put("research",id,{title:id,purpose:id==="entity"?"entity-profile":id==="build"?"knowledge-build":null,status:"completed"},0);}
    for(const id of ["hot1","hot2"]) {repo.put("hotspot_run",id,{},0);repo.put("hotspot_article",id,{ownerId:id,useful:true,documentId:doc.data.documentId},0);}
    repo.put("source_recognition","source",{},0);repo.put("skill_maintenance","skill",{},0);
    for(const id of ["unused","creating","written","delivered"])repo.put("topic",id,{title:id,status:"accepted",researchRunId:"research1"},0);
    for(const id of ["creating","written","delivered"])repo.put("project",id,{topicId:id,body:id==="creating"?"":"正文",status:id==="delivered"?"delivered":"draft"},0);
    const stats=studioAnalytics(repo);
    expect(stats.totals).toMatchObject({sniffs:2,sniffDocuments:1,researches:1,topics:4,adoptedTopics:3,articles:2});
    expect(stats.pipeline).toMatchObject({writtenTopics:2,deliveredTopics:1,unusedTopics:1});
    expect(stats.research).toEqual({completed:1,withTopics:1});
    expect(stats.entities).toMatchObject({total:2,duplicates:1,evidenceLinked:2});
    expect(entityCatalog(repo)).toHaveLength(2);
    expect(entityCategory("software_system")).toBe("AI 产品");
    expect(entityCategory("研究框架/开源软件")).toBe("开源项目");
    expect(entityCategory("组织/研究机构")).toBe("机构");
    for(const status of ["unused","creating","written","delivered"])expect(repo.topics({status}).items.map(t=>t.id)).toEqual([status]);
    repo.put("deleted_owner","project:creating",{},0);expect(repo.topics({status:"unused"}).total).toBe(2);
    repo.put("deleted_owner",`document:${doc.data.documentId}`,{},0);expect(studioAnalytics(repo).entities.evidenceLinked).toBe(0);
  } finally {repo.close();await rm(home,{recursive:true,force:true});}
});

test("persistent worker actually uses native Harness MCP, validates writes, finishes without goal loops and does not rerun on recovery", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "studio-build-harness-")), repo = new StudioRepository(path.join(home,"db.sqlite"));
  const doc = archiveDocument(repo,{url:"https://example.com/ai",title:"AI release",publisher:"example",text:"Alpha released a model for developers."});
  const evidence = [{documentId:doc.data.documentId,documentVersion:1,paragraphId:doc.data.paragraphs[0].id,quote:doc.data.text}];
  let requests=0, service: StudioService;
  class Adapter extends LlmAdapter {
    async *stream(): AsyncIterable<StreamChunk> {
      requests++;
      const runId = repo.list("knowledge_build_batch").items[0].id;
      const call = requests===1 ? ["knowledge_entity_save",{id:"alpha",name:"Alpha",aliases:[],summary:"Alpha released a model for developers.",type:"company",evidence,expectedRevision:0,idempotencyKey:"save"}]
        : requests===2 ? ["knowledge_build_document_finish",{documentId:doc.data.documentId,version:1,entityIds:["alpha"],relationIds:[],reason:"Read the original and saved the supported company profile."}]
        : requests===3 ? ["research_finish",{status:"completed",summary:"Saved the evidence-backed company profile.",expectedRevision:repo.get("research",runId)!.revision,idempotencyKey:"done"}] : null;
      if(call){yield {type:"block-start",index:0,blockType:"tool-call"};yield {type:"block-end",index:0,block:{type:"tool-call",id:ToolCallId(`build-${requests}`),name:`mcp__draft_studio__${call[0]}`,arguments:JSON.stringify(call[1])}};yield {type:"finish",reason:{kind:"tool-calls"}};}
      else yield {type:"finish",reason:{kind:"stop"}};
    }
  }
  const server=createServer(async(req,res)=>{try{const chunks=[];for await(const chunk of req)chunks.push(Buffer.from(chunk));const result=await handleStudioMcp(new Request(`http://127.0.0.1:${(server.address() as {port:number}).port}/mcp`,{method:req.method,headers:req.headers as Record<string,string>,...(chunks.length?{body:Buffer.concat(chunks)}:{})}),service);res.writeHead(result.status,Object.fromEntries(result.headers));res.end(Buffer.from(await result.arrayBuffer()));}catch{res.writeHead(500);res.end();}});
  await new Promise<void>(resolve=>server.listen(0,"127.0.0.1",resolve));
  const options={adapter:new Adapter(),mcpUrl:`http://127.0.0.1:${(server.address() as {port:number}).port}/mcp`};
  service=new StudioService(home,repo,options);
  try {
    const job=service.knowledgeBuilding.tick()!;
    const result=await service.jobs.wait(job.id,12000);
    expect(result.data.state).toBe("succeeded");
    expect(knowledgeBuildCoverage(repo)).toMatchObject({completed:1,pending:0,failed:0});
    expect(repo.get("knowledge_entity","alpha")?.data.summary).toContain("released a model");
    expect(requests).toBeLessThanOrEqual(4);
    const chat=repo.conversation("research",String((job.data.input as {runId:string}).runId));
    const tools=service.tools(chat); expect(tools.web_search).toBeDefined();expect(tools.topic_accept).toBeUndefined();
    await expect(tools.knowledge_entity_save.execute({id:"ALPHA",name:"Alpha",aliases:[],type:"company",evidence,expectedRevision:0,idempotencyKey:"duplicate"},new AbortController().signal)).rejects.toThrow("本轮已停止");
    const before=requests;await service.close();service=new StudioService(home,repo,options);await service.recover();
    expect(service.knowledgeBuilding.tick()).toBeUndefined();await new Promise(resolve=>setTimeout(resolve,50));expect(requests).toBe(before);
  } finally {await service.close();server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));repo.close();await rm(home,{recursive:true,force:true});}
},20000);
