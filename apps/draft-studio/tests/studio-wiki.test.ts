import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { StudioRepository } from "../lib/studio/repository";
import { archiveDocument } from "../lib/studio/domain";
import { knowledgeWikiGraph, knowledgeEntry } from "../lib/studio/entries";

function fixture() {
  const home = mkdtempSync(path.join(tmpdir(), "draft-wiki-test-"));
  const repo = new StudioRepository(path.join(home, "db.sqlite"));
  const doc = archiveDocument(repo, {title:"公开原文", publisher:"Example", url:"https://example.org/wiki", text:"Alpha created Beta. Gamma is a research organization."}).data;
  const ref = {documentId:doc.documentId, documentVersion:doc.version, paragraphId:doc.paragraphs[0].id, quote:doc.text};
  return {repo,doc,ref,close(){repo.close();rmSync(home,{recursive:true,force:true});}};
}
test("Wiki graph IDs open real entries, search aliases includes neighbors and filters invalid evidence", () => {
  const f = fixture();
  try {
    for (const [id, name, type, aliases] of [["alpha","Alpha","公司",["阿尔法"]],["alpha2","ALPHA","公司",[]],["beta","Beta","模型",[]],["gamma","Gamma","机构",[]]] as const) f.repo.put("knowledge_entity",id,{name,type,aliases,summary:`${name} 的有依据简介`,evidence:[f.ref]},0);
    f.repo.put("knowledge_entity","unsupported",{name:"Unsupported",type:"公司",evidence:[]},0);
    f.repo.put("knowledge_relation","r1",{fromId:"alpha2",toId:"beta",predicate:"创建",explanation:"原文记载",evidence:[f.ref]},0);
    f.repo.put("knowledge_relation","invalid",{fromId:"alpha",toId:"gamma",predicate:"投资",evidence:[{...f.ref,quote:"原文中没有这句话"}]},0);
    const graph = knowledgeWikiGraph(f.repo,"阿尔法");
    assert.equal(graph.counts.entities,3); assert.equal(graph.counts.relations,1);
    assert.equal(graph.entities.length,2); assert.deepEqual(new Set(graph.entities.map(n=>n.name)),new Set(["Alpha","Beta"]));
    for (const node of graph.entities) assert.equal(knowledgeEntry(f.repo,node.id).name,node.name);
    assert.equal(graph.relations[0].fromId,"alpha");
    assert.deepEqual(knowledgeWikiGraph(f.repo,"","alpha2").entities.map(n=>n.id).sort(),["alpha","beta"]);
    assert.equal(knowledgeWikiGraph(f.repo,"","alpha").neighborTotal,1);
    assert.throws(()=>knowledgeWikiGraph(f.repo,"","unsupported"),/暂无有效依据/);
    f.repo.put("deleted_owner",`document:${f.doc.documentId}`,{},0);
    assert.equal(knowledgeWikiGraph(f.repo).entities.length,0);
    assert.equal(knowledgeWikiGraph(f.repo).relations.length,0);
    assert.equal(knowledgeEntry(f.repo,"alpha").summary,"");
  } finally { f.close(); }
});
test("Wiki overview caps its payload and can find a node outside the first page", () => {
  const f = fixture();
  try {
    for(let i=0;i<263;i++) f.repo.put("knowledge_entity",`node-${i}`,{name:`条目 ${String(i).padStart(3,"0")}`,type:"概念",aliases:[],evidence:[f.ref]},0);
    const overview = knowledgeWikiGraph(f.repo);
    assert.equal(overview.counts.entities,263); assert.equal(overview.entities.length,250); assert.equal(overview.truncated,true); assert.equal(overview.matched,263);
    assert.equal(knowledgeWikiGraph(f.repo,"条目 262").entities[0].id,"node-262");
    assert.equal(knowledgeWikiGraph(f.repo,"","node-262").entities[0].id,"node-262");
  } finally { f.close(); }
});
