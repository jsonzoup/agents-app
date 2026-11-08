import {test,expect} from "bun:test";
import {mkdtemp,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import path from "node:path";
import {StudioRepository} from "../lib/studio/repository";
import {StudioService} from "../lib/studio/service";
import {shortBodySchema,shortBodyCount,defaultOutputs,generationInstructions} from "../lib/studio/generation";
import {missingCompositionOutputs} from "../lib/studio/composition";
import {exportProjectAssets} from "../lib/studio/asset-export";
import JSZip from "jszip";

test("short body counts Unicode, punctuation and whitespace, defaults to generation and is required for completion",()=>{
  expect(shortBodyCount("中😀\n ")).toBe(4);
  expect(shortBodySchema.parse("字".repeat(999))).toHaveLength(999);
  expect(()=>shortBodySchema.parse("字".repeat(999)+"\n")).toThrow("少于1000字");
  expect(defaultOutputs()).toContain("short_text");
  expect(missingCompositionOutputs(["short_text"],{title:"题",body:"长文"})).toEqual(["短正文"]);
  expect(missingCompositionOutputs(["short_text"],{title:"题",body:"长文",shortBody:"精简"})).toEqual([]);
  const instructions=generationInstructions({channels:["xiaohongshu"],outputs:["short_text"],instruction:""});
  expect(instructions).toContain("约900字");expect(instructions).toContain("不覆盖完整正文");expect(instructions).toContain("article_save.shortBody");
});

test("short body is independently saved by the real tool, preserves valid media, rejects oversized writes and exports separately",async()=>{
  const home=await mkdtemp(path.join(tmpdir(),"studio-short-body-")),repo=new StudioRepository(path.join(home,"db.sqlite")),service=new StudioService(home,repo);
  (service as any).executeIntent=async()=>{};
  try{
    const {project,conversation}=service.createProject("标题","article","new");
    const saved=service.saveArticle(project.id,"标题","完整正文。\n\n更多证据和边界。",project.revision,"user","短标题",["AI"]);
    const image=await service.artifacts.save({ownerType:"project",ownerId:project.id,title:"图",bytes:Buffer.from("image"),extension:"png",mime:"image/png",role:"illustration",format:"cards",sourceRevision:saved.revision});
    service.saveComposition(project.id,{cards:[image.id]},0,saved.revision,"layout");
    repo.put("visual_spec",project.id,{contentRevision:saved.revision,contentHash:saved.data.contentHash,stale:false},0);
    const tools=service.tools(conversation),signal=new AbortController().signal;
    const result=await tools.article_save.execute({title:saved.data.title,body:saved.data.body,shortBody:"精简后的关键判断与限制。",expectedRevision:saved.revision,idempotencyKey:"short"},signal) as any;
    expect(result.data.body).toBe(saved.data.body);expect(result.data.shortBody).toBe("精简后的关键判断与限制。");
    expect(result.data.shortTitle).toBe("短标题");expect(result.data.topics).toEqual(["AI"]);expect(result.data.contentHash).not.toBe(saved.data.contentHash);
    expect(result.measurements.shortBodyCharacters).toBe(shortBodyCount(result.data.shortBody));
    expect(service.composition(project.id).layout?.data.stale).toBe(false);
    expect(repo.get("asset",image.id)?.data).toMatchObject({stale:false,sourceRevision:result.revision});
    expect(repo.get("visual_spec",project.id)?.data.contentRevision).toBe(result.revision);
    expect(()=>service.saveArticle(project.id,"标题",saved.data.body,result.revision,"user",undefined,undefined,"字".repeat(1000))).toThrow();
    expect(repo.get("project",project.id)?.revision).toBe(result.revision);
    const preserved=service.saveArticle(project.id,"新标题",saved.data.body,result.revision);
    expect(preserved.data.shortBody).toBe(result.data.shortBody);expect(repo.get("asset",image.id)?.data.stale).toBe(true);
    const edition:any=await service.saveDraft(project.id,preserved.revision,"draft");
    expect(edition.data.shortBody).toBe(result.data.shortBody);
    const zip=await JSZip.loadAsync((await exportProjectAssets(repo,service.artifacts,project.id,"article")).bytes);
    expect(await zip.file("图文素材/短正文.md")!.async("string")).toBe(result.data.shortBody);
    expect(await zip.file("图文素材/正文.md")!.async("string")).toContain(saved.data.body);
    const cleared=service.saveArticle(project.id,"新标题",saved.data.body,preserved.revision,"user",undefined,undefined,"");
    expect(cleared.data.shortBody).toBe("");
  }finally{await service.close();repo.close();await rm(home,{recursive:true,force:true});}
});
