import { mkdtemp, rm, writeFile, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { StudioRepository } from "../lib/studio/repository";
import { seedCatalog, sourceCatalog, discoverFeed, verifyFeed, sourceForUrl, discoveryPageReason } from "../lib/studio/sources";
import type { DocumentVersion } from "../lib/studio/domain";

const auditOnly = process.argv.includes("--audit-existing");
const retryUnverified = process.argv.includes("--retry-unverified");
if (!process.argv.includes("--live") && !auditOnly) throw new Error("Use --live for public network checks or --audit-existing to audit the saved report without network.");
const home = await mkdtemp(path.join(tmpdir(), "draft-source-validation-"));
const repo = new StudioRepository(path.join(home, "db.sqlite"));
type Result = { id: string; title: string; entry: string; status: string; sample?: string; characters?: number; hash?: string; reason?: string; previousStatus?: string; attempts: { url: string; reason?: string }[] };
const results: Result[] = [];
try {
  const saved = auditOnly || retryUnverified ? JSON.parse(await readFile("SOURCE_VALIDATION.json", "utf8")) : undefined;
  if (saved) results.push(...saved.results);
  seedCatalog(repo);
  const pending = sourceCatalog.filter(feed => !retryUnverified || results.find(result => result.id === feed.id)?.status === "unverified");
  const attemptedCount = pending.length;
  if (!auditOnly) await Promise.all(Array.from({ length: 3 }, async () => {
    while (pending.length) {
      const feed = pending.shift()!; const attempts: Result["attempts"] = [];
      let result: Result = { id: feed.id, title: feed.data.title, entry: feed.data.url, status: "unverified", attempts };
      if (feed.data.status === "rejected") { results.push({ ...result, status: "excluded", reason: feed.data.reason }); console.log(`${results.length}/${sourceCatalog.length} ${feed.id}: excluded`); continue; }
      try {
        const signal = AbortSignal.timeout(75000);
        const discovered = await discoverFeed(feed.data, signal);
        const samples = [...new Set(discovered.filter(item => item.url !== feed.data.url && sourceForUrl(item.url, [feed])).map(item => item.url))].slice(0, 3);
        if (!samples.length) result.reason = "入口未发现属于该栏目的具体公开文章；未启用。";
        for (const sample of samples) {
          const attempt: Result["attempts"][number] = { url: sample }; attempts.push(attempt);
          try {
            const verified = await verifyFeed(repo, feed.id, sample, signal);
            const document = repo.get<DocumentVersion>("document_version", verified.data.verifiedDocument!)!;
            result = { ...result, status: "sample_verified", sample: document.data.url, characters: document.data.text.length, hash: document.data.hash, reason: "仅该具体正文抽样通过；同站付费、摘要或登录内容仍须逐篇拒绝。" }; break;
          } catch (error) { attempt.reason = error instanceof Error ? error.message.slice(0, 300) : "读取失败"; }
        }
        if (result.status !== "sample_verified" && attempts.length) result.reason = "发现的样本未能通过正文验证。";
      } catch (error) { result.reason = error instanceof Error ? error.message.slice(0, 300) : "入口发现失败"; }
      const old = results.findIndex(item => item.id === feed.id);
      if (old >= 0) { result.previousStatus = results[old].status; results[old] = result; } else results.push(result);
      console.log(`${feed.id}: ${result.status}`);
    }
  }));
  const ordered = sourceCatalog.map(feed => results.find(result => result.id === feed.id)!);
  for (const item of ordered) if (item.sample && item.status === "sample_verified") {
    const reason = discoveryPageReason(item.sample);
    if (reason) { item.previousStatus = item.status; item.status = "discovery_only"; item.reason = reason; }
  }
  await writeFile("SOURCE_VALIDATION.json", JSON.stringify({ checkedAt: saved?.checkedAt ?? new Date().toISOString(), ...(auditOnly ? { auditedAt: new Date().toISOString(), auditNetworkRequests: 0 } : {}), ...(retryUnverified ? { retriedAt: new Date().toISOString(), retriedSources: attemptedCount } : {}), liveNetwork: true, userHomeTouched: false, paidServices: false, catalogVersion: sourceCatalog[0].data.catalogVersion, results: ordered }, null, 2));
  const escape = (value: string) => value.replaceAll("|", "\\|").replace(/\r?\n/g, " ");
  await writeFile("SOURCE_VALIDATION.md", `# 公开信源正文实测\n\n这是隔离目录中的公开网络检查，未更改用户订阅或启用生产来源。主页/RSS 成功不算正文通过；同站可读样本不能证明所有文章免费。未验证项保持停用。保存报告的离线复核不会产生新的网络通过证据；目录样本已降级为 discovery_only，保留此前抽取 hash 供追溯。\n\n| 来源 | 状态 | 样本 / 原因 |\n|---|---|---|\n${ordered.map(item => `| ${escape(item.title)} | ${item.status} | ${item.sample ? `[${item.characters} 字符抽取样本](${item.sample}) · SHA256 ${item.hash} · ` : ""}${escape(item.reason ?? "未验证")} |`).join("\n")}\n`);
  console.log(JSON.stringify({ checked: ordered.length, sampleVerified: ordered.filter(item => item.status === "sample_verified").length }));
} finally {
  repo.close(); const target = path.resolve(home);
  if (path.dirname(target).toLowerCase() !== path.resolve(tmpdir()).toLowerCase() || !path.basename(target).startsWith("draft-source-validation-")) throw new Error("Unexpected temporary directory");
  await rm(target, { recursive: true, force: true });
}
