import {test,expect} from "bun:test";
import {mkdtemp,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import path from "node:path";
import JSZip from "jszip";
import {StudioRepository} from "../lib/studio/repository";
import {StudioService} from "../lib/studio/service";
import {summarySchema,defaultOutputs,generationInstructions} from "../lib/studio/generation";
import {missingCompositionOutputs} from "../lib/studio/composition";
import {exportProjectAssets} from "../lib/studio/asset-export";

test("summary requires 90–100 Unicode characters including punctuation and whitespace, independently generated",()=>{
  for(const n of [90,95,100])expect(summarySchema.parse("字".repeat(n))).toHaveLength(n);
  for(const n of [1,89,101])expect(()=>summarySchema.parse("字".repeat(n))).toThrow();
  expect(summarySchema.parse("")).toBe("");
  expect(summarySchema.parse("字".repeat(88)+"😀\n")).toContain("😀");
  expect(defaultOutputs()).toContain("summary");
  expect(generationInstructions({channels:["article"],outputs:["summary"],instruction:""})).toContain("article_save.summary");
  expect(missingCompositionOutputs(["summary"],{title:"题",body:"正文"})).toEqual(["摘要"]);
  expect(missingCompositionOutputs(["summary"],{title:"题",body:"正文",summary:"字".repeat(95)})).toEqual([]);
});

test("real article tool persists summary, retains body and media, exports summary and rejects invalid writes atomically",async()=>{
  const home=await mkdtemp(path.join(tmpdir(),"studio-summary-")),repo=new StudioRepository(path.join(home,"db.sqlite")),service=new StudioService(home,repo);
  try{
    const {project,conversation}=service.createProject("标题","article","summary");
    const original=service.saveArticle(project.id,"标题","完整正文",project.revision,"user","短标题",["AI"],"独立短正文");
    const image=await service.artifacts.save({ownerId:project.id,ownerType:"project",title:"贴图",role:"illustration",format:"cards",mime:"image/png",extension:"png",bytes:Buffer.from("fixture"),sourceRevision:original.revision});
    service.saveComposition(project.id,{cards:[image.id]},0,original.revision,"layout");
    const summary="摘".repeat(95);
    const saved:any=await service.tools(conversation).article_save.execute({title:original.data.title,body:original.data.body,summary,expectedRevision:original.revision,idempotencyKey:"summary"},new AbortController().signal);
    expect(saved.data).toMatchObject({summary,body:"完整正文",shortBody:"独立短正文",shortTitle:"短标题",topics:["AI"]});
    expect(saved.measurements.summaryCharacters).toBe(95);
    expect(saved.data.contentHash).not.toBe(original.data.contentHash);
    expect(service.composition(project.id).layout?.data.stale).toBe(false);
    expect(service.composition(project.id).summary).toBe(summary);
    expect(repo.get("asset",image.id)?.data).toMatchObject({stale:false,sourceRevision:saved.revision});
    for(const n of [89,101])expect(()=>service.saveArticle(project.id,"标题","完整正文",saved.revision,"user",undefined,undefined,undefined,"摘".repeat(n))).toThrow();
    expect(repo.get("project",project.id)?.revision).toBe(saved.revision);
    const preserved=service.saveArticle(project.id,"标题","完整正文",saved.revision);expect(preserved.data.summary).toBe(summary);expect(preserved.revision).toBe(saved.revision);
    await service.saveDraft(project.id,saved.revision,"draft");
    const zip=await JSZip.loadAsync((await exportProjectAssets(repo,service.artifacts,project.id,"article")).bytes);
    expect(await zip.file("图文素材/摘要.md")!.async("string")).toBe(summary);
    expect(await zip.file("图文素材/短正文.md")!.async("string")).toBe("独立短正文");
    const clear=service.saveArticle(project.id,"标题","完整正文",saved.revision,"user",undefined,undefined,undefined,"");expect(clear.data.summary).toBe("");
  }finally{await service.close();repo.close();await rm(home,{recursive:true,force:true});}
});
