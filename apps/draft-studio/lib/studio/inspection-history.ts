import type { RecordEntry } from "./repository";

export type ImageObservation = { projectId: string; contentRevision: number; contentHash: string; writerSessionId: string; reviewerSessionId: string; status: string; stale: boolean; inspected?: string[]; issues?: unknown[]; assets: { id: string; sha256: string }[] };

/** A later failure supersedes an earlier pass for identical pixels. If clock
 * precision cannot order contradictory reports, keep the conservative verdict. */
export function latestImageObservation<T extends ImageObservation>(records: RecordEntry<T>[], image: { id: string; sha256: string }, scope: { projectId: string; contentRevision: number; contentHash: string; writerSessionId: string }) {
  return records.filter(({ data }) => !data.stale && data.projectId === scope.projectId && data.contentRevision === scope.contentRevision && data.contentHash === scope.contentHash && data.writerSessionId === scope.writerSessionId && data.reviewerSessionId !== scope.writerSessionId && data.inspected?.includes(image.id) && data.assets.some(asset => asset.id === image.id && asset.sha256 === image.sha256))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || Number(a.data.status === "passed" && !a.data.issues?.length) - Number(b.data.status === "passed" && !b.data.issues?.length) || b.id.localeCompare(a.id))[0];
}
