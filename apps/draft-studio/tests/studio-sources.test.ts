import { test, expect } from "bun:test";
import { readPublicDocument, discoverFeed, extractPublicHtml, parseDiscovery, discoveredArticleUrl, sourceForUrl, sourceCatalog, sourceRules, discoveryPageReason, saveDiscoveredCandidates, seedCatalog, verifyFeed, type SourceFeed } from "../lib/studio/sources";
import { PublicHttpError } from "../lib/studio/public-network";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { StudioRepository } from "../lib/studio/repository";

test("quoted HTML and Tailwind selectors in hydration attributes never become source knowledge", () => {
  const text = "NVIDIA Nemotron processes speech and produces a live response with explicit model constraints. ".repeat(12).trim();
  const html = `<main><div class="article-content [&>a]:hidden"><div data-props='{"label":"<strong>Navigation title</strong>","classNames":"not-prose hidden lg:block"}'></div><p>${text}</p></div></main>`;
  const extracted = extractPublicHtml(html, "https://huggingface.co/blog/nvidia/example");
  expect(extracted).toBe(text);
  expect(extracted).not.toContain("classNames"); expect(extracted).not.toContain("Navigation title"); expect(extracted).not.toContain("a]:hidden");
});

test("nested full article is not mistaken for related cards; explicit publisher routes stay narrow", () => {
  const body = "A complete public article explains the mechanism with primary evidence. ".repeat(35);
  expect(extractPublicHtml(`<main><article><h1>Original report</h1><p>${body}</p></article></main>`)).toContain(body.trim());
  const openai = sourceCatalog.find(item => item.id === "openai-news")!;
  expect(sourceForUrl("https://openai.com/index/research-update", [openai])?.id).toBe(openai.id);
  expect(sourceForUrl("https://openai.com/careers/job", [openai])).toBeUndefined();
  const chip = sourceCatalog.find(item => item.id === "chip-huyen")!;
  expect(sourceForUrl("https://huyenchip.com//2025/01/07/agents.html", [chip])?.id).toBe(chip.id);
  expect(sourceForUrl("https://huyenchip.com/about", [chip])).toBeUndefined();
});

test("div article bodies are balanced and not replaced by navigation; discovery decodes links and accepts short paper labels", () => {
  const original = "Full public article with concrete evidence and limitations. ".repeat(40);
  const nav = Array.from({ length: 60 }, () => '<a href="/about">Navigation item</a>').join("");
  expect(extractPublicHtml(`${nav}<div class="article-body"><div>Nested first paragraph</div><p>${original}</p></div>${nav}`)).toContain(original.trim());
  const arxiv = sourceCatalog.find(item => item.id === "arxiv-ai")!;
  const links = parseDiscovery({ ...arxiv.data, feedUrl: undefined }, '<a href=/abs/2610.01234 title="Abstract">arXiv:2610.01234</a><a href="/pdf/2610.01234">pdf</a><a href="/list/cs.AI/recent?skip=0&amp;show=50">next page</a>', arxiv.data.url);
  expect(links.some(link => link.url === "https://arxiv.org/pdf/2610.01234")).toBe(true);
  expect(links.at(-1)?.url).not.toContain("amp%3B");
  expect(discoveredArticleUrl(arxiv.data, "https://arxiv.org/list/cs.AI/recent?skip=50")).toBe(false);
  for (const url of ["https://openreview.net/legal/terms", "https://a16z.com/portfolio/", "https://icml.cc/virtual/2026/awards_detail/10", "https://www.deeplearning.ai/the-batch/page/2"]) expect(discoveryPageReason(url)).toBeDefined();
});

test("AI Business body container excludes larger navigation and sponsored cards", () => {
  const original = "Gemini AI security research describes constrained access, evaluations and risks. ".repeat(15);
  const navigation = "Newsletter Sign-Up Recent in ML See All Sponsored Content Register Now ".repeat(70);
  const html = `<main><div>${navigation}</div><div class="ArticleBase-BodyContent ArticleBase-BodyContent_Article"><div><p>${original}</p></div></div><aside>${navigation}</aside></main>`;
  const text = extractPublicHtml(html);
  expect(text).toContain(original.trim()); expect(text).not.toContain("Newsletter Sign-Up"); expect(text).not.toContain("Sponsored Content");
});

test("late source verification preserves newer disabled settings on both success and failure", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "draft-source-race-")), repo = new StudioRepository(path.join(home, "db.sqlite"));
  try {
    repo.put("source_feed", "s", { ...sourceCatalog[0].data, url: "https://example.com/blog", enabled: false, status: "pending" }, 0);
    for (const failure of [false, true]) {
      let ready!: () => void;
      const barrier = new Promise<void>(resolve => { ready = resolve; });
      const work = verifyFeed(repo, "s", "https://example.com/blog/article", undefined, async () => {
        await barrier;
        if (failure) throw new Error("network failure");
        return { url: "https://example.com/blog/article", title: "specific AI original", publisher: "fixture", text: "This explicitly registered AI original must not be archived after subscription settings change." };
      });
      const current = repo.get<SourceFeed>("source_feed", "s")!;
      const disabled = repo.put("source_feed", "s", { ...current.data, enabled: false, status: "disabled", reason: "user disabled" }, current.revision);
      ready();
      await expect(work).rejects.toThrow("验证期间信源设置已改变");
      expect(repo.get("source_feed", "s")?.revision).toBe(disabled.revision);
      expect(repo.get("source_feed", "s")?.data).toMatchObject({ enabled: false, status: "disabled", reason: "user disabled" });
    }
    expect(repo.list("document_version").total).toBe(0);
  } finally { repo.close(); await rm(home, { recursive: true, force: true }); }
});

test("discovery commits pending candidates before its cursor and preserves unread work across restart", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "draft-candidates-")); let repo = new StudioRepository(path.join(home, "db.sqlite"));
  try {
    repo.put("source_feed", "s", { ...sourceCatalog[0].data, url: "https://example.com/articles", enabled: true, status: "verified" }, 0);
    const links = Array.from({ length: 55 }, (_, n) => ({ title: `文章 ${n}`, url: `https://example.com/articles/${n}` }));
    const first = saveDiscoveredCandidates(repo, "s", links); expect(first.total).toBe(55); expect(first.items).toHaveLength(50);
    const read = first.items[0]; repo.put("source_candidate", read.id, { ...read.data, status: "read" }, read.revision);
    repo.close(); repo = new StudioRepository(path.join(home, "db.sqlite"));
    expect(saveDiscoveredCandidates(repo, "s", links).total).toBe(54);
    expect(repo.get("source_candidate", read.id)?.data.status).toBe("read");
    expect(repo.list("source_candidate", { status: "pending", offset: 50 }).items).toHaveLength(4);
    expect(repo.get<SourceFeed>("source_feed", "s")?.data.cursor?.seen).toHaveLength(55);
    repo.put("source_feed", "hf-blog", { ...sourceCatalog[0].data, catalogVersion: "old", category: undefined, lenses: undefined, status: "verified", enabled: false, cursor: { checkedAt: "2024-01-01", seen: ["https://example.com/preserved"] } }, 0);
    seedCatalog(repo);
    expect(repo.get<SourceFeed>("source_feed", "hf-blog")?.data).toMatchObject({ enabled: false, status: "pending", category: "primary", cursor: { seen: ["https://example.com/preserved"] } });
    const revision = repo.get("source_feed", "hf-blog")!.revision; seedCatalog(repo); expect(repo.get("source_feed", "hf-blog")?.revision).toBe(revision);
  } finally { repo.close(); await rm(home, { recursive: true, force: true }); }
});

test("invalid discovered links cannot discard good candidates; tracking duplicates retain one candidate", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "draft-candidate-invalid-")), repo = new StudioRepository(path.join(home, "db.sqlite"));
  try {
    repo.put("source_feed", "s", { ...sourceCatalog[0].data, url: "https://example.com/blog", feedUrl: undefined }, 0);
    const result = saveDiscoveredCandidates(repo, "s", [
      { title: "Good", url: "https://example.com/blog/ai?utm_source=rss&edition=2" },
      { title: "Bad", url: "javascript:alert(1)" },
      { title: "Malformed", url: "https://example.com/blog/%E0%A4%A" },
      { title: "Same original", url: "https://example.com/blog/ai?edition=2&utm_source=other" },
      { title: "Privacy", url: "https://example.com/blog/privacy.html" },
    ]);
    expect(result.total).toBe(1);
    expect(result.items[0].data.url).toBe("https://example.com/blog/ai?edition=2");
    expect(repo.get<SourceFeed>("source_feed", "s")!.data.cursor?.seen).toEqual(["https://example.com/blog/ai?edition=2"]);
  } finally { repo.close(); await rm(home, { recursive: true, force: true }); }
});

test("cancelled verification cannot archive a late result or leave source verifying", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "draft-source-cancel-")), repo = new StudioRepository(path.join(home, "db.sqlite"));
  try {
    repo.put("source_feed", "s", { ...sourceCatalog[0].data, url: "https://example.com/blog", feedUrl: undefined, status: "pending" }, 0);
    const controller = new AbortController();
    await expect(verifyFeed(repo, "s", "https://example.com/blog/ai", controller.signal, async url => {
      controller.abort(); return { url, title: "AI article", publisher: "fixture", text: "AI article original" };
    })).rejects.toThrow();
    expect(repo.list("document_version").total).toBe(0);
    expect(repo.get<SourceFeed>("source_feed", "s")!.data).toMatchObject({ status: "pending", enabled: false });
    let called = false;
    await expect(verifyFeed(repo, "s", "https://example.com/blog/ai", controller.signal, async () => { called = true; throw new Error("unexpected"); })).rejects.toThrow();
    expect(called).toBe(false);
  } finally { repo.close(); await rm(home, { recursive: true, force: true }); }
});

test("all research candidates have versioned routing; course and conference indexes remain discovery only", async () => {
  expect(sourceCatalog).toHaveLength(79);
  for (const feed of sourceCatalog) {
    expect(feed.data.enabled).toBe(false);
    expect(sourceRules.some(rule => rule.category === feed.data.category)).toBe(true);
    expect(feed.data.lenses!.length).toBeGreaterThan(0);
  }
  for (const url of ["https://icml.cc/virtual/2026/index.html", "https://iclr.cc/Conferences/2026/index.html", "https://karpathy.ai/zero-to-hero.html", "https://cs229.stanford.edu/2023_index.html", "https://cs50.harvard.edu/ai/weeks/2/", "https://api-docs.deepseek.com/updates/"]) {
    expect(discoveryPageReason(url)).toBeDefined();
    await expect(readPublicDocument(url, undefined, async () => { throw new Error("must not fetch index"); })).rejects.toThrow("目录");
  }
  expect(discoveryPageReason("https://cs229.stanford.edu/notes2022fall/main_notes.pdf")).toBeUndefined();
  expect(discoveryPageReason("https://api-docs.deepseek.com/news/news250120")).toBeUndefined();
});

test("long directory, navigation and wrong query-scoped columns cannot become evidence", async () => {
  const text = "足够长的目录文本仍不是一篇完整文章。".repeat(50);
  for (const pathname of ["/news/announcements", "/research/team/alignment", "/the-batch/tag/letters", "/llms.txt", "/blog/category/engineering"]) {
    await expect(readPublicDocument(`https://example.com${pathname}`, undefined, async url => ({ url, contentType: "text/html", bytes: Buffer.from(`<main>${text}</main>`) }))).rejects.toThrow();
  }
  expect(() => extractPublicHtml(`<main>${Array.from({ length: 5 }, () => `<article><a href='/p'>${text}</a></article>`).join("")}</main>`)).toThrow("目录");
  expect(() => extractPublicHtml(`<main>${Array.from({ length: 5 }, () => `<article><h2>文章标题</h2><p>${text}</p></article>`).join("")}</main>`)).toThrow("目录");
  const original = "完整文章的推理、方法、成本、适用条件及实验局限。".repeat(120);
  const related = Array.from({ length: 5 }, () => "<article><a href='/related'>相关模型简介</a></article>").join("");
  expect(extractPublicHtml(`<main><h1>完整研究文章</h1><p>${original}</p>${related}</main>`)).toContain(original);
  const feed = { url: "https://example.com/reports?section=research" } as SourceFeed;
  expect(sourceForUrl("https://example.com/reports?section=business", [{ id: "research", data: feed }])).toBeUndefined();
  expect(sourceForUrl("https://example.com/reports?section=research&id=1", [{ id: "research", data: feed }])?.id).toBe("research");
});

test("GitHub root reads complete README through public API, not repository navigation", async () => {
  const text = "# Harness\n\n" + "This is the actual repository documentation and its stated limitations. ".repeat(12);
  let requested = "";
  const result = await readPublicDocument("https://github.com/deepseek-ai/dsh-superagent-prototype", undefined, async url => {
    requested = url; return { url, contentType: "application/json", bytes: Buffer.from(JSON.stringify({ type: "file", encoding: "base64", name: "README.md", content: Buffer.from(text).toString("base64"), html_url: "https://github.com/deepseek-ai/dsh-superagent-prototype/blob/main/README.md" })) };
  });
  expect(requested).toBe("https://api.github.com/repos/deepseek-ai/dsh-superagent-prototype/readme");
  expect(result.text).toBe(text); expect(result.url).toContain("/blob/main/README.md");
  const file = await readPublicDocument("https://github.com/owner/repo/blob/main/docs/guide.md", undefined, async url => ({ url, contentType: "application/json", bytes: Buffer.from(JSON.stringify({ type: "file", encoding: "base64", name: "guide.md", content: Buffer.from(text).toString("base64") })) }));
  expect(file.text).toBe(text);
});

test("model cards read raw originals; JSON abstracts are refused as full text", async () => {
  let requested = "";
  const card = "# Model card\n\n" + "Documented evaluation conditions and usage limitations. ".repeat(20);
  const result = await readPublicDocument("https://huggingface.co/deepseek-ai/DeepSeek-R1", undefined, async url => { requested = url; return { url, contentType: "text/plain", bytes: Buffer.from(card) }; });
  expect(requested).toBe("https://huggingface.co/deepseek-ai/DeepSeek-R1/raw/main/README.md"); expect(result.text).toBe(card);
  await expect(readPublicDocument("https://example.com/papers", undefined, async url => ({ url, contentType: "application/json", bytes: Buffer.from(JSON.stringify({ abstract: "abstract ".repeat(100) })) }))).rejects.toThrow("元数据");
});

test("publication metadata stays distinct from crawl time and release tags remain readable", async () => {
  const text = "原始文章方法与适用条件说明。".repeat(60);
  const document = await readPublicDocument("https://example.com/articles/original", undefined, async url => ({ url, contentType: "text/html", bytes: Buffer.from(`<meta content="2024-07-23T08:00:00Z" property="article:published_time"><meta name="author" content="研究团队"><article><h1>原文</h1><p>${text}</p></article>`) }));
  expect(document.publishedAt).toBe("2024-07-23T08:00:00.000Z"); expect(document.author).toBe("研究团队");
  const release = await readPublicDocument("https://github.com/team/repo/releases/tag/v1.0", undefined, async url => ({ url, contentType: "application/json", bytes: Buffer.from(JSON.stringify({ html_url: "https://github.com/team/repo/releases/tag/v1.0", tag_name: "v1.0", body: "完整版本说明，公开且无需登录。", published_at: "2024-01-01T00:00:00Z", author: { login: "maintainer" } })) }));
  expect(release.text).toContain("版本说明"); expect(release.publishedAt).toBe("2024-01-01T00:00:00Z");
});

function pdfFixture(text: string) {
  const stream = `BT /F1 10 Tf 30 750 Td (${text}) Tj ET`;
  const objects = ["<< /Type /Catalog /Pages 2 0 R >>", "<< /Type /Pages /Kids [3 0 R] /Count 1 >>", "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>", "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>", `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`];
  let pdf = "%PDF-1.4\n"; const offsets = [0];
  for (const [i, object] of objects.entries()) { offsets.push(Buffer.byteLength(pdf)); pdf += `${i + 1} 0 obj\n${object}\nendobj\n`; }
  const start = Buffer.byteLength(pdf); pdf += `xref\n0 6\n0000000000 65535 f \n${offsets.slice(1).map(offset => `${String(offset).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${start}\n%%EOF`;
  return Buffer.from(pdf);
}

test("arXiv and OpenReview follow complete PDFs and preserve real page extraction; image-only PDF is unsupported", async () => {
  const text = "Actual full paper original with reproducible conditions and limitations. ".repeat(3);
  let requested = "";
  const fetchPdf = async (url: string) => { requested = url; return { url, contentType: "application/pdf", bytes: pdfFixture(text) }; };
  const paper = await readPublicDocument("https://arxiv.org/abs/2401.12345", undefined, fetchPdf);
  expect(requested).toBe("https://arxiv.org/pdf/2401.12345"); expect(paper.pageTexts).toHaveLength(1); expect(paper.text).toContain("reproducible conditions");
  await readPublicDocument("https://openreview.net/forum?id=abc123", undefined, fetchPdf); expect(requested).toBe("https://openreview.net/pdf?id=abc123");
  await expect(readPublicDocument("https://example.com/scan.pdf", undefined, async url => ({ url, contentType: "application/pdf", bytes: pdfFixture("") }))).rejects.toThrow("扫描 PDF");
});

test("empty arXiv weekend RSS falls back to category and deduplicates paper representations", async () => {
  const feed = sourceCatalog.find(item => item.id === "arxiv-ai")!.data, calls: string[] = [];
  const result = await discoverFeed(feed, undefined, async url => {
    calls.push(url);
    return { url, contentType: url === feed.feedUrl ? "application/rss+xml" : "text/html", bytes: Buffer.from(url === feed.feedUrl ? "<rss><channel><title>Weekend</title></channel></rss>" : '<a href="http://arxiv.org/abs/2610.12345v2">arXiv:2610.12345v2</a><a href="/pdf/2610.12345v2">pdf</a><a href="/html/2610.12345v2">Full HTML paper</a><a href="/abs/2610.12345v1">Earlier version</a>') };
  });
  expect(calls).toEqual([feed.feedUrl!, feed.url]);
  expect(result.map(item => item.url)).toEqual(["https://arxiv.org/abs/2610.12345v2", "https://arxiv.org/abs/2610.12345v1"]);
});

test("accessible overlay titles discover modern cards and dated URLs prefer latest", () => {
  const batch = sourceCatalog.find(item => item.id === "the-batch")!.data;
  const links = parseDiscovery(batch, '<a class="overlay" aria-label="New AI research and limitations" href="/the-batch/issue-377"></a><a href="/the-batch/subscribe">Subscribe</a>');
  expect(links[0]).toEqual({ url: "https://www.deeplearning.ai/the-batch/issue-377", title: "New AI research and limitations" });
  const dated = parseDiscovery({ ...batch, url: "https://example.com/news" }, '<a href="/2020/01/01/old.html">Old pinned story</a><a href="/2026/11/01/new.html">Newest original</a>');
  expect(dated[0].title).toBe("Newest original");
  const text = "AI model experiments, evaluation evidence, methodology and limitations. ".repeat(20);
  expect(extractPublicHtml(`<nav>${"Navigation ".repeat(200)}</nav><div class="notebody"><p>${text}</p></div>`)).toBe(text.trim());
});

test("arXiv PDF failure can use official complete HTML but never abstract or bypass denied access", async () => {
  const calls: string[] = [], text = "Full paper experiment methods, results, limitations and counterevidence. ".repeat(20);
  const doc = await readPublicDocument("https://arxiv.org/abs/2401.12345v2", undefined, async url => {
    calls.push(url); if (url.includes("/pdf/")) throw new Error("invalid PDF");
    return { url, contentType: "text/html", bytes: Buffer.from(`<article class="ltx_document"><p>${text}</p></article>`) };
  });
  expect(doc.text).toBe(text.trim()); expect(doc.pageTexts).toBeUndefined();
  expect(calls).toEqual(["https://arxiv.org/pdf/2401.12345v2", "https://arxiv.org/html/2401.12345v2"]);
  calls.length = 0;
  await expect(readPublicDocument("https://arxiv.org/abs/2401.12345", undefined, async url => { calls.push(url); throw new PublicHttpError(403); })).rejects.toThrow("HTTP 403");
  expect(calls).toHaveLength(1);
});

test("custom scientific bodies are readable without admitting navigation and template expressions", () => {
  const text = "Machine learning graph neural network experiments and reproducible conditions. ".repeat(30);
  for (const body of [`<d-article>${text}</d-article>`, `<section class="nist-page__region--content">${text}</section>`, `<div itemprop="articleBody">${text}</div>`]) {
    expect(extractPublicHtml(`<nav>${"Navigation ".repeat(300)}</nav>${body}`)).toBe(text.trim());
  }
  const meta = `<nav>${"Navigation ".repeat(300)}</nav><div class="_7h8s"><p>${text}</p></div>`;
  expect(extractPublicHtml(meta, "https://ai.meta.com/blog/original/")).toBe(text.trim());
  const links = parseDiscovery({ url: "https://a16z.com/ai/" } as SourceFeed, '<header><a href="/legal-information">Site header item</a></header><script><a href="/template">Fake template</a></script><a :href="modalAnnouncement?.permalink">Read More</a><a data-href="bad-url">Data attribute only</a><a href="/real-ai-paper">Real AI paper</a>');
  expect(links).toEqual([{ url: "https://a16z.com/real-ai-paper", title: "Real AI paper" }]);
  expect(extractPublicHtml(`<div class="ltx_page_content"><article class="ltx_document"><p>${text}</p></article></div>`, "https://arxiv.org/html/2401.12345")).toBe(text.trim());
});

test("ACL discovery follows only two recent event tables and reads PDFs instead of abstracts", async () => {
  const feed = sourceCatalog.find(item => item.id === "acl")!.data, calls: string[] = [];
  const links = await discoverFeed(feed, undefined, async url => {
    calls.push(url);
    return { url, contentType: "text/html", bytes: Buffer.from(url === feed.url ? '<a href=/events/acl-2024/>2024</a><a href=/events/emnlp-2026/>2026</a><a href=/events/acl-2026/>2026</a>' : '<a href=/2026.acl-long.12/>A complete paper on LLM evaluation and limits</a><a href=/people/example/>Researcher profile</a>') };
  });
  expect(calls).toEqual([feed.url, "https://aclanthology.org/events/emnlp-2026/", "https://aclanthology.org/events/acl-2026/"]);
  expect(links.map(link => link.url)).toEqual(["https://aclanthology.org/2026.acl-long.12/"]);
  let requested = "";
  const text = "Actual complete NLP paper with experiment conditions and limitations. ".repeat(3);
  const doc = await readPublicDocument(links[0].url, undefined, async url => { requested = url; return { url, contentType: "application/pdf", bytes: pdfFixture(text) }; });
  expect(requested).toBe("https://aclanthology.org/2026.acl-long.12.pdf"); expect(doc.pageTexts).toHaveLength(1);
});
