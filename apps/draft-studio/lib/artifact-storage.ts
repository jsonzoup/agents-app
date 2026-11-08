import { access, mkdir, realpath } from "node:fs/promises";
import path from "node:path";
import { WorkspaceDatabase } from "./workspace-database";
import { monthFolder } from "./storage-layout";

/** Stable file IDs keep URLs independent of their physical year/month location. */
export async function artifactPath(root: string, name: string, write = false): Promise<string> {
  if (!/^[a-z0-9][a-z0-9._-]*$/i.test(name) || name === "." || name === "..") throw new Error("素材文件名无效。");
  root = path.resolve(root);
  const collection = path.basename(root);
  if (!["media", "archive", "exports"].includes(collection)) throw new Error("素材目录无效。");
  await mkdir(root, { recursive: true });
  const databaseRoot = path.join(path.dirname(root), "db");
  await mkdir(databaseRoot, { recursive: true });
  const database = new WorkspaceDatabase(path.join(databaseRoot, "workspace.sqlite"));
  let relative: string | undefined;
  try {
    relative = database.artifactLocation(collection, name);
    if (!relative) {
      try { await access(path.join(root, name)); relative = name; }
      catch (error) { if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error; }
      if (relative || write) relative = database.registerArtifact(collection, name, relative ?? `${monthFolder()}/${name}`);
    }
  } finally { database.close(); }
  const target = path.resolve(root, relative ?? name);
  if (!target.startsWith(`${root}${path.sep}`)) throw new Error("素材路径超出数据目录。");
  // Do not follow a substituted archive subdirectory out of the data root.
  const actualRoot = await realpath(root);
  let ancestor = path.dirname(target);
  while (true) {
    try {
      const actualParent = await realpath(ancestor);
      if (actualParent !== actualRoot && !actualParent.startsWith(`${actualRoot}${path.sep}`)) throw new Error("素材目录链接超出数据目录。");
      break;
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
      if (ancestor === root) throw error;
      ancestor = path.dirname(ancestor);
    }
  }
  if (write) await mkdir(path.dirname(target), { recursive: true });
  try {
    const actualTarget = await realpath(target);
    if (!actualTarget.startsWith(`${actualRoot}${path.sep}`)) throw new Error("素材文件链接超出数据目录。");
  } catch (error) { if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error; }
  return target;
}
