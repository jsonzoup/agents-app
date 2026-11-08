import { test, expect } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import JSZip from "jszip";
import { StudioRepository } from "../lib/studio/repository";
import { StudioArtifacts } from "../lib/studio/artifacts";
import { assetArchiveFilename, exportProjectAssets } from "../lib/studio/asset-export";

test("export includes every current page, groups types and excludes old/foreign assets", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "studio-export-")), repo = new StudioRepository(path.join(home, "db.sqlite")), artifacts = new StudioArtifacts(home, repo);
  try {
    repo.put("project", "p", { title: "标题" }, 0);
    for (let n = 0; n < 104; n++) await artifacts.save({ ownerId: "p", ownerType: "project", title: `素材${n}`, bytes: Buffer.from(`data-${n}`), extension: n === 0 ? "png" : n === 1 ? "mp4" : n === 2 ? "wav" : "txt", mime: n === 0 ? "image/png" : n === 1 ? "video/mp4" : n === 2 ? "audio/wav" : "text/plain", role: "fixture", sourceRevision: 1 });
    await artifacts.save({ ownerId: "p", ownerType: "project", title: "历史", bytes: Buffer.from("old"), extension: "txt", mime: "text/plain", role: "fixture", sourceRevision: 0 });
    await artifacts.save({ ownerId: "other", ownerType: "project", title: "外部", bytes: Buffer.from("foreign"), extension: "txt", mime: "text/plain", role: "fixture", sourceRevision: 1 });
    const result = await exportProjectAssets(repo, artifacts, "p"), zip = await JSZip.loadAsync(result.bytes);
    const manifest = JSON.parse(await zip.file("素材清单.json")!.async("string"));
    expect(manifest.assets).toHaveLength(104);
    expect(Object.keys(zip.files).some(name => name.startsWith("图文素材/图文/"))).toBe(true);
    expect(Object.keys(zip.files).some(name => name.startsWith("视频素材/待确认方向/"))).toBe(true);
    expect(Object.keys(zip.files).some(name => name.startsWith("视频素材/语音/"))).toBe(true);
    expect(manifest.assets.some((asset: any) => ["历史", "外部"].includes(asset.title))).toBe(false);
    const original = artifacts.read.bind(artifacts); let changed = false;
    artifacts.read = async id => { const result = await original(id); if (!changed) { changed = true; repo.put("project", "p", { title: "变更" }, 1); } return result; };
    await expect(exportProjectAssets(repo, artifacts, "p")).rejects.toThrow("导出期间");
  } finally { repo.close(); await rm(home, { recursive: true, force: true }); }
});

test("purpose categories isolate cards, article images, shared covers, voice and both video orientations before paging and export", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "studio-categories-")), repo = new StudioRepository(path.join(home, "db.sqlite")), artifacts = new StudioArtifacts(home, repo);
  try {
    repo.put("project", "p", {title:"分类"}, 0);
    const ids: Record<string,string> = {};
    for (const [name, role, format, mime] of [
      ["card","illustration","cards","image/png"], ["rich","illustration","rich_article","image/png"],
      ["portrait-cover","cover","cover_portrait","image/png"], ["landscape-cover","cover","cover_landscape","image/png"],
      ["portrait-movie","video","video_portrait","video/mp4"], ["landscape-movie","video","video_landscape","video/mp4"],
      ["frame","frame-0000.png","video_portrait","image/png"], ["工程","video_project","video_landscape","application/zip"],
      ["voice","narration","","audio/wav"], ["timing","word_timestamps","","application/json"],
      ["bundle","delivery_bundle","","application/zip"],
    ]) {
      ids[name!] = (await artifacts.save({ownerId:"p",ownerType:"project",title:name!,role:role!,format:format || undefined,mime:mime!,extension:"bin",bytes:Buffer.from(name!),sourceRevision:1})).id;
    }
    repo.put("composition", "p", {contentRevision:1,value:{cards:[ids.card],richArticle:[{assetId:ids.rich}],videos:{portrait:{coverAssetId:ids["portrait-cover"]}}}}, 0);
    expect(repo.projectAssets("p", {category:"cards",scope:"current",limit:1}).items.map(x=>x.id)).toEqual([ids.card]);
    expect(repo.projectAssets("p", {category:"rich_article",scope:"current"}).items.map(x=>x.id)).toEqual([ids.rich]);
    expect(repo.projectAssets("p", {category:"portrait_cover",scope:"current"}).items.map(x=>x.id)).toEqual([ids["portrait-cover"]]);
    expect(repo.projectAssets("p", {category:"landscape_files",scope:"current"}).items.map(x=>x.id)).toEqual([ids["工程"]]);
    expect(repo.projectAssets("p", {collection:"article",scope:"current"}).items.map(x=>x.id)).not.toContain(ids.frame!);
    expect(repo.projectAssets("p", {collection:"video",scope:"current"}).items.map(x=>x.id)).not.toContain(ids.card!);
    const all = await JSZip.loadAsync((await exportProjectAssets(repo, artifacts, "p")).bytes);
    const manifest = JSON.parse(await all.file("素材清单.json")!.async("string"));
    expect(manifest.assets.filter((x:any)=>x.id===ids["portrait-cover"])).toHaveLength(2);
    for (const folder of ["图文素材/贴图/","图文素材/图文/","视频素材/竖版/","视频素材/竖版/","视频素材/竖版/检查画面/","视频素材/横版/字幕与工程/","视频素材/语音/字幕与时间轴/"]) expect(Object.keys(all.files).some(x=>x.startsWith(folder))).toBe(true);
    for (const collection of ["article","video"] as const) {
      const zip = await JSZip.loadAsync((await exportProjectAssets(repo, artifacts, "p", collection)).bytes);
      const records = JSON.parse(await zip.file("素材清单.json")!.async("string")).assets;
      expect(records.every((x:any)=>x.path.startsWith(collection==="article" ? "图文素材/" : "视频素材/"))).toBe(true);
    }
    // Old frames remain only under the matching historical revision.
    repo.put("project","p",{title:"v2"},1);
    expect(repo.projectAssets("p",{category:"portrait_frames",scope:"current"}).total).toBe(0);
    expect(repo.projectAssets("p",{category:"portrait_frames",scope:"history",revision:1}).total).toBe(1);
  } finally { repo.close(); await rm(home,{recursive:true,force:true}); }
});

test("export filenames follow composition placement and frozen narration rather than generation order", async () => {
  const home=await mkdtemp(path.join(tmpdir(),"studio-export-order-")),repo=new StudioRepository(path.join(home,"db.sqlite")),artifacts=new StudioArtifacts(home,repo);
  try {
    repo.put("project","p",{title:"顺序"},0);
    const ids:Record<string,string>={};
    for(const [name,format,mime,role] of [
      ["card-last","cards","image/png","illustration"],["card-first","cards","image/png","illustration"],
      ["rich-first","rich_article","image/png","illustration"],["rich-last","rich_article","image/png","illustration"],
      ["unplaced","cards","image/png","illustration"],
      ["voice-second","","audio/wav","narration"],["voice-first","","audio/wav","narration"],
      ["timing-first","","application/json","word_timestamps"],["srt-first","","application/x-subrip","subtitles"],
    ]) ids[name!]=(await artifacts.save({ownerType:"project",ownerId:"p",title:"重复标题",format:format||undefined,mime:mime!,role:role!,bytes:Buffer.from(name!),extension:mime!.startsWith("audio")?"wav":mime!.startsWith("image")?"png":role==="subtitles"?"srt":"json",sourceRevision:1})).id;
    repo.put("composition","p",{contentRevision:1,stale:false,value:{cards:[ids["card-first"],ids["card-last"]],richArticle:[{assetId:ids["rich-last"],afterParagraph:8},{assetId:ids["rich-first"],afterParagraph:2},{assetId:ids["rich-first"],afterParagraph:5}]}},0);
    for(const [name,sequence] of [["voice-second",2],["voice-first",1],["timing-first",1],["srt-first",1]] as const) repo.put("media_provenance",`voice:${ids[name]}`,{projectId:"p",sceneId:`scene-${sequence}`,sequence,narration:`口播${sequence}`},0);
    for(const collection of [undefined,"article","video"] as const){
      const zip=await JSZip.loadAsync((await exportProjectAssets(repo,artifacts,"p",collection)).bytes);
      const files=JSON.parse(await zip.file("素材清单.json")!.async("string")).assets;
      if(collection!=="video"){
        expect(await zip.file("图文素材/贴图/001-贴图.png")!.async("string")).toBe("card-first");
        expect(await zip.file("图文素材/贴图/002-贴图.png")!.async("string")).toBe("card-last");
        expect(await zip.file("图文素材/图文/001-图文插图.png")!.async("string")).toBe("rich-first");
        expect(await zip.file("图文素材/图文/002-图文插图.png")!.async("string")).toBe("rich-first");
        expect(await zip.file("图文素材/图文/003-图文插图.png")!.async("string")).toBe("rich-last");
        expect(files.filter((x:any)=>x.category==="rich_article").map((x:any)=>[x.sequence,x.afterParagraph])).toEqual([[1,2],[2,5],[3,8]]);
        expect(files.find((x:any)=>x.id===ids.unplaced).path).toContain("未编排-");
      }
      if(collection!=="article"){
        expect(await zip.file("视频素材/语音/001-口播.wav")!.async("string")).toBe("voice-first");
        expect(await zip.file("视频素材/语音/002-口播.wav")!.async("string")).toBe("voice-second");
        expect(zip.file("视频素材/语音/字幕与时间轴/001-字幕.srt")).not.toBeNull();
        expect(zip.file("视频素材/语音/字幕与时间轴/001-时间轴.json")).not.toBeNull();
      }
    }
  } finally {repo.close();await rm(home,{recursive:true,force:true});}
});

test("export flattens media folders and uses clean role names with numeric duplicate suffixes", async () => {
  const home=await mkdtemp(path.join(tmpdir(),"studio-export-flat-")),repo=new StudioRepository(path.join(home,"db.sqlite")),artifacts=new StudioArtifacts(home,repo);
  try {
    repo.put("project","p",{title:"扁平导出"},0);
    for(const [key,role,format,mime,extension] of [
      ["cover1","cover","cover_portrait","image/png","png"], ["cover2","cover","cover_portrait","image/png","png"],
      ["cover3","cover","cover_landscape","image/jpeg","jpg"], ["movie","video","video_portrait","video/mp4","mp4"],
      ["body","article_delivery","","text/markdown","md"], ["custom","custom","","text/plain","txt"],
    ]) await artifacts.save({ownerType:"project",ownerId:"p",title:"GPT Image 2 测试",role:role!,format:format||undefined,mime:mime!,extension:extension!,bytes:Buffer.from(key!),sourceRevision:1});
    for(const collection of [undefined,"article","video"] as const){
      const zip=await JSZip.loadAsync((await exportProjectAssets(repo,artifacts,"p",collection)).bytes);
      const paths=Object.keys(zip.files).filter(x=>!zip.files[x]!.dir);
      expect(paths.every(x=>!/gpt/i.test(x))).toBe(true);
      expect(paths.some(x=>/\/(视频|封面|插图|音频)\//.test(x))).toBe(false);
      if(collection!=="article"){
        expect(zip.file("视频素材/竖版/封面.png")).not.toBeNull();
        expect(zip.file("视频素材/竖版/封面2.png")).not.toBeNull();
        expect(zip.file("视频素材/竖版/视频.mp4")).not.toBeNull();
      }
      if(collection!=="video"){
        expect(zip.file("图文素材/封面.png")).not.toBeNull();
        expect(zip.file("图文素材/封面2.png")).not.toBeNull();
        expect(zip.file("图文素材/公众号封面.jpg")).not.toBeNull();
        expect(zip.file("图文素材/正文.md")).not.toBeNull();
      }
      const manifest=JSON.parse(await zip.file("素材清单.json")!.async("string"));
      expect(manifest.assets).toHaveLength(collection==="video"?4:collection==="article"?5:9);
    }
  } finally {repo.close();await rm(home,{recursive:true,force:true});}
});


test("archive filename preserves the title and handles filesystem restrictions", () => {
  expect(assetArchiveFilename("AI：改变世界？/2026", "article")).toBe("AI：改变世界？_2026-图文素材.zip");
  expect(assetArchiveFilename('  A<>:"/\\|?*\n.  ', "video")).toBe("A__________-视频素材.zip");
  expect(assetArchiveFilename("CON.txt")).toBe("_CON.txt-素材.zip");
  expect(assetArchiveFilename("... ")).toBe("未命名作品-素材.zip");
  expect(new TextEncoder().encode(assetArchiveFilename("故事😀".repeat(200))).length).toBeLessThanOrEqual(220);
});
