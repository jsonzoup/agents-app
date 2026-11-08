import path from "node:path";
import { lstat, realpath, readlink, writeFile } from "node:fs/promises";

export type RenderInvocation = { command: string; args: string[]; backend: "seatbelt" | "container" };
/** Build a closed rendering invocation. Generated code gets one writable mount,
 * no network, no host home and no provider environment. Image must exist locally. */
export function containerRenderInvocation(work: string, args: string[], image: string): RenderInvocation {
  if (!/^(?:[a-zA-Z0-9][a-zA-Z0-9._/:@-]*@)?sha256:[a-f0-9]{64}$/.test(image)) throw new Error("请设置固定摘要的 MANIMGL_CONTAINER_IMAGE，格式为 image@sha256:…或本地镜像 sha256:…。");
  if (!path.isAbsolute(work) || /[\r\n,]/.test(work)) throw new Error("渲染工作目录无效。");
  const hostWork = path.resolve(work), prefix = hostWork + path.sep;
  const mapped = args.map(value => {
    if (!path.isAbsolute(value)) return value;
    const resolved = path.resolve(value);
    if (resolved !== hostWork && !resolved.startsWith(prefix)) throw new Error("渲染参数不能引用工作目录之外的路径。");
    return "/work" + (resolved === hostWork ? "" : "/" + path.relative(hostWork, resolved).split(path.sep).join("/"));
  });
  // xvfb-run waits for SIGUSR1 from its X server. As PID 1 its shell can
  // swallow that signal and hang before Python starts; Docker's init forwards
  // it correctly and also reaps renderer/encoder children.
  return { backend: "container", command: "docker", args: ["run", "--init", "--rm", "--pull=never", "--network=none", "--read-only", "--cap-drop=ALL", "--security-opt=no-new-privileges", "--pids-limit=128", "--memory=2g", "--cpus=2", "--user=65534:65534", "--ipc=none", "--mount", `type=bind,source=${hostWork},target=/work`, "--tmpfs", "/tmp:rw,noexec,nosuid,size=256m", "--workdir=/work", "--env=HOME=/tmp", "--env=XDG_CACHE_HOME=/tmp/cache", "--env=MPLCONFIGDIR=/tmp/matplotlib", "--env=PYTHONDONTWRITEBYTECODE=1", "--env=OPENBLAS_NUM_THREADS=2", "--env=OMP_NUM_THREADS=2", "--env=LP_NUM_THREADS=2", "--env=LIBGL_ALWAYS_SOFTWARE=1", "--entrypoint=manimgl", image, ...mapped] };
}
export async function renderInvocation(binary: string, args: string[], work: string): Promise<RenderInvocation> {
  const realWork = await realpath(work);
  if (!(await lstat(realWork)).isDirectory()) throw new Error("渲染工作目录不存在。");
  if (process.platform !== "darwin" || process.env.MANIMGL_CONTAINER_IMAGE) {
    if (!process.env.MANIMGL_CONTAINER_IMAGE) throw new Error("此平台需要 Docker 隔离渲染。请配置本机已有、固定摘要的 MANIMGL_CONTAINER_IMAGE；不会无隔离执行生成代码。");
    return containerRenderInvocation(realWork, args, process.env.MANIMGL_CONTAINER_IMAGE);
  }
  const realBin = await realpath(binary), pythonPath = path.join(path.dirname(binary), "python"), python = await realpath(pythonPath);
  const pythonLink = (await lstat(pythonPath)).isSymbolicLink() ? path.resolve(path.dirname(pythonPath), await readlink(pythonPath)) : python;
  const quote = (value: string) => JSON.stringify(value);
  const policy = `(version 1)(allow default)(deny network*)(deny signal)(deny file-write*)(deny file-read* (subpath "/Users") (subpath "/private/var") (subpath "/Volumes"))(allow file-read* (subpath ${quote(realWork)}) (subpath ${quote(path.resolve(path.dirname(realBin), ".."))}) (subpath ${quote(path.resolve(path.dirname(python), ".."))}) (subpath ${quote(path.resolve(path.dirname(pythonLink), ".."))}) (subpath "/System/Library/Fonts") (subpath "/Library/Fonts"))(allow file-read-metadata)(allow file-write* (subpath ${quote(realWork)}) (literal "/dev/null"))`;
  const file = path.join(realWork, "render.sb"); await writeFile(file, policy);
  return { backend: "seatbelt", command: "/usr/bin/sandbox-exec", args: ["-f", file, binary, ...args] };
}
