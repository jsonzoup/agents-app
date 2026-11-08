import { test, expect } from "bun:test";
import { sourceCatalog, discoveredArticleUrl, readPublicDocument } from "../lib/studio/sources";
import { sourcePolicies, sourcePolicy, sourcePolicyVersion, knowledgeDocumentReason, irrelevantPage } from "../lib/studio/source-policy";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { StudioService } from "../lib/studio/service";
import { StudioRepository } from "../lib/studio/repository";
import { archiveDocument, digest } from "../lib/studio/domain";

test("every registered source has exactly one explicit knowledge policy", () => {
  expect(sourcePolicies).toHaveLength(79);
  expect(new Set(sourcePolicies.map(policy => policy.id)).size).toBe(79);
  for (const source of sourceCatalog) {
    const policy = sourcePolicy(source.id)!; expect(policy).toBeDefined();
    expect(policy.method.length).toBeGreaterThan(2); expect(policy.collect.length).toBeGreaterThan(4);
    expect(Boolean(policy.paths.length || policy.blocked || policy.discoveryOnly)).toBe(true);
    for (const suffix of ["about", "about-us", "privacy", "terms", "legal/terms", "careers", "portfolio", "contact", "team", "subscribe", "pricing"]) {
      const url = new URL(`/${suffix}`, source.data.url).href;
      expect(discoveredArticleUrl(source.data, url)).toBe(false);
    }
  }
});

test("site rules admit actual knowledge formats and reject prior false positives", () => {
  const allows = (id: string, url: string) => discoveredArticleUrl(sourceCatalog.find(feed => feed.id === id)!.data, url);
  for (const [id, url] of [
    ["anthropic-engineering", "https://www.anthropic.com/research/redesigning-source-control"],
    ["sequoia-stories", "https://sequoiacap.com/article/reflection-ai-spotlight"],
    ["techcrunch", "https://techcrunch.com/2026/11/01/new-ai-product/"],
    ["arxiv-ai", "https://arxiv.org/pdf/2610.12345"],
    ["harvard-cs50ai", "https://cs50.harvard.edu/ai/2024/notes/0/"],
    ["deepseek-projects", "https://github.com/deepseek-ai/deepseek-harness/blob/main/README.md"],
    ["aaai", "https://ojs.aaai.org/index.php/AAAI/article/view/12345"],
    ["venturebeat-ai", "https://venturebeat.com/ai/enterprise-agent-evaluation"],
    ["ai-business", "https://aibusiness.com/foundation-models/enterprise-ai-returns"],
    ["the-rundown", "https://www.therundown.ai/news/ai-model-update"],
    ["the-neuron", "https://www.theneuron.ai/newsletter/mistral-open-model/"],
  ]) expect(allows(id, url)).toBe(true);
  for (const [id, url] of [
    ["aaai", "https://aaai.org/about-aaai/aaai-presidential-panel-on-long-term-ai-futures-2008-2009/"],
    ["harvard-cs50ai", "https://cs50.harvard.edu/ai/honesty/"],
    ["openreview", "https://openreview.net/legal/terms"],
    ["arxiv-ai", "https://arxiv.org/list/cs.AI/recent?skip=0"],
    ["acl", "https://aclanthology.org/2026.aimecon-main.0/"],
    ["hacker-news", "https://freegent.ai/"],
    ["nvidia", "https://nvidianews.nvidia.com/bios/jensen-huang"],
    ["nvidia-investors", "https://investor.nvidia.com/stock-info/stock-quote-and-chart/default.aspx"],
    ["deepseek-projects", "https://github.com/deepseek-ai/deepseek-harness/blob/main/LICENSE"],
    ["deepseek-projects", "https://github.com/MoonshotAI/Kimi-K2"],
    ["langchain-releases", "https://github.com/unrelated/project/releases/tag/v1"],
    ["the-batch", "https://www.deeplearning.ai/the-batch/page/2"],
    ["venturebeat-ai", "https://venturebeat.com/games/new-game"],
    ["ai-business", "https://aibusiness.com/events/sponsor"],
    ["the-rundown", "https://www.therundown.ai/news/about"],
    ["the-rundown", "https://www.therundown.ai/news/images/banner.webp"],
    ["the-neuron", "https://www.theneuron.ai/newsletter/the-neuron-academy-dedicated-send-10-31-26/"],
  ]) expect(allows(id, url)).toBe(false);
});

test("off-topic bodies cannot validate general business/technology sources; site legal pages are blocked before network", async () => {
  const policy = sourcePolicy("a16z")!;
  expect(knowledgeDocumentReason({ url: "https://a16z.com/american-dynamism/", title: "American Dynamism", text: "Investing in national interests and a future of opportunity." }, policy)).toBeDefined();
  expect(knowledgeDocumentReason({ url: "https://a16z.com/ai-agents/", title: "AI agents change enterprise workflows", text: "The costs and adoption of agents." }, policy)).toBeUndefined();
  expect(knowledgeDocumentReason({ url: "https://www.cac.gov.cn/2026-11/01/c_123.htm", title: "国际交流会谈", text: "政务新闻正文。".repeat(20) + " 人工智能导航" }, sourcePolicy("cac"))).toBeDefined();
  let requests = 0;
  await expect(readPublicDocument("https://example.com/legal/terms", undefined, async () => { requests++; throw new Error("must not fetch"); })).rejects.toThrow("不采集");
  expect(requests).toBe(0);
  expect(irrelevantPage("https://example.com/post", "关于我们 | Company")).toBeDefined();
  for (const path of ["about.html", "privacy-policy.php", "terms-and-conditions", "关于我们.html", "%E0%A4%A"]) {
    await expect(readPublicDocument(`https://example.com/${path}`, undefined, async () => { requests++; throw new Error("must not fetch"); })).rejects.toThrow("不采集");
  }
  expect(requests).toBe(0);
  const custom = { ...sourceCatalog[0].data, url: "https://www.anthropic.com/", feedUrl: undefined };
  expect(discoveredArticleUrl(custom, "https://www.anthropic.com/unapproved/test")).toBe(false);
  expect(discoveredArticleUrl(custom, "https://www.anthropic.com/research/context")).toBe(true);
});

test("general media uses substantive article opening rather than title alone or footer AI links", () => {
  const doc = { url: "https://techcrunch.com/2026/10/29/reddit-search-traffic/", title: "As search traffic dries up, Reddit shifts to a logged-in experience", text: "Reddit says AI search tools are reshaping where users discover and read its public posts, reducing visits from traditional search engines. The company is responding to artificial intelligence summaries by changing access to its original discussions and measuring referral traffic." };
  expect(knowledgeDocumentReason(doc, sourcePolicy("techcrunch"))).toBeUndefined();
  expect(knowledgeDocumentReason({ ...doc, title: "搜索流量变化给网站带来了什么", text: "人工智能搜索正在改变读者进入新闻网站的路径，传统搜索入口的访问量随之变化。网站开始分析大模型摘要带来的流量变化，同时评估内容授权和读者订阅的收入。" }, sourcePolicy("techcrunch"))).toBeUndefined();
  expect(knowledgeDocumentReason({ ...doc, text: "A sports company opened a new store. ".repeat(80) + "AI agents and LLM news" }, sourcePolicy("techcrunch"))).toBeDefined();
  expect(knowledgeDocumentReason({ ...doc, url: "https://techcrunch.com/about", text: doc.text }, sourcePolicy("techcrunch"))).toBeDefined();
});

test("research tools enforce site policies before fetching and recheck cached off-topic originals", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "draft-policy-tools-")), repo = new StudioRepository(path.join(home, "db.sqlite")), service = new StudioService(home, repo);
  try {
    const { conversation } = service.createProject("抓取边界验证", "article", "policy-tools");
    const tools = service.tools(conversation), signal = new AbortController().signal;
    for (const name of ["web_read", "document_archive"]) {
      await expect(tools[name].execute({ url: "https://www.anthropic.com/company", questionId: "policy" }, signal)).rejects.toThrow("不采集");
      await expect(tools[name].execute({ url: "https://www.anthropic.com/unapproved-section/test", questionId: "policy" }, signal)).rejects.toThrow("白名单");
    }
    const doc = archiveDocument(repo, { url: "https://a16z.com/american-dynamism/", title: "American Dynamism", publisher: "legacy fixture", text: "This historic record discusses unrelated industrial investment." });
    await expect(tools.web_read.execute({ url: doc.data.url, questionId: "cached", supplemental: false, refresh: false }, signal)).rejects.toThrow("标题");
    expect(repo.get("document_version", doc.id)).toBeDefined();
    expect(repo.list("research_read").total).toBe(0);
    expect(repo.list("document_artifact").total).toBe(0);
    expect(repo.list("research_read_cache").total).toBe(0);
    expect(repo.list("research_read_version").total).toBe(0);
    const good = archiveDocument(repo, { url: "https://example.com/research/ai", title: "AI evaluation", publisher: "fixture", text: "AI evaluation evidence with explicit limitations." });
    for (let n = 0; n < 121; n++) repo.put("source_candidate", `candidate-${n}`, { sourceId: `source-${n}`, url: good.data.url, status: "pending" }, 0);
    const alias = "https://example.com/research/redirect";
    repo.put("source_candidate", "redirect-candidate", { sourceId: "alias", url: alias, status: "pending" }, 0);
    repo.put("research_read_cache", digest({ ownerId: conversation.ownerId, url: alias }), { ownerId: conversation.ownerId, documentId: good.data.documentId, version: good.data.version }, 0);
    await tools.web_read.execute({ url: alias, questionId: "good", supplemental: false, refresh: false }, signal);
    expect(repo.list("source_candidate", { status: "pending" }).total).toBe(0);
    repo.put("source_feed", "legacy-custom", { title: "Old custom", url: "https://example.com/blog", status: "verified", enabled: true }, 0);
    repo.put("source_feed", "current-custom", { title: "Current custom", url: "https://example.org/blog", status: "verified", enabled: true, verifiedPolicyVersion: sourcePolicyVersion }, 0);
    const sources = await tools.source_list.execute({ offset: 0 }, signal) as { items: { id: string }[] };
    expect(sources.items.map(item => item.id)).toEqual(["current-custom"]);
    await expect(service.discoverSource("legacy-custom")).rejects.toThrow("需要重新验证");
  } finally { await service.close(); repo.close(); await rm(home, { recursive: true, force: true }); }
});
