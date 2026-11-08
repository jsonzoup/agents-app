import os from "node:os";
import path from "node:path";

export const home = path.resolve(process.env.DRAFT_STUDIO_HOME?.trim() || path.join(os.homedir(), "xhs-home"));
export const workspaceDatabasePath = path.join(home, "db", "workspace.sqlite");

export function monthFolder(date = new Date()): string {
  if (!Number.isFinite(date.getTime())) throw new Error("归档日期无效。");
  return `${date.getUTCFullYear()}/${String(date.getUTCMonth() + 1).padStart(2, "0")}`;
}
