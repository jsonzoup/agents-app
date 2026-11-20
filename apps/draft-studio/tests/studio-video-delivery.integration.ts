import {test,expect} from 'bun:test';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {voiceDelivery} from '../server/video-delivery';
import {videoBinary} from '../lib/studio/video-environment';
const exec=promisify(execFile);
// Opt in: actual local encoders, no providers, user Home or model calls.
test.skipIf(process.env.RUN_REAL_VIDEO_TEST!=='1')('nine PCM segments encode AAC once without accumulating priming or subtitle drift',async()=>{
 const work=await mkdtemp(path.join(tmpdir(),'studio-video-aac-regression-'));
 const command=async(binary:string,args:string[],cwd:string)=>{await exec(videoBinary(binary as 'ffmpeg'|'ffprobe'),args,{cwd,windowsHide:true,maxBuffer:2*1024*1024});};
 try{
  const movie=path.join(work,'source.mp4'),cover=path.join(work,'cover.png'),voice=path.join(work,'voice.wav');
  await command('ffmpeg',['-hide_banner','-loglevel','error','-y','-f','lavfi','-i','color=c=navy:s=90x160:r=30:d=9','-c:v','libx264','-pix_fmt','yuv420p',movie],work);
  await command('ffmpeg',['-hide_banner','-loglevel','error','-y','-i',movie,'-frames:v','1',cover],work);
  await command('ffmpeg',['-hide_banner','-loglevel','error','-y','-f','lavfi','-i','sine=frequency=440:sample_rate=24000:duration=0.2','-c:a','pcm_s16le',voice],work);
  const result=await voiceDelivery({movie,cover,work,scenes:Array.from({length:9},(_,i)=>({id:`s${i}`,narration:'声',duration:1})),command,onStage:async()=>{},preparedVoice:async()=>({file:voice,words:[{text:'声',begin_time:0,end_time:190,begin_index:0,end_index:1}],model:'local-fixture',voice:'sine',rate:1}),probe:async(file,output)=>{const {stdout}=await exec(videoBinary('ffprobe'),['-v','error','-show_streams','-show_format','-of','json',file],{windowsHide:true});await writeFile(output,stdout);}});
  const info=JSON.parse(await readFile(path.join(work,'delivery-probe.json'),'utf8'));
  expect(result.timings).toHaveLength(9);
  expect(Math.abs(Number(info.streams[0].duration)-result.duration)).toBeLessThan(.04);
  expect(Math.abs(Number(info.streams[1].duration)-result.duration)).toBeLessThan(.05);
  expect(result.commands.filter(args=>args.includes('aac'))).toHaveLength(1);
  // Each source second has a distinct color. Seeking across non-keyframe
  // boundaries must keep the intended scene, not repeat the first one.
  const colors=['red','lime','blue'];
  const colored=path.join(work,'colored.mp4');
  await command('ffmpeg',['-hide_banner','-loglevel','error','-y',...colors.flatMap(c=>['-f','lavfi','-i',`color=c=${c}:s=90x160:r=30:d=1`]),'-filter_complex','[0:v][1:v][2:v]concat=n=3:v=1:a=0[v]','-map','[v]','-c:v','libx264','-g','250','-sc_threshold','0','-pix_fmt','yuv420p',colored],work);
  const sought=await voiceDelivery({movie:colored,cover,work,scenes:colors.map((_,i)=>({id:`c${i}`,narration:'声',duration:1})),command,onStage:async()=>{},preparedVoice:async()=>({file:voice,words:[{text:'声',begin_time:0,end_time:190}],model:'local-fixture',voice:'sine',rate:1}),probe:async(file,output)=>{const {stdout}=await exec(videoBinary('ffprobe'),['-v','error','-show_streams','-show_format','-of','json',file],{windowsHide:true});await writeFile(output,stdout);}});
  for(const [index,timing] of sought.timings.entries()){
    const frame=path.join(work,`pixel-${index}.rgb`);
    await command('ffmpeg',['-hide_banner','-loglevel','error','-y','-ss',String(Number(timing.start)+.1),'-i',sought.movie,'-frames:v','1','-vf','scale=1:1','-pix_fmt','rgb24','-f','rawvideo',frame],work);
    const pixel=await readFile(frame);expect(pixel[index]).toBeGreaterThan(200);expect(pixel[(index+1)%3]).toBeLessThan(35);expect(pixel[(index+2)%3]).toBeLessThan(35);
  }
 }finally{if(path.dirname(work)!==tmpdir()||!path.basename(work).startsWith('studio-video-aac-regression-'))throw new Error('Unsafe temporary directory');await rm(work,{recursive:true,force:true});}
},120000);
