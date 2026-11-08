import assert from "node:assert/strict";
import {writeFile} from "node:fs/promises";
import {createHash} from "node:crypto";
import JSZip from "jszip";
const id="97eb253b-3d88-41c2-be0e-4424be30605b",base=`http://127.0.0.1:8794/api/studio/projects/${id}`;
const detail=await(await fetch(`${base}/composition`)).json(),layout=detail.layout.data.value;
const expected={cards:layout.cards,rich_article:[...layout.richArticle].sort((a,b)=>a.afterParagraph-b.afterParagraph).map(x=>x.assetId)};
const evidence={at:new Date().toISOString(),projectId:id,exports:{}};
for(const collection of ["article","video","all"]){
  const response=await fetch(`${base}/assets/export${collection==="all"?"":`?collection=${collection}`}`);assert.equal(response.status,200);
  const zip=await JSZip.loadAsync(await response.arrayBuffer()),manifest=JSON.parse(await zip.file("素材清单.json").async("string"));
  const files=Object.keys(zip.files).filter(x=>!zip.files[x].dir);
  assert(files.every(x=>!/gpt/i.test(x)));assert(files.every(x=>! /\/(插图|音频|视频|封面)\//.test(x)));
  for(const item of manifest.assets){
    const bytes=await zip.file(item.path).async("nodebuffer");assert.equal(bytes.length,item.bytes);assert.equal(createHash("sha256").update(bytes).digest("hex"),item.sha256);
    if(["cards","rich_article","voice"].includes(item.category)&&item.sequence)assert(item.path.split("/").at(-1).startsWith(`${String(item.sequence).padStart(3,"0")}-`));
  }
  if(collection!=="video"){
    assert(zip.file("图文素材/封面.png"));assert(zip.file("图文素材/封面2.png"));
    assert(zip.file("图文素材/贴图/001-贴图.png"));assert(zip.file("图文素材/图文/001-图文插图.png"));
    for(const category of ["cards","rich_article"])assert.deepEqual(manifest.assets.filter(x=>x.category===category&&x.sequence).map(x=>x.id),expected[category]);
  }
  if(collection!=="article"){
    assert(zip.file("视频素材/竖版/视频.mp4"));assert(zip.file("视频素材/竖版/封面.png"));assert(zip.file("视频素材/横版/封面.png"));assert(zip.file("视频素材/语音/001-口播.wav"));
  }
  evidence.exports[collection]={files:files.length,folders:[...new Set(manifest.assets.map(x=>x.type))],sample:files.filter(x=>!x.includes("检查画面")).slice(0,18),integrity:"all sizes and SHA-256 verified; sequence preserved"};
}
await writeFile(new URL("../EXPORT_FLAT_V87_LIVE.json",import.meta.url),JSON.stringify(evidence,null,2));
console.log(JSON.stringify(evidence,null,2));
