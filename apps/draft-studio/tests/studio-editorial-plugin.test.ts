import {test,expect} from 'bun:test';
import {readFile} from 'node:fs/promises';
import {StudioRuntime} from '../lib/studio/runtime';
import {StudioRepository} from '../lib/studio/repository';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {LlmAdapter,type GenerateOptions,type StreamChunk} from '@deepseek-ai/dsh-llm';
class Quiet extends LlmAdapter{async *stream(_o:GenerateOptions):AsyncIterable<StreamChunk>{yield{type:'finish',reason:{kind:'stop'}};}}
test('packaged Host plugin registers and disposes a real native skill and complete resource base',async()=>{
 const home=await mkdtemp(path.join(tmpdir(),'editorial-plugin-')),repo=new StudioRepository(path.join(home,'db.sqlite'));const runtime=await StudioRuntime.create({home,repository:repo,adapter:new Quiet(),provider:'fixture',model:'fixture',skillRoots:[]});
 try{
  const raw=await readFile('plugin/editorial/package.json','utf8');const manifest=JSON.parse(raw.replace(/^\uFEFF/,''));expect(manifest.dsh.bundle.patch).toBe('./cordis.patch.yml');
  // Resolve skills from package staging layout, exactly as npm packing will ship it.
  const skill=await readFile('harness/skills/draft-studio-editorial-v2/SKILL.md','utf8');expect(skill).toContain('emotionalMovement');
  // Source directory uses the same bundled files; script verifies packed allowlist separately.
  const {cp,mkdir}=await import('node:fs/promises');const stage=path.join(home,'package');await cp('plugin/editorial',stage,{recursive:true});await mkdir(path.join(stage,'skills'),{recursive:true});await cp('harness/skills/draft-studio-editorial-v2',path.join(stage,'skills/draft-studio-editorial-v2'),{recursive:true});
  await cp('harness/skills/draft-studio-workflow-v3',path.join(stage,'skills/draft-studio-workflow-v3'),{recursive:true});
  const {pathToFileURL}=await import('node:url');const packed=await import(pathToFileURL(path.join(stage,'index.js')).href);const fiber=await runtime.ctx.plugin(packed);
  expect(await runtime.ctx.skills.get('draft-studio-workflow-v3')).toBeDefined();
  const definition=await runtime.ctx.skills.get('draft-studio-editorial-v2');expect(definition?.content).toContain('不虚构');expect(definition?.resourceBase).toMatchObject({kind:'directory'});
  await fiber.dispose();expect(await runtime.ctx.skills.get('draft-studio-editorial-v2')).toBeUndefined();
 }finally{await runtime.close();repo.close();await rm(home,{recursive:true,force:true});}
});
