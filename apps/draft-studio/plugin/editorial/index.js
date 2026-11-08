import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
export const name='draft-studio-editorial-v2';
export const inject=['skills','systemPrompt'];
export function apply(ctx){
 const url=new URL('./skills/draft-studio-editorial-v2/',import.meta.url);
 const workflowUrl=new URL('./skills/draft-studio-workflow-v3/',import.meta.url);
 const workflowRaw=readFileSync(new URL('SKILL.md',workflowUrl),'utf8');
 ctx.effect(()=>ctx.skills.register({name:'draft-studio-workflow-v3',description:'新版执行契约、阶段成果、审校复检与媒体计划',source:'bundled',content:workflowRaw.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/,''),resourceBase:{kind:'directory',path:fileURLToPath(workflowUrl)}}));
 const raw=readFileSync(new URL('SKILL.md',url),'utf8');
 const body=raw.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/,'');
 ctx.effect(()=>ctx.skills.register({name,description:'新版研究交接、文章判断、标题兑现、情绪依据、视频叙事与真实反馈',source:'bundled',content:body,resourceBase:{kind:'directory',path:fileURLToPath(url)}}));
 ctx.effect(()=>ctx.systemPrompt.section({name:'editorial-v2-required',order:22,text:'执行契约为 workflow-v3，实际加载 draft-studio-workflow-v3。旧 research_save/image_generate_submit/voice_generate_submit 已退役，按真实工具 schema 执行，阶段成果可查看校验。研究与创作实际加载 draft-studio-editorial-v2，读取 references/contracts.md 与相关方法。旧稿和旧卡仅为历史，不自动视为新版通过。事实可追溯，标题兑现，情绪来自真实处境；平静有效，不虚构亲历或读者数据。Draft Studio工具与数据校验由应用提供，通用Harness须配套接入这些工具，不能伪造保存或检查。'}));
}
