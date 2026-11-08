import {seedEditorial} from "./fixtures/editorial";
import { test, expect } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { StudioRepository } from "../lib/studio/repository";
import { StudioService } from "../lib/studio/service";
import { reviewPolicy } from "../lib/studio/review-policy";

test("initial edition survives a stopped text cycle, keeps existing media and never claims inspection", async () => {
  const home=await mkdtemp(path.join(tmpdir(),"draft-initial-")),repo=new StudioRepository(path.join(home,"db.sqlite")),service=new StudioService(home,repo);
  service.jobs.deliver=async()=>undefined;
  try {
    expect(reviewPolicy(repo)).toEqual({images:false,video:false});
    const {project,conversation}=service.createProject("初版","article","p");
    const saved=service.saveArticle(project.id,"初版","已经完成的正文。",project.revision);
    const image=await service.artifacts.save({ownerType:"project",ownerId:project.id,title:"封面",role:"cover",bytes:Buffer.from("test fixture"),extension:"png",mime:"image/png",sourceRevision:saved.revision,width:1024,height:1536});
    service.saveComposition(project.id,{coverPortrait:image.id},0,saved.revision,"layout");
    repo.put("quality_cycle",project.id,{generation:"stopped",attempts:5,status:"stopped",noImprovement:0,reason:"修复已停止"},repo.get("quality_cycle",project.id)?.revision??0);
    const tools=service.tools(conversation),signal=new AbortController().signal;
    const skipped=await tools.media_inspect.execute({assetIds:[image.id],expectedRevision:saved.revision,idempotencyKey:"skip"},signal) as {state:string};
    expect(skipped.state).toBe("skipped");expect(repo.list("job",{equals:{kind:"media_inspection"}}).total).toBe(0);
    const edition=await tools.delivery_save.execute({expectedRevision:saved.revision,idempotencyKey:"draft"},signal) as {id:string;data:{status:string;coverage:{text:boolean;images:boolean};assets:{id:string}[]}};
    expect(edition.data.status).toBe("draft");expect(edition.data.coverage.text).toBe(false);expect(edition.data.coverage.images).toBe(false);
    expect(edition.data.assets.some(asset=>asset.id===image.id)).toBe(true);
    expect(await tools.delivery_save.execute({expectedRevision:saved.revision,idempotencyKey:"draft"},signal)).toEqual(edition);
    expect(repo.get("project",project.id)?.revision).toBe(saved.revision);
    seedEditorial(service,project.id);
    const stopped=await tools.quality_review_submit.execute({expectedRevision:saved.revision,idempotencyKey:"stopped"},signal) as {state:string;initialEditionAvailable:boolean};
    expect(stopped.state).toBe("stopped");expect(stopped.initialEditionAvailable).toBe(true);
    service.saveArticle(project.id,"已更新","不能导出旧版。",saved.revision);
    await expect(service.saveDraft(project.id,saved.revision,"stale")).rejects.toThrow("更新");
    await expect(tools.delivery_save.execute({expectedRevision:saved.revision+1,reportId:"missing",idempotencyKey:"fake-pass"},signal)).rejects.toThrow("未通过");
  }finally{await service.close();repo.close();await rm(home,{recursive:true,force:true});}
});
