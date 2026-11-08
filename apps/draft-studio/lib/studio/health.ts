import { spawn } from "node:child_process";
import { existsSync } from 'node:fs';
import { videoBinary, captionFont } from './video-environment';

type Dependency = { name: string; available: boolean; checkedAt: string; reason?: string };
// Fixed read-only probes only. No package installation, container start/pull,
// generated code, provider credential or user directory enters a probe.
function probe(name: string, command: string, args: string[]): Promise<Dependency> {
  const checkedAt = new Date().toISOString();
  return new Promise(resolve => {
    let settled = false;
    const child = spawn(command, args, { windowsHide: true, stdio: "ignore", env: { NODE_ENV: process.env.NODE_ENV, ...Object.fromEntries(Object.entries(process.env).filter(([key]) => /^(PATH|PATHEXT|SYSTEMROOT|WINDIR|TEMP|TMP|DOCKER_HOST|DOCKER_CONTEXT)$/i.test(key))) } });
    const done = (available: boolean) => { if (settled) return; settled = true; clearTimeout(timer); resolve({ name, available, checkedAt, ...(!available ? { reason: "未检测到可用依赖或进程未正常响应。" } : {}) }); };
    const timer = setTimeout(() => { child.kill(); done(false); }, 3000); timer.unref();
    child.on("error", () => done(false)); child.on("exit", code => done(code === 0));
  });
}
const caches = new Map<string,{ expires: number; result: Promise<Dependency[]> }>();
export function dependencyHealth(renderer:'manimgl'|'storyboard'='manimgl') {
  let cached=caches.get(renderer);
  if (!cached || cached.expires < Date.now()) {cached = { expires: Date.now() + 30000, result: Promise.all([
    probe("ffmpeg", videoBinary('ffmpeg'), ["-version"]), probe("ffprobe", videoBinary('ffprobe'), ["-version"]),
    ...(renderer==='storyboard'?[]:process.platform === "darwin" && !process.env.MANIMGL_CONTAINER_IMAGE ? [probe("manimgl", process.env.MANIMGL_BIN ?? "manimgl", ["--version"])] : [probe("docker", "docker", ["info", "--format", "{{.ServerVersion}}"])]),
    ...(renderer!=='storyboard'&&process.env.MANIMGL_CONTAINER_IMAGE && /^(?:[\w./:@-]+@)?sha256:[a-f0-9]{64}$/.test(process.env.MANIMGL_CONTAINER_IMAGE) ? [probe("render-image", "docker", ["image", "inspect", process.env.MANIMGL_CONTAINER_IMAGE])] : []),
    Promise.resolve({name:'caption-font',available:!!captionFont().file && existsSync(captionFont().file) && !!captionFont().name,checkedAt:new Date().toISOString(),reason:'需要可用的中文字体文件及准确字体名。'}),
    ...(renderer!=='storyboard'&&(process.platform!=='darwin'||process.env.MANIMGL_CONTAINER_IMAGE)&&!/^(?:[\w./:@-]+@)?sha256:[a-f0-9]{64}$/.test(process.env.MANIMGL_CONTAINER_IMAGE??'')?[Promise.resolve({name:'render-image',available:false,checkedAt:new Date().toISOString(),reason:'未配置有效的固定摘要ManimGL隔离镜像。'})]:[]),
  ]) };caches.set(renderer,cached);}
  return cached.result;
}
