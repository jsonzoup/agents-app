import {test,expect} from 'bun:test';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {StudioSettings} from '../lib/studio/settings';
import {defaultTextModel,textModelPresets} from '../lib/studio/text-models';

test('provider keys survive switching, process restart, blank saves and explicit deletion stays local to its endpoint',async()=>{
 const home=await mkdtemp(path.join(tmpdir(),'studio-credential-bank-'));
 try{
  let settings=new StudioSettings(home);
  const glm={model:defaultTextModel.model,url:defaultTextModel.url},deepseek={model:textModelPresets.deepseek.model,url:textModelPresets.deepseek.url};
  await settings.save({chat:{...glm,apiKey:'glm-fixture'}});
  await settings.save({chat:{...deepseek,apiKey:'deepseek-fixture'}});
  settings=new StudioSettings(home);
  await settings.save({chat:glm});expect((await settings.snapshot()).chat.apiKey).toBe('glm-fixture');
  await settings.save({chat:{...glm,model:'glm-next',apiKey:''}});expect((await settings.snapshot()).chat.apiKey).toBe('glm-fixture');
  const publicSettings=JSON.stringify(await settings.public());expect(publicSettings).not.toContain('glm-fixture');expect(publicSettings).not.toContain('deepseek-fixture');
  await settings.save({chat:{...glm,clearKey:true}});
  await settings.save({chat:deepseek});expect((await settings.snapshot()).chat.apiKey).toBe('deepseek-fixture');
  await settings.save({chat:glm});expect((await settings.snapshot()).chat.apiKey).toBe('');
  await settings.save({chat:{model:'unrelated',url:'https://unrelated.example/v1'}});expect((await settings.snapshot()).chat.apiKey).toBe('');
  expect(defaultTextModel.model).toBe('glm-5.3-flash');
 }finally{await rm(home,{recursive:true,force:true});}
});
