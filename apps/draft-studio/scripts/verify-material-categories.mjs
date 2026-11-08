import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import JSZip from "jszip";

const base="http://127.0.0.1:8794/api/studio", projectId="97eb253b-3d88-41c2-be0e-4424be30605b";
const categories=["cards","rich_article","article_covers","article_files","voice","voice_files","landscape_video","landscape_cover","landscape_files","landscape_frames","portrait_video","portrait_cover","portrait_files","portrait_frames","video_other"];
const evidence={at:new Date().toISOString(),projectId,categories:{},exports:{},browser:"unavailable: local browser use disabled in Work settings"};
for(const category of categories){
  const response=await fetch(`${base}/projects/${projectId}/assets?category=${category}&scope=current&limit=100`);
  assert.equal(response.status,200);const page=await response.json();
  assert(page.items.every(x=>x.data.categories.includes(category)));
  if(["cards","rich_article","article_covers"].includes(category)) assert(page.items.every(x=>!x.data.role.startsWith("frame-")&&!x.data.mime.startsWith("audio/")));
  evidence.categories[category]={total:page.total,returned:page.items.length};
}
assert(evidence.categories.cards.total>0);assert(evidence.categories.rich_article.total>0);assert(evidence.categories.portrait_video.total>0);
for(const collection of ["article","video","all"]){
  const response=await fetch(`${base}/projects/${projectId}/assets/export${collection==="all"?"":`?collection=${collection}`}`);
  assert.equal(response.status,200);const zip=await JSZip.loadAsync(await response.arrayBuffer());
  const manifest=JSON.parse(await zip.file("素材清单.json").async("string"));
  const folders={};for(const item of manifest.assets){
    if(collection!=="all")assert(item.path.startsWith(collection==="article"?"图文素材/":"视频素材/"));
    const bytes=await zip.file(item.path).async("nodebuffer");assert.equal(bytes.length,item.bytes);assert.equal(createHash("sha256").update(bytes).digest("hex"),item.sha256);
    folders[item.type]=(folders[item.type]??0)+1;
  }
  evidence.exports[collection]={files:manifest.assets.length,folders,integrity:"all sizes and SHA-256 verified"};
}
await writeFile(new URL("../MATERIAL_CATEGORIES_V85_LIVE.json",import.meta.url),JSON.stringify(evidence,null,2));
console.log(JSON.stringify(evidence,null,2));
