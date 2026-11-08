import path from "node:path";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import JSZip from "jszip";
import { extractSourceArchive } from "./source-archive";

export const GO_TOOLCHAIN_VERSION = "1.26.1";
const checksums: Record<string, string> = {
  "darwin-amd64": "65773dab2f8cc4cd23d93ba6d0a805de150ca0b78378879292be0b903b8cdd08",
  "darwin-arm64": "353df43a7811ce284c8938b5f3c7df40b7bfb6f56cb165b150bc40b5e2dd541f",
  "linux-amd64": "031f088e5d955bab8657ede27ad4e3bc5b7c1ba281f05f245bcc304f327c987a",
  "linux-arm64": "a290581cfe4fe28ddd737dde3095f3dbeb7f2e4065cab4eae44dfc53b760c2f7",
  "windows-amd64": "9b68112c913f45b7aebbf13c036721264bbba7e03a642f8f7490c561eebd1ecc",
  "windows-arm64": "c17e09676be0faad3cbed1c81bb02f38fb73e2f93d048571cc13730fe23f2d5b",
};

/** Resolves a pinned official archive and executable for a supported host. */
export function goToolchainSpec(platform: string, arch: string) {
  const architecture = arch === "x64" ? "amd64" : arch;
  const os = platform === "win32" ? "windows" : platform;
  const checksum = checksums[`${os}-${architecture}`];
  if (!checksum) throw new Error(`暂无适用于 ${platform}/${arch} 的自动 Go 工具链。`);
  return {
    archiveName: `go${GO_TOOLCHAIN_VERSION}.${os}-${architecture}.${os === "windows" ? "zip" : "tar.gz"}`,
    executable: os === "windows" ? "go.exe" : "go",
    checksum,
  };
}

/** Installs a verified archive atomically; failed extraction preserves any existing installation. */
export async function installGoArchive(
  archive: string,
  root: string,
  executable: string,
  signal: AbortSignal,
): Promise<string> {
  const staging = path.join(root, `.go-staging-${randomUUID()}`);
  await mkdir(staging, { recursive: true });
  try {
    signal.throwIfAborted();
    if (archive.endsWith(".zip")) {
      const zip = await JSZip.loadAsync(await readFile(archive));
      for (const entry of Object.values(zip.files)) {
        signal.throwIfAborted();
        const original = entry.unsafeOriginalName ?? entry.name;
        const components = original.split("/");
        if (components.shift() !== "go" || components.some((part) => part === ".." || part.includes("\\") || part.includes(":")))
          throw new Error("Go 工具链归档包含无效路径。");
        const relative = components.join("/");
        if (!relative) continue;
        const target = path.join(staging, relative);
        if (entry.dir) await mkdir(target, { recursive: true });
        else {
          await mkdir(path.dirname(target), { recursive: true });
          await writeFile(target, await entry.async("nodebuffer"), { flag: "wx" });
        }
      }
    } else await extractSourceArchive(archive, staging, signal);
    signal.throwIfAborted();
    await readFile(path.join(staging, "bin", executable));
    await rename(staging, path.join(root, "go"));
    return path.join(root, "go", "bin", executable);
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}
