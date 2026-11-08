import {z} from "zod";
import sharp from "sharp";
import {readFile,writeFile} from "node:fs/promises";
import path from "node:path";
import {StudioError} from "./repository";
import {digest} from "./domain";
import type {VoiceWord} from '../../server/video-voice';

const text=(max:number)=>z.string().trim().min(1).refine(v=>Array.from(v).length<=max,`画面文字最多${max}字`).refine(v=>!/[\x00-\x1f]/.test(v),"画面文字不能含控制字符");
export const storyboardSchema=z.object({scenes:z.array(z.object({
  id:z.string().regex(/^[a-zA-Z0-9-]+$/),layout:z.enum(["contrast","steps","evidence","takeaway"]),
  headline:text(22),kicker:text(12).optional(),
  items:z.array(z.object({label:text(14),detail:text(42).optional(),cue:text(30).optional()}).strict()).min(2).max(4),
  source:text(60).optional(),
}).strict()).min(2).max(12)}).strict();
export type Storyboard=z.infer<typeof storyboardSchema>;
export function validateStoryboard(value:unknown,ids:string[]) {
  const board=storyboardSchema.parse(value);
  if(JSON.stringify(board.scenes.map(s=>s.id))!==JSON.stringify(ids))throw new StudioError("STORYBOARD_SCENES","结构化分镜的场景ID与顺序必须和已保存口播一致，不修改口播或重做语音。",422);
  return board;
}
const escape=(v:string)=>v.replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;").replaceAll('"',"&quot;").replaceAll("'","&apos;");
const wrap=(v:string,n:number)=>{const chars=Array.from(v);return Array.from({length:Math.ceil(chars.length/n)},(_,i)=>chars.slice(i*n,(i+1)*n).join(""));};
/** Match optional verbatim narration anchors to real word timestamps. Missing
 * anchors fall back to even pacing; they never alter speech or invent timings. */
export function storyboardBeatStarts(scene:Storyboard['scenes'][number],duration:number,words:VoiceWord[]=[]) {
  const normalize=(value:string)=>value.replace(/[^\p{L}\p{N}]/gu,'');
  const text=words.map(w=>normalize(w.text)).join(''),positions:number[]=[];let chars=0;
  for(const word of words){positions.push(chars);chars+=normalize(word.text).length;}
  const starts=[0];
  for(let i=1;i<scene.items.length;i++) {
    const cue=normalize(scene.items[i].cue??''),offset=cue?text.indexOf(cue):-1;
    const index=offset>=0?positions.findLastIndex(p=>p<=offset):-1;
    const candidate=index>=0?words[index].begin_time/1000:duration*i/scene.items.length;
    starts.push(candidate);
  }
  return starts.every((s,i)=>Number.isFinite(s)&&s>=0&&s<duration&&(!i||s-starts[i-1]>=.5))?starts:scene.items.map((_,i)=>duration*i/scene.items.length);
}
/** Closed, escaped SVG vocabulary. No remote assets, scripts, paths or model code. */
export function storyboardFrame(scene:Storyboard["scenes"][number],active:number,geometry:{width:number;height:number},sequence:number,total:number) {
  const portrait=geometry.height>geometry.width,w=portrait?720:1280,h=portrait?1280:720;
  const margin=portrait?60:80,titleY=portrait?205:140,start=portrait?345:220;
  const cardH=portrait?156:70,gap=portrait?28:12;
  const lines=(value:string,x:number,y:number,size:number,color:string,max:number)=>wrap(value,max).map((line,i)=>`<text x="${x}" y="${y+i*size*1.35}" font-size="${size}" fill="${color}">${escape(line)}</text>`).join("");
  const comparison=scene.layout==='contrast'&&scene.items.length===2;
  const cards=scene.items.map((item,i)=>{
    const selected=i===active,visible=i<=active,width=comparison?(w-margin*2-32)/2:w-margin*2;
    const x=comparison?margin+i*(width+32):margin,y=comparison?start+30:start+i*(cardH+gap),height=comparison?(portrait?350:240):cardH;
    const color=selected?"#68E1C5":visible?"#EFF4F1":"#8D9E99";
    const step=scene.layout==="steps";
    const prefix=step?`${i+1}  `:scene.layout==='contrast'?`${String.fromCharCode(65+i)}  `:'';
    return `<g opacity="${visible?1:.45}"><rect x="${x}" y="${y}" width="${width}" height="${height}" rx="18" fill="${selected?"#153D37":"#182B29"}" stroke="${selected?"#68E1C5":"#334743"}" stroke-width="2"/>${lines(prefix+item.label,x+24,y+(portrait?45:29),portrait?28:24,color,comparison&&portrait?7:22)}${item.detail?lines(item.detail,x+24,y+(comparison?(portrait?155:100):(portrait?88:56)),portrait?22:18,visible?"#C7D6D0":"#8D9E99",comparison?(portrait?9:26):(portrait?22:54)):""}${step&&i<scene.items.length-1?`<path d="M ${w/2} ${y+cardH+3} v ${gap-6}" stroke="#68E1C5" stroke-width="3"/>`:""}</g>`;
  }).join("");
  const focus=(scene.layout==='takeaway'||scene.layout==='evidence')?`<rect x="${margin}" y="${portrait?titleY+110:titleY+20}" width="${w-margin*2}" height="${portrait?130:75}" rx="18" fill="#1F5146"/>${lines(scene.items[active].label,margin+24,portrait?titleY+165:titleY+67,portrait?38:30,'#96F5CE',portrait?14:25)}`:'';
  // Evidence and takeaways use a focal statement plus a compact index, leaving
  // room for the voice rather than repeating the article on screen.
  const content=focus?`${focus}${scene.items.map((item,i)=>`<circle cx="${margin+10}" cy="${start+(portrait?220:80)+i*(portrait?105:55)}" r="5" fill="${i===active?'#68E1C5':'#526B60'}"/>${lines(item.detail??item.label,margin+32,start+(portrait?227:87)+i*(portrait?105:55),portrait?23:20,i===active?'#F4F4ED':'#9CB4AA',portrait?24:55)}`).join('')}`:cards;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${geometry.width}" height="${geometry.height}" viewBox="0 0 ${w} ${h}"><defs><linearGradient id="bg" x2="1" y2="1"><stop stop-color="#0B191B"/><stop offset="1" stop-color="#142D28"/></linearGradient></defs><rect width="${w}" height="${h}" fill="url(#bg)"/><path d="M ${w-50} 0 V ${h-100}" stroke="#36554B" stroke-width="1"/><g font-family="Microsoft YaHei,Noto Sans CJK SC,sans-serif"><text x="${margin}" y="${portrait?110:72}" fill="#68E1C5" font-size="20" letter-spacing="2">${escape(scene.kicker??`${String(sequence).padStart(2,"0")} / ${String(total).padStart(2,"0")}`)}</text>${lines(scene.headline,margin,titleY,portrait?42:38,"#F4F4ED",portrait?12:28)}${content}${scene.source?lines(scene.source,margin,h-(portrait?210:160),16,"#9CB4AA",portrait?34:70):""}<rect x="${margin}" y="${h-(portrait?175:140)}" width="${(w-margin*2)*(active+1)/scene.items.length}" height="4" rx="2" fill="#68E1C5"/></g></svg>`;
}

/** Resume verified scenes; a changed board never reuses an unrelated clip. */
export async function renderStoryboard(input:{board:Storyboard;scenes:{id:string;duration:number}[];geometry:{width:number;height:number};work:string;command:(binary:string,args:string[],cwd:string,timeout?:number)=>Promise<unknown>;checkpoint:(value:unknown)=>void;signal:AbortSignal}) {
  const {work,command,geometry}=input,board=validateStoryboard(input.board,input.scenes.map(s=>s.id));
  const clips:string[]=[],boundaries:{id:string;time:number}[]=[];let time=0;
  for(const [i,scene] of board.scenes.entries()) {
    input.signal.throwIfAborted();const duration=input.scenes[i].duration;
    boundaries.push({id:scene.id,time});time+=duration;
    let words:VoiceWord[]=[];try{words=JSON.parse(await readFile(path.join(work,`voice-${i}.json`),'utf8')).words;}catch{}
    const starts=storyboardBeatStarts(scene,duration,words);
    const stem=`board-${i}`,clip=`${stem}.mp4`,hash=digest({scene,duration,geometry,starts,renderer:"storyboard-v3"});
    let reused=false;
    try{const saved=JSON.parse(await readFile(path.join(work,`${stem}.json`),"utf8"));reused=saved.inputHash===hash&&saved.outputHash===digest(await readFile(path.join(work,clip)));}catch{}
    if(!reused) {
      const list:string[]=[];
      for(let beat=0;beat<scene.items.length;beat++) {
        const file=`${stem}-${beat}.png`;
        await sharp(Buffer.from(storyboardFrame(scene,beat,geometry,i+1,board.scenes.length))).png().toFile(path.join(work,file));
        list.push(`file '${file}'`,`duration ${(starts[beat+1]??duration)-starts[beat]}`);
      }
      list.push(`file '${stem}-${scene.items.length-1}.png'`);
      await writeFile(path.join(work,`${stem}.txt`),list.join("\n"));
      await command("ffmpeg",["-hide_banner","-loglevel","error","-y","-f","concat","-safe","1","-i",path.join(work,`${stem}.txt`),"-vf",`fps=30,zoompan=z='1+0.012*mod(on,180)/180':x='iw/2-iw/zoom/2':y='ih/2-ih/zoom/2':d=1:s=${geometry.width}x${geometry.height}:fps=30,setsar=1`,"-t",String(duration),"-an","-c:v","libx264","-threads","2","-preset","veryfast","-crf","20","-pix_fmt","yuv420p",path.join(work,clip)],work,120000);
      await writeFile(path.join(work,`${stem}.json`),JSON.stringify({inputHash:hash,outputHash:digest(await readFile(path.join(work,clip)))}));
    }
    clips.push(`file '${clip}'`);input.checkpoint({stage:"storyboard",completedScenes:i+1,totalScenes:board.scenes.length,reused});
  }
  boundaries.push({id:"__end__",time});
  await writeFile(path.join(work,"board-clips.txt"),clips.join("\n"));
  await command("ffmpeg",["-hide_banner","-loglevel","error","-y","-f","concat","-safe","1","-i",path.join(work,"board-clips.txt"),"-c:v","copy","-an",path.join(work,"silent.mp4")],work,120000);
  await writeFile(path.join(work,"boundaries.jsonl"),boundaries.map(b=>JSON.stringify(b)).join("\n"));
  await writeFile(path.join(work,"storyboard.json"),JSON.stringify(board,null,2));
}

export const videoDirectionInstructions="视频优先用scene_save.value={orientation,renderer:'storyboard',storyboard:{scenes:[{id,layout:'contrast|steps|evidence|takeaway',headline:'不超过22字',kicker:'可选12字',items:[{label:'14字内',detail:'可选42字内',cue:'可选口播逐字短语用于同步重点'}],source:'可选来源与事实边界60字内'}]}}。每幕2—4项，顺序与video_script一致，由应用生成可执行画面，不写代码、不新增绘图模型调用。默认45—90秒、4—6幕；主题确需更长才延长，最长150秒。开头3秒给具体处境或有依据的反差及观看价值，不用问候、品牌片头、无依据的夸张悬念。每幕只推进一个问题：冲突→关键证据/对比→机制→可用判断，结尾回扣；口播自然短句，字幕不塞全文，每3—6秒推进一个视觉重点，比较不暗示无依据的量级。引用用原研究证据，事实与推论分开。冻结口播后各幕TTS和同方向封面尽早并行，不等待无关贴图/插图全部完成；不逐句提交TTS、不反复改正文导致素材失效。先video_prepare检查，缺哪项只补哪项；所有素材就绪再一次提交渲染。storyboard是稳定的信息图动效路径；确需连续空间/复杂机制动画时保留renderer:'manimgl'及sceneCode路径，不自动替换用户已有设计。";
