/** Isolated real Harness scene repair. Reads production, never writes its DB. */
import { mkdtemp, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import { StudioRepository } from '../lib/studio/repository';
import { StudioRuntime } from '../lib/studio/runtime';
import { StudioSettings } from '../lib/studio/settings';
import { StudioChatAdapter } from '../lib/studio/chat-adapter';
import { validateSceneCode, videoRuntimeInstructions } from '../lib/studio/video-contract';
import type {GenerateOptions} from '@deepseek-ai/dsh-llm';

const projectId=process.argv[2];if(!projectId)throw new Error('Project ID required');
const base='http://127.0.0.1:8794',source=await(await fetch(`${base}/api/studio/projects/${projectId}`)).json();
const script=source.sections.find((s:any)=>s.kind==='video_script').value;
const old=source.sections.find((s:any)=>s.kind==='scene').value;
const home=process.env.VIDEO_REPAIR_HOME??await mkdtemp(path.join(tmpdir(),'studio-video-code-repair-')),repo=new StudioRepository(path.join(home,'db.sqlite'));
const settings=await new StudioSettings(path.join(homedir(),'xhs-home')).snapshot();
let finalReady=!!process.env.VIDEO_REPAIR_HOME;
class CodeAdapter extends StudioChatAdapter {override stream(options:GenerateOptions){finalReady||=options.messages.some(m=>m.role==='tool'&&m.content.some(b=>b.type==='text'&&b.text.includes('<skill_content name="manimgl-best-practices">')));return super.stream({...options,maxTokens:16384});}}
const adapter=new CodeAdapter(()=>({baseURL:settings.chat.url,apiKey:settings.chat.apiKey,model:settings.chat.model,...(finalReady?{toolChoice:'scene_result_submit'}:{})}));
let saved=false;
const runtime=await StudioRuntime.create({home,repository:repo,adapter,provider:'openai-compatible',model:settings.chat.model,skillRoots:[path.resolve('harness/skills'),path.resolve('references'),path.resolve('references/upstream')],setup:async(ctx)=>{
  ctx.systemPrompt.section({name:'repair-contract',order:0,text:videoRuntimeInstructions+' 本任务仅修复场景源码，不生成正文、语音、图片，不审校。先实际加载draft-studio-video、draft-studio-manimgl-video、manimgl-best-practices。随后直接用scene_result_submit保存完整Python，不用其他执行工具。控制代码在300行以内，几何连续变形说明机制，短标签，底部2.5单位留字幕空间。不使用Text的width参数；设置宽度用set_width且不放大短字。禁止Manim CE的Create/animate，仅ShowCreation、Transform、FadeIn/FadeOut及方法动画。镜头不能移动。给每幕至少两个有意义运动阶段，不是整幕静止。各幕总时长必须精确匹配脚本，不改变口播。'});
  ctx.tools.register({name:'scene_result_submit',description:'Save the complete repaired Python ManimGL source.',parameters:z.toJSONSchema(z.object({sceneCode:z.string().min(100).max(50000)})) as any,output:{schema:{type:'object',properties:{saved:{type:'boolean'}},required:['saved']},render:(_args,value)=>[{type:'text',text:JSON.stringify(value)}]},execute:async(raw)=>{const {sceneCode}=z.object({sceneCode:z.string()}).parse(raw);validateSceneCode(sceneCode,script.data.scenes.map((s:any)=>s.id));await writeFile(path.join(home,'repaired-scene.py'),sceneCode);saved=true;return {saved:true};}});
}});
try{
 const c=repo.conversation('project','isolated-code-repair');
 runtime.ctx.on('session/event',(_s,event)=>{if(saved&&event.type==='step/end')void runtime.get(c).then(h=>h.agent.cancel({kind:'user'}));});
 const handle=await runtime.get(c);const timer=setTimeout(()=>void handle.agent.cancel({kind:'user'}),9*60000);
 await runtime.prompt(c,`为已有作品提交竖版Python动画源码。停止推敲，不再研究API，按明确契约直接实现。已实测接口：self.camera.frame.set_shape(8,128/9)，Text(text,font="Noto Sans CJK SC",font_size=36)，ShowCreation、Transform、FadeIn/FadeOut、self.play(ApplyMethod(mob.shift,RIGHT),run_time=2)。禁止self.play(mob.shift,RIGHT)旧方法；方法动画必须ApplyMethod包装。每幕单独绘制内容相关机制动画，字幕底部留空。self.mark_scene逐字写出每幕ID，不用动态循环标记。最多180行，直接scene_result_submit。标题：${source.project.data.title}。既有口播与时长（不可更改）：${JSON.stringify(script.data.scenes)}`);
 await(await runtime.get(c)).agent.whenIdle();
 clearTimeout(timer);
 const usage=repo.usage(c.ownerId);await writeFile(path.join(home,'verification.json'),JSON.stringify({saved,projectId,sourceRevision:source.project.revision,sceneRevision:old.revision,usage},null,2));
 console.log(JSON.stringify({home,saved,usage}));if(!saved)throw new Error('Harness did not save repaired scene');
}finally{await runtime.close();repo.close();}
