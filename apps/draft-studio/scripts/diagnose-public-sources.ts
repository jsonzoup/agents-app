import { publicFetch, discoverFeed, sourceCatalog, discoveredArticleUrl, readPublicDocument } from "../lib/studio/sources";
import { writeFile } from "node:fs/promises";
import { knowledgeDocumentReason, sourcePolicy } from "../lib/studio/source-policy";

if (!process.argv.includes("--live")) throw new Error("Use --live for bounded free public requests.");
const requested = process.argv.find(arg => arg.startsWith("--ids="))?.slice(6).split(",") ?? ["arxiv-ai", "arxiv-cl", "arxiv-lg", "the-batch", "eugene-yan", "cnbc", "verge"];
const results: object[] = [];
for (const id of requested) {
  const source = sourceCatalog.find(item => item.id === id)!;
  const result = { id, stage: "discovery", discovered: 0, eligible: 0, status: "failed", attempts: [] as object[], reason: "" };
  const signal = AbortSignal.timeout(110_000);
  try {
    if (sourcePolicy(id)?.discoveryOnly) {
      result.stage = "discovery_only"; result.status = "discovery_only"; result.reason = "此来源只提供论文/外链线索，不独立作为正文证据验证。";
      results.push(result); console.log(JSON.stringify(result)); continue;
    }
    const links = await discoverFeed(source.data, signal), candidates = links.filter(link => discoveredArticleUrl(source.data, link.url));
    result.discovered = links.length; result.eligible = candidates.length; result.stage = "fulltext";
    if (!candidates.length) result.reason = "入口未发现符合该站正文规则的文章；目录、摘要或前端空壳不计全文。";
    for (const candidate of candidates.slice(0, 2)) {
      try {
        const doc = await readPublicDocument(candidate.url, signal);
        const rejected = knowledgeDocumentReason(doc, sourcePolicy(id));
        if (rejected) throw new Error(rejected);
        result.attempts.push({ requested: candidate.url, url: doc.url, title: doc.title, characters: doc.text.length, pages: doc.pageTexts?.length, excerpt: doc.text.slice(0, 160) });
        result.status = "sample_verified"; break;
      } catch (error) {
        result.attempts.push({ url: candidate.url, code: (error as {code?: string}).code, reason: (error as Error).message });
        if (process.argv.includes("--inspect-paywall") && !signal.aborted) {
          const raw = (await publicFetch(candidate.url, signal)).bytes.toString();
          const matches = [...raw.matchAll(/"isAccessibleForFree"\s*:\s*(?:false|"false")|class=["'][^"']*(?:paywall|subscription-wall)|sign in to (?:read|continue)|subscribe to (?:read|continue)/gi)];
          console.log(JSON.stringify({ id, markers: matches.slice(0, 6).map(m => raw.slice(Math.max(0, m.index! - 60), m.index! + 170)) }));
        }
      }
    }
  } catch (error) { result.reason = (error as Error).message; }
  results.push(result); console.log(JSON.stringify(result));
}
await writeFile(process.argv.find(arg => arg.startsWith("--output="))?.slice(9) ?? "PUBLIC_SOURCE_DIAGNOSTICS.json", JSON.stringify({ checkedAt: new Date().toISOString(), userHomeTouched: false, modelCalls: 0, method: "Current application collector plus knowledge policy, at most two samples per source; no archive writes", results }, null, 2));
