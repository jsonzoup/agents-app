import { z } from "zod";
import { researchHandoffSchema } from "./editorial-contract";
import { createHash } from "node:crypto";
import { StudioRepository, StudioError } from "./repository";

export const digest = (value: unknown) => createHash("sha256").update(typeof value === "string" || value instanceof Uint8Array ? value : JSON.stringify(value)).digest("hex");
export const lenses = ["researcher", "product", "investor", "developer", "ceo", "educator", "enthusiast"] as const;
export const discoveries = ["change", "contradiction", "mechanism", "distribution", "ignored", "reverse_evidence"] as const;
export const researchBudget = { documents: 60, questions: 8, searchesPerQuestion: 6, readsPerQuestion: 8, topics: 6, concurrency: 2, supplementalReserve: 12 };
export const evidenceSchema = z.object({ documentId: z.string(), documentVersion: z.number().int().positive(), paragraphId: z.string(), quote: z.string().min(1), start: z.number().int().nonnegative().optional(), end: z.number().int().positive().optional(), page: z.number().int().positive().optional() }).strict();
export type EvidenceRef = z.infer<typeof evidenceSchema>;
export type DocumentVersion = { documentId: string; version: number; title: string; url: string; publisher: string; canonicalUrl: string; hash: string; independenceKey: string; text: string; paragraphs: { id: string; text: string; page?: number }[]; fetchedAt: string; publishedAt?: string; modifiedAt?: string; author?: string; originalUrl?: string; visibility?: "public" };
export const briefSchema = z.object({ editorial: researchHandoffSchema, question: z.string().min(5), thesis: z.string().min(10).describe("当前论点；假设、结论应在这里表达，不使用 hypothesis、conclusion 或 falsification 等研究问题字段。"), mechanism: z.string().min(10), readerValue: z.string().min(10), readerSituation: z.string().min(5),
  method: z.enum(discoveries), connectionReason: z.string().min(10), alternatives: z.array(z.string()).min(1), bounds: z.array(z.string()).min(1).describe("明确不作结论的范围、样本与时间限制；不能据此掩盖支撑当前论点所缺的证据。"), gaps: z.array(z.string()).describe("仍会影响当前论点成立的缺失证据；有此类缺口不能入池。已明确排除的范围写 bounds，不把研究局限一律当成尚未解决的证据缺口。"),
  supports: z.array(evidenceSchema).min(1), refutes: z.array(evidenceSchema), searchHistory: z.array(z.object({ query: z.string(), urls: z.array(z.string()), reason: z.string() })),
  titles: z.array(z.object({ text: z.string().min(5), reason: z.string().min(5) })).length(3), lenses: z.array(z.enum(lenses)).min(1),
  kind: z.enum(["analysis", "official_announcement"]), sourceAttribution: z.string().optional(), status: z.enum(["accepted", "needs_research", "rejected"]), decisionReason: z.string().min(5),
  questionIds: z.array(z.string().min(1)).max(8).optional(), claimIds: z.array(z.string().min(1)).max(100).optional(),
  topics: z.array(z.string().min(1).max(100)).max(20).optional(),
}).strict();
export type ResearchBrief = z.infer<typeof briefSchema>;
export function canonicalUrl(raw: string) {
  const url = new URL(raw); url.hash = "";
  if (!["https:", "http:"].includes(url.protocol) || url.username || url.password) throw new StudioError("BAD_URL", "资料链接无效。", 400);
  for (const key of [...url.searchParams.keys()]) if (/^(utm_.+|fbclid|gclid|msclkid)$/i.test(key)) url.searchParams.delete(key);
  url.searchParams.sort(); return url.toString();
}
export function archiveDocument(repo: StudioRepository, input: { url: string; title: string; publisher: string; text: string; pageTexts?: string[]; originalUrl?: string; publishedAt?: string; modifiedAt?: string; author?: string }) {
  return repo.transaction(() => {
  const url = canonicalUrl(input.url), id = digest(url).slice(0, 24), hash = digest(input.text);
  repo.assertActive("document", id);
  const previous = repo.get<{ latest: number; hash: string }>("document", id);
  if (previous?.data.hash === hash) return repo.get<DocumentVersion>("document_version", `${id}:${previous.data.latest}`)!;
  const version = (previous?.data.latest ?? 0) + 1;
  const paragraphs: DocumentVersion["paragraphs"] = [];
  for (const [page, text] of (input.pageTexts ?? [input.text]).entries()) {
    for (const [index, paragraph] of text.split(/\n\s*\n/).map(value => value.trim()).filter(Boolean).entries()) {
      paragraphs.push({ id: `p${page + 1}-${index + 1}-${digest(paragraph).slice(0, 10)}`, text: paragraph, ...(input.pageTexts ? { page: page + 1 } : {}) });
    }
  }
  const doc: DocumentVersion = { documentId: id, version, title: input.title, url, canonicalUrl: url, publisher: input.publisher, hash, independenceKey: input.originalUrl ? digest(canonicalUrl(input.originalUrl)) : digest(input.text.normalize("NFKC").replace(/\s+/g, " ").trim()), text: input.text, paragraphs, fetchedAt: new Date().toISOString(), visibility: "public", ...(input.originalUrl ? { originalUrl: canonicalUrl(input.originalUrl) } : {}), ...(input.publishedAt && Number.isFinite(Date.parse(input.publishedAt)) ? { publishedAt: new Date(input.publishedAt).toISOString() } : {}), ...(input.modifiedAt && Number.isFinite(Date.parse(input.modifiedAt)) ? { modifiedAt: new Date(input.modifiedAt).toISOString() } : {}), ...(input.author ? { author: input.author } : {}) };
  return repo.transaction(() => {
    const saved = repo.put("document_version", `${id}:${version}`, doc, 0);
    repo.put("document", id, { title: input.title, url, latest: version, hash, status: "archived" }, previous?.revision ?? 0);
    return saved;
  });
  });
}
export function validateEvidence(repo: StudioRepository, raw: unknown, lookup?: (id: string) => DocumentVersion | undefined): EvidenceRef {
  const ref = evidenceSchema.parse(raw);
  const versionId = `${ref.documentId}:${ref.documentVersion}`;
  const document = lookup ? lookup(versionId) : repo.get<DocumentVersion>("document_version", versionId)?.data;
  const paragraph = document?.paragraphs.find(item => item.id === ref.paragraphId);
  if (!paragraph || !paragraph.text.includes(ref.quote)) {
    // Suggest only a unique whitespace-equivalent span; never silently alter evidence.
    const words = ref.quote.trim().split(/\s+/u).filter(Boolean);
    const pattern = words.map(word => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("\\s+");
    const matches = paragraph && words.length ? [...paragraph.text.matchAll(new RegExp(pattern, "gu"))] : [];
    const suggestion = matches.length === 1 ? matches[0][0] : undefined;
    throw new StudioError("INVALID_EVIDENCE", `引用不存在于指定原文版本和段落中：${ref.documentId}:${ref.documentVersion}/${ref.paragraphId}。${suggestion ? `找到唯一空白差异的原文，请使用此逐字引用：${JSON.stringify(suggestion)}。` : paragraph ? `该段原文开头：${JSON.stringify(paragraph.text.slice(0, 500))}。` : "该段落 ID 不存在。"}先 document_read 读取这个版本及段落，逐字复制连续原句（保留换行、标点和公式），不要改写引用或反复猜测。`, 422, [{ path: "quote", code: "invalid_evidence", message: suggestion ? `请使用原文：${JSON.stringify(suggestion)}` : "引用必须与指定段落的连续原句逐字一致。" }]);
  }
  if ((ref.start === undefined) !== (ref.end === undefined)) throw new StudioError("INVALID_EVIDENCE", "引用偏移必须成对提供。", 422);
  if (ref.start !== undefined && paragraph.text.slice(ref.start, ref.end) !== ref.quote) throw new StudioError("INVALID_EVIDENCE", "引用偏移与原句不一致。", 422);
  if (ref.page !== undefined && paragraph.page !== ref.page) throw new StudioError("INVALID_EVIDENCE", "引用页码不一致。", 422);
  return ref;
}
export function topicGate(repo: StudioRepository, brief: ResearchBrief) {
  const issues: string[] = [];
  const handoff=researchHandoffSchema.safeParse(brief.editorial);
  if(!handoff.success) issues.push("旧研究简报不能进入新流程，请按 editorial-v2 补做研究交接。");
  else {
    const nested=[...handoff.data.horizontal.flatMap(i=>i.evidence),...handoff.data.vertical.flatMap(i=>i.evidence),...handoff.data.findings.flatMap(i=>i.evidence)];
    nested.forEach(ref=>validateEvidence(repo,ref));
    if(handoff.data.unresolved.length)issues.push("研究交接仍有影响判断的未解决问题。");
    const bound=new Set([...brief.supports,...brief.refutes].map(ref=>digest(ref)));
    if(nested.some(ref=>!bound.has(digest(ref))))issues.push("研究交接引用必须进入冻结证据包 supports/refutes。");
    if(!handoff.data.findings.some(f=>f.nature==="public_verified"||f.nature==="user_firsthand"))issues.push("不能仅用推断或模拟作为选题事实依据。");
  }
  const refs = [...brief.supports, ...brief.refutes]; refs.forEach(ref => validateEvidence(repo, ref));
  if (refs.some(ref => repo.isDeleted("document", ref.documentId))) issues.push("选题引用了已从知识库删除的资料，需要更换证据或继续研究。");
  // Versions of one original and whitespace-only syndication do not become
  // independent corroboration. Connected identities collapse transitively.
  const groups: Set<string>[] = [];
  for (const ref of brief.supports) {
    const doc = repo.get<DocumentVersion>("document_version", `${ref.documentId}:${ref.documentVersion}`)!.data;
    const keys = new Set([`url:${doc.canonicalUrl}`, `content:${digest(doc.text.normalize("NFKC").replace(/\s+/g, " ").trim())}`, `origin:${doc.independenceKey}`, ...(doc.originalUrl ? [`url:${doc.originalUrl}`] : [])]);
    const overlap = groups.filter(group => [...keys].some(key => group.has(key)));
    overlap.forEach(group => group.forEach(key => keys.add(key)));
    overlap.forEach(group => groups.splice(groups.indexOf(group), 1)); groups.push(keys);
  }
  if (brief.kind === "analysis" && groups.length < 2) issues.push("分析选题至少需要两个独立证据来源。");
  if (brief.kind === "official_announcement" && !brief.sourceAttribution) issues.push("公告须明确归属，不能外推为独立验证。");
  if (brief.gaps.length) issues.push("仍有证据缺口，需要继续研究。");
  if (brief.titles.some(title => /颠覆一切|彻底取代|所有人都|不看后悔|必将消失/.test(title.text))) issues.push("标题超出可核实边界。");
  return { accepted: brief.status === "accepted" && !issues.length, issues, independentSources: groups.length };
}
export const qualityIssueSchema = z.object({ id: z.string(), severity: z.enum(["blocking", "major", "minor"]), category: z.enum(["fact", "causality", "reader_value", "naturalness", "appropriateness", "visual", "audio", "subtitle", "technical"]), quote: z.string(), locator: z.object({ paragraph: z.string().optional(), sceneId: z.string().optional(), startSeconds: z.number().nonnegative().optional(), endSeconds: z.number().nonnegative().optional() }), reason: z.string(), evidence: z.array(evidenceSchema), fix: z.string(), affected: z.array(z.string()) });
export const reviewSchema = z.object({ contentRevision: z.number().int().positive(), contentHash: z.string(), evidenceHash: z.string(), reviewerSessionId: z.string(), writerSessionId: z.string(), skillLoads: z.array(z.object({ name: z.string(), hash: z.string(), callId: z.string(), success: z.literal(true) })), issues: z.array(qualityIssueSchema), coverage: z.object({ text: z.boolean(), images: z.boolean(), video: z.boolean(), audio: z.boolean(), inspectedAssets: z.array(z.string()), limitations: z.array(z.string()) }), status: z.enum(["passed", "failed", "incomplete"]) });
export function validateReview(raw: unknown) {
  const report = reviewSchema.parse(raw);
  if (report.reviewerSessionId === report.writerSessionId) throw new StudioError("REVIEW_NOT_INDEPENDENT", "写作者不能签发自身的独立审校结果。", 422);
  for (const name of ["grill-with-docs", "humanizer-zh"]) if (!report.skillLoads.some(load => load.name === name)) throw new StudioError("SKILL_NOT_LOADED", `审校缺少 ${name} 的实际加载记录。`, 422);
  if (report.status === "passed" && (!report.coverage.text || report.issues.length)) throw new StudioError("INVALID_REVIEW", "尚有未解决问题或缺少文本检查，不能通过。可选风格偏好不应列入问题。", 422);
  return report;
}
