import {test,expect} from "bun:test";
import {mkdtemp,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import path from "node:path";
import {StudioRepository} from "../lib/studio/repository";
import {archiveDocument} from "../lib/studio/domain";
import {knowledgeEntries,knowledgeEntry} from "../lib/studio/entries";
import {graphWorkspace} from "../lib/studio/graph";

test("entry lists paginate and deduplicate without loading documents; details validate source and relations",async()=>{
 const home=await mkdtemp(path.join(tmpdir(),"knowledge-entries-")),repo=new StudioRepository(path.join(home,"db.sqlite"));
 try{
  const doc=archiveDocument(repo,{title:"Model paper",publisher:"Example",url:"https://example.org/model",text:"Alpha created an AI model named Beta."}).data;
  const ref={documentId:doc.documentId,documentVersion:doc.version,paragraphId:doc.paragraphs[0]!.id,quote:"Alpha created an AI model named Beta."};
  repo.put("knowledge_entity","alpha",{name:"Alpha",aliases:["阿尔法"],type:"公司",summary:"Alpha 的简介",evidence:[ref]},0);
  repo.put("knowledge_entity","alpha-duplicate",{name:"ALPHA",aliases:[],type:"公司",evidence:[ref]},0);
  repo.put("knowledge_entity","beta",{name:"Beta",aliases:[],type:"模型",evidence:[ref]},0);
  for(let i=0;i<35;i++)repo.put("knowledge_entity",`item-${i}`,{name:`Item ${i}`,aliases:[],type:"术语",evidence:[]},0);
  repo.put("knowledge_relation","r",{fromId:"alpha-duplicate",toId:"beta",predicate:"创建",explanation:"公开文档记载",relationType:"association",alternatives:["需核实背景"],evidence:[ref]},0);
  expect(knowledgeEntries(repo,"",0,30).total).toBe(37);expect(knowledgeEntries(repo,"",30,30).items).toHaveLength(7);expect(knowledgeEntries(repo,"阿尔法",0,30).items[0]!.id).toBe("alpha");
  const detail=knowledgeEntry(repo,"alpha");expect(detail.sources[0]!.id).toBe(`${doc.documentId}:${doc.version}`);expect(detail.sources[0]!.quotes).toEqual([ref.quote]);expect(detail.relations[0]!.toName).toBe("Beta");expect(detail.relations[0]!.fromId).toBe("alpha");expect(detail.relations[0]!.evidence[0]!.quote).toBe(ref.quote);expect(detail.relations[0]!.alternatives).toEqual(["需核实背景"]);
  repo.put("deleted_owner",`document:${doc.documentId}`,{},0);expect(knowledgeEntry(repo,"alpha").sources).toHaveLength(0);expect(knowledgeEntry(repo,"alpha").relations).toHaveLength(0);expect(knowledgeEntry(repo,"alpha").summary).toBe("");
 }finally{repo.close();await rm(home,{recursive:true,force:true});}
});

test("a partially invalidated summary is hidden in both entry and graph without dropping valid evidence",async()=>{
 const home=await mkdtemp(path.join(tmpdir(),"knowledge-summary-")),repo=new StudioRepository(path.join(home,"db.sqlite"));
 try {
  const a=archiveDocument(repo,{title:"First",publisher:"A",url:"https://example.org/a",text:"Alpha is a company."}).data;
  const b=archiveDocument(repo,{title:"Second",publisher:"B",url:"https://example.org/b",text:"Alpha launched Beta."}).data;
  const refs=[a,b].map(doc=>({documentId:doc.documentId,documentVersion:doc.version,paragraphId:doc.paragraphs[0]!.id,quote:doc.text}));
  repo.put("knowledge_entity","alpha",{name:"Alpha",type:"公司",aliases:[],summary:"Alpha is a company and launched Beta.",evidence:refs},0);
  expect(knowledgeEntry(repo,"alpha").summary).toContain("Beta");
  repo.put("deleted_owner",`document:${b.documentId}`,{},0);
  expect(knowledgeEntry(repo,"alpha").summary).toBe("");
  expect(knowledgeEntry(repo,"alpha").sources).toHaveLength(1);
  expect(graphWorkspace(repo).entities[0]!.summary).toBe("");
 } finally {repo.close();await rm(home,{recursive:true,force:true});}
});

test("punctuation and word boundaries distinguish entities, while case and spacing normalize",async()=>{
 const home=await mkdtemp(path.join(tmpdir(),"knowledge-identities-")),repo=new StudioRepository(path.join(home,"db.sqlite"));
 try {
  for(const [id,name] of [["cpp","C++"],["c","C"],["xai","X.AI"],["x-ai","X AI"],["x-ai-case"," x  ai "]]) repo.put("knowledge_entity",id!,{name,type:"其他",aliases:[],evidence:[]},0);
  expect(knowledgeEntries(repo,"",0,30).total).toBe(4);
  expect(knowledgeEntry(repo,"cpp").name).toBe("C++");
 } finally {repo.close();await rm(home,{recursive:true,force:true});}
});
