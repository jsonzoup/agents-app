import { mkdir, readFile, realpath, stat, open, link, unlink } from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { digest } from "./domain";
import { StudioRepository, StudioError, type OwnerType } from "./repository";

export type StudioAsset = { title: string; ownerId: string; ownerType: OwnerType; relativePath: string; sha256: string; bytes: number; mime: string; role: string; sourceRevision?: number; stale: boolean; width?: number; height?: number; format?: string };
export class StudioArtifacts {
  constructor(readonly home: string, readonly repo: StudioRepository) {}
  async save(input: { ownerId: string; ownerType: OwnerType; bytes: Uint8Array; extension: string; mime: string; role: string; title: string; sourceRevision?: number; width?: number; height?: number; format?: string; area?: "archive" | "media" | "exports"; idempotencyKey?: string }, date = new Date()) {
    if (!/^[a-z0-9]{1,10}$/.test(input.extension) || !Number.isFinite(date.getTime())) throw new StudioError("BAD_ARTIFACT", "素材格式或日期无效。", 422);
    const hash = digest(Buffer.from(input.bytes));
    const id = input.idempotencyKey ? digest({ ownerType: input.ownerType, ownerId: input.ownerId, key: input.idempotencyKey }) : randomUUID();
    const existing = this.repo.get<StudioAsset>("asset", id);
    if (existing) {
      if (existing.data.sha256 !== hash || existing.data.role !== input.role || existing.data.sourceRevision !== input.sourceRevision) throw new StudioError("ARTIFACT_CONFLICT", "同一素材幂等键不能用于不同内容或版本。");
      await this.read(id); return existing;
    }
    const month = `${date.getUTCFullYear()}/${String(date.getUTCMonth() + 1).padStart(2, "0")}`;
    const planned = this.repo.transaction(() => {
      const old = this.repo.get<{ relativePath: string; hash: string }>("asset_plan", id);
      if (old) { if (old.data.hash !== hash) throw new StudioError("ARTIFACT_CONFLICT", "素材写入计划与内容不符。"); return old; }
      return this.repo.put("asset_plan", id, { relativePath: `${input.area ?? "media"}/${month}/${id}.${input.extension}`, hash }, 0);
    });
    const relativePath = planned.data.relativePath, file = path.join(this.home, relativePath);
    await mkdir(path.dirname(file), { recursive: true });
    const parent = await realpath(path.dirname(file)), root = await realpath(this.home);
    if (!parent.startsWith(root + path.sep)) throw new StudioError("INVALID_PATH", "素材目录链接超出应用 Home。", 422);
    const temporary = `${file}.${randomUUID()}.tmp`, writer = await open(temporary, "wx", 0o600);
    try {
      try { await writer.writeFile(input.bytes); await writer.sync(); } finally { await writer.close(); }
      // Publishing a hard link is atomic and refuses replacement. Concurrent
      // readers see complete bytes; a second writer can verify the winner.
      try { await link(temporary, file); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; if (digest(await readFile(file)) !== hash) throw new StudioError("ASSET_INTEGRITY", "未登记素材文件与计划不符，不覆盖原文件。", 422); }
    } finally { await unlink(temporary); }
    const asset: StudioAsset = { title: input.title, ownerType: input.ownerType, ownerId: input.ownerId, relativePath, sha256: hash, bytes: input.bytes.byteLength, mime: input.mime, role: input.role, sourceRevision: input.sourceRevision, stale: false, ...(input.width && input.height ? { width: input.width, height: input.height } : {}), ...(input.format ? { format: input.format } : {}) };
    return this.repo.transaction(() => this.repo.get<StudioAsset>("asset", id) ?? this.repo.put("asset", id, asset, 0));
  }
  async read(id: string) {
    const asset = this.repo.get<StudioAsset>("asset", id); if (!asset) throw new StudioError("ASSET_MISSING", "素材没有登记。", 404);
    const file = path.resolve(this.home, asset.data.relativePath), root = await realpath(this.home), actual = await realpath(file);
    if (!actual.startsWith(root + path.sep)) throw new StudioError("INVALID_PATH", "素材不在应用 Home 中。", 422);
    const bytes = await readFile(actual);
    if (bytes.length !== asset.data.bytes || digest(bytes) !== asset.data.sha256) throw new StudioError("ASSET_INTEGRITY", "素材内容已变化，完整性校验失败。", 422);
    return { asset, bytes };
  }
  async inspect(id: string) { const { asset, bytes } = await this.read(id); return { ...asset, verifiedBytes: bytes.length, actualFileBytes: (await stat(path.join(this.home, asset.data.relativePath))).size }; }
}
