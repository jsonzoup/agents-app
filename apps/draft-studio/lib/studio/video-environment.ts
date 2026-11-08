import { existsSync } from 'node:fs';
import path from 'node:path';

export function videoBinary(name: 'ffmpeg' | 'ffprobe') {
  const configured=process.env[name==='ffmpeg'?'FFMPEG_BIN':'FFPROBE_BIN'];
  if(configured)return configured;
  const local=path.join(process.cwd(),'.local','video-tools',name+(process.platform==='win32'?'.exe':''));
  return existsSync(local)?local:name;
}
export function captionFont() {
  if(process.env.DRAFT_STUDIO_CAPTION_FONT)return {file:process.env.DRAFT_STUDIO_CAPTION_FONT,name:process.env.DRAFT_STUDIO_CAPTION_FONT_NAME??''};
  if(process.platform==='win32'){
    const file=path.join(process.env.WINDIR??'C:\\Windows','Fonts','msyh.ttc');
    if(existsSync(file))return {file,name:'Microsoft YaHei'};
  }
  return {file:'',name:''};
}
