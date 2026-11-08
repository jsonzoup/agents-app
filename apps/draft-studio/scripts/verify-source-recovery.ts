import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { StudioRepository } from "../lib/studio/repository";
import { seedCatalog, verifyFeed } from "../lib/studio/sources";
import { validateSources } from "../lib/studio/source-management";
import { sourcePolicyVersion } from "../lib/studio/source-policy";

if (!process.argv.includes("--live")) throw new Error("Supply --live to check free public pages. No model calls or user Home writes.");
const home = await mkdtemp(path.join(tmpdir(), "draft-source-recovery-")), repo = new StudioRepository(path.join(home, "db.sqlite"));
try {
  seedCatalog(repo);
  const ids = [...repo.scan("source_feed")].map(feed => feed.id);
  const result = await validateSources(repo, { ids }, {
    signal: AbortSignal.timeout(12 * 60_000), submitting() {},
    checkpoint(value) { const progress = value as { completed: { id: string; status: string }[] }; console.log(JSON.stringify({ checked: progress.completed.length, latest: progress.completed.at(-1) })); },
  }, (id, sample, signal) => verifyFeed(repo, id, sample, signal));
  const counts = { documents: repo.list("document").total, candidates: repo.list("source_candidate").total };
  await writeFile("SOURCE_RECOVERY_VERIFICATION.json", JSON.stringify({ checkedAt: new Date().toISOString(), catalogVersion: sourcePolicyVersion, userHomeTouched: false, modelCalls: 0, ...counts, ...result }, null, 2));
  console.log(JSON.stringify({ total: result.total, verified: result.verified, ...counts }));
} finally {
  repo.close(); const target = path.resolve(home);
  if (path.dirname(target).toLowerCase() !== path.resolve(tmpdir()).toLowerCase() || !path.basename(target).startsWith("draft-source-recovery-")) throw new Error("Invalid isolated test directory");
  await rm(target, { recursive: true, force: true });
}
