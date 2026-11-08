import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { StudioRepository } from "../lib/studio/repository";
import { sourceCatalog, discoverFeed, discoveredArticleUrl, saveDiscoveredCandidates, verifyFeed } from "../lib/studio/sources";
import { sourcePolicy } from "../lib/studio/source-policy";
import type { DocumentVersion } from "../lib/studio/domain";

if (!process.argv.includes("--live")) throw new Error("Use --live for bounded public checks without paid providers.");
const ids = ["venturebeat-ai", "ai-business", "the-rundown", "the-neuron"];
const home = await mkdtemp(path.join(tmpdir(), "draft-source-additions-")), repo = new StudioRepository(path.join(home, "db.sqlite"));
const results: object[] = [];
try {
  for (const id of ids) repo.put("source_feed", id, sourceCatalog.find(item => item.id === id)!.data, 0);
  const queue = [...ids];
  await Promise.all(Array.from({ length: 2 }, async () => {
    while (queue.length) {
      const id = queue.shift()!, source = sourceCatalog.find(item => item.id === id)!;
      const result = { id, entry: source.data.url, feedUrl: source.data.feedUrl, policy: sourcePolicy(id), status: "unverified", discovered: 0, eligible: 0, attempts: [] as object[], reason: "" };
      const signal = AbortSignal.timeout(65000);
      try {
        const links = await discoverFeed(source.data, signal); result.discovered = links.length;
        const candidates = links.filter(link => discoveredArticleUrl(source.data, link.url)); result.eligible = candidates.length;
        saveDiscoveredCandidates(repo, id, candidates);
        for (const candidate of candidates.slice(0, 2)) {
          try {
            const feed = await verifyFeed(repo, id, candidate.url, signal);
            const document = repo.get<DocumentVersion>("document_version", feed.data.verifiedDocument!)!.data;
            result.attempts.push({ url: document.url, title: document.title, characters: document.text.length, hash: document.hash, publishedAt: document.publishedAt, status: "sample_verified" });
            result.status = "sample_verified"; break;
          } catch (error) { result.attempts.push({ url: candidate.url, status: "not_accepted", reason: (error as Error).message }); }
        }
        if (result.status !== "sample_verified") result.reason = candidates.length ? "发现链接，但本次正文样本未通过；不启用。" : "没有发现允许的具体正文，保持待验证。";
      } catch (error) { result.reason = (error as Error).message; }
      results.push(result); console.log(JSON.stringify({ id, status: result.status, reason: result.reason }));
    }
  }));
  await writeFile("SOURCE_ADDITIONS_VERIFICATION.json", JSON.stringify({ checkedAt: new Date().toISOString(), modelCalls: 0, userHomeTouched: false, method: "Application publicFetch/discoverFeed/verifyFeed; max two full-text samples per source; isolated SQLite", results: ids.map(id => results.find((item: any) => item.id === id)) }, null, 2));
} finally { repo.close(); await rm(home, { recursive: true, force: true }); }
