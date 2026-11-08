import { writeFile } from "node:fs/promises";
import { sourceCatalog, discoverFeed, readPublicDocument, discoveredArticleUrl } from "../lib/studio/sources";
import { sourcePolicy, sourcePolicyVersion, knowledgeDocumentReason } from "../lib/studio/source-policy";

if (!process.argv.includes("--live")) throw new Error("--live required: bounded public source audit, no model requests or user Home access.");
const queue = [...sourceCatalog], results: object[] = [];
await Promise.all(Array.from({ length: 3 }, async () => {
  while (queue.length) {
    const source = queue.shift()!, policy = sourcePolicy(source.id)!;
    const row = { id: source.id, title: source.data.title, entry: source.data.feedUrl ?? source.data.url, policy, status: "needs_adapter", discovered: 0, eligible: 0,
      deniedExamples: [] as string[], attempts: [] as { url: string; status: string; reason?: string; title?: string; characters?: number }[], reason: "" };
    try {
      if (policy.blocked) { row.status = "excluded"; row.reason = policy.blocked; }
      else {
        const signal = AbortSignal.timeout(60_000);
        const links = await discoverFeed(source.data, signal); row.discovered = links.length;
        const candidates = links.filter(link => discoveredArticleUrl(source.data, link.url)); row.eligible = candidates.length;
        row.deniedExamples = links.filter(link => !discoveredArticleUrl(source.data, link.url)).slice(0, 8).map(link => link.url);
        if (policy.discoveryOnly) { row.status = "discovery_only"; row.reason = policy.extract; }
        else for (const link of [...new Map(candidates.map(link => [link.url, link])).values()].slice(0, 3)) {
          try {
            const document = await readPublicDocument(link.url, signal);
            if (!discoveredArticleUrl(source.data, document.url)) throw new Error("正文重定向不符合本站知识白名单");
            const reason = knowledgeDocumentReason(document, policy);
            if (reason) throw new Error(reason);
            row.attempts.push({ url: document.url, status: "body_verified", title: document.title, characters: document.text.length });
            row.status = "sample_verified"; break;
          } catch (error) { row.attempts.push({ url: link.url, status: "not_accepted", reason: (error as Error).message }); }
        }
        if (!row.attempts.length && !policy.discoveryOnly) row.reason = "入口可访问，但没有发现符合知识正文白名单的链接；禁止回退到站点运营页。";
      }
    } catch (error) { row.reason = (error as Error).message; row.status = "temporarily_unavailable"; }
    results.push(row); console.log(JSON.stringify({ checked: results.length, id: row.id, status: row.status, eligible: row.eligible }));
  }
}));
const ordered = sourceCatalog.map(source => results.find((row: any) => row.id === source.id));
await writeFile("SOURCE_POLICY_AUDIT.json", JSON.stringify({ checkedAt: new Date().toISOString(), policyVersion: sourcePolicyVersion, userHomeTouched: false, knowledgeWrites: 0, modelCalls: 0, results: ordered }, null, 2));
const cell = (value: string) => value.replaceAll("|", "\\|").replace(/\r?\n/g, " ");
await writeFile("SOURCE_CRAWL_RULES.md", `# 逐站知识抓取规则与实测\n\n规则版本：${sourcePolicyVersion}。公开网络实测；没有连接用户 Home、没有写入知识库、没有调用模型。单篇通过仅证明该样本可读取，不代表整站所有文章免费或有价值。\n\n共同规则：不抓关于我们、服务条款、隐私、招聘、人员、公司目录、导航、广告、营销落地页；目录/RSS/论文摘要只作线索；正文仍检查主题、完整性和公开性。下列白名单由应用执行，不是仅有说明文字。未适配站点保持待适配，不用宽泛抓取凑数量。\n\n| 来源 | 怎样发现 | 抓哪些知识 | 正文路径白名单 | 提取/限制 | 实测 |\n|---|---|---|---|---|---|\n${ordered.map((row: any) => `| ${cell(row.title)} | ${cell(row.policy.method)} | ${cell(row.policy.collect)} | ${cell(row.policy.paths.join("；") || "不直接归档")} | ${cell(row.policy.extract)} | ${cell(row.status)} · ${cell(row.reason || row.attempts.at(-1)?.reason || row.attempts.at(-1)?.title || "")} |`).join("\n")}\n\n完整逐站入口、允许/拒绝样本和失败原因见 SOURCE_POLICY_AUDIT.json。\n`);
console.log(JSON.stringify({ completed: results.length, sampleVerified: results.filter((row: any) => row.status === "sample_verified").length }));
