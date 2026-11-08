import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import JSZip from "jszip";
const projectId="97eb253b-3d88-41c2-be0e-4424be30605b",base=`http://127.0.0.1:8794/api/studio/projects/${projectId}`;
const detail=await(await fetch(`${base}/composition`)).json();
const layout=detail.layout?.data?.value;
assert(layout?.cards?.length && layout.richArticle?.length,"current composition required");
const expected={cards:layout.cards,rich_article:[...layout.richArticle].sort((a,b)=>a.afterParagraph-b.afterParagraph).map(x=>x.assetId)};
const evidence={at:new Date().toISOString(),projectId,exports:{}};
for(const collection of ["article","video","all"]){
  const response=await fetch(`${base}/assets/export${collection==="all"?"":`?collection=${collection}`}`);assert.equal(response.status,200);
  const zip=await JSZip.loadAsync(await response.arrayBuffer()),manifest=JSON.parse(await zip.file("素材清单.json").async("string"));
  const results={};
  for(const category of ["cards","rich_article","voice"]){
    if(collection==="article"&&category==="voice"||collection==="video"&&category!=="voice")continue;
    const entries=manifest.assets.filter(x=>x.category===category&&x.sequence);
    assert(entries.length>0);
    if(expected[category])assert.deepEqual(entries.map(x=>x.id),expected[category]);
    for(const item of entries){
      assert(item.path.split("/").at(-1).startsWith(`${String(item.sequence).padStart(3,"0")}-`));
      assert(zip.file(item.path));
      if(category==="voice")assert.equal(item.sequence,item.narration.sequence);
    }
    results[category]=entries.map(x=>({sequence:x.sequence,file:x.path.split("/").at(-1),afterParagraph:x.afterParagraph}));
  }
  evidence.exports[collection]=results;
}
await writeFile(new URL("../MATERIAL_ORDER_V86_LIVE.json",import.meta.url),JSON.stringify(evidence,null,2));
console.log(JSON.stringify(evidence,null,2));

