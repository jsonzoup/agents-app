import { z } from "zod";
import sharp from "sharp";
import { evidenceSchema, validateEvidence, digest } from "./domain";
import { StudioError, type StudioRepository } from "./repository";
import { type StudioArtifacts } from "./artifacts";

const label = z.string().trim().min(1).max(60);
const common = { title: label, question: z.string().trim().min(1).max(400), caption: z.string().trim().min(1).max(300), schematic: z.boolean(), evidence: z.array(evidenceSchema).max(8) };
export const diagramSchema = z.discriminatedUnion("kind", [
  z.object({ ...common, kind: z.literal("flow"), steps: z.array(z.object({ label, detail: z.string().trim().max(120) }).strict()).min(2).max(8) }).strict(),
  z.object({ ...common, kind: z.literal("comparison"), leftTitle: label, rightTitle: label, rows: z.array(z.object({ label, left: z.string().trim().max(120), right: z.string().trim().max(120) }).strict()).min(1).max(8) }).strict(),
  z.object({ ...common, kind: z.literal("bar"), unit: z.string().trim().max(20), values: z.array(z.object({ label, value: z.number().finite().nonnegative() }).strict()).min(1).max(8) }).strict(),
]);
export type Diagram = z.infer<typeof diagramSchema>;
const escape = (s: string) => s.replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" }[c]!));
function text(s: string, x: number, y: number, size = 28, width = 42) {
  const chars = Array.from(s), lines: string[] = [];
  for (let i = 0; i < chars.length; i += width) lines.push(chars.slice(i, i + width).join(""));
  return `<text x="${x}" y="${y}" font-size="${size}">${lines.map((line, i) => `<tspan x="${x}" dy="${i ? size * 1.4 : 0}">${escape(line)}</tspan>`).join("")}</text>`;
}
/** Finite templates only: no scripts, remote fonts, foreignObject or arbitrary SVG. */
export function diagramSvg(raw: unknown) {
  const value = diagramSchema.parse(raw), width = 1440;
  const count = value.kind === "flow" ? value.steps.length : value.kind === "comparison" ? value.rows.length : value.values.length;
  const rowHeight = value.kind === "comparison" ? 235 : value.kind === "flow" ? 250 : 210;
  const header = 220 + Math.ceil(Array.from(value.question).length / 48) * 35;
  const height = header + count * rowHeight + (value.kind === "comparison" ? 270 : 100);
  let content = text(value.title, 80, 70, 40, 30);
  content += text(value.question, 80, 170, 25, 48);
  if (value.kind === "flow") {
    value.steps.forEach((step, i) => {
      const y = header + i * rowHeight;
      content += `<rect x="100" y="${y}" width="1240" height="212" rx="16" fill="#eaf0ff"/>` + text(`${i + 1}. ${step.label}`, 130, y + 42, 30, 36) + text(step.detail, 130, y + 122, 24, 48);
      if (i < value.steps.length - 1) content += `<path d="M720 ${y + 214} V${y + 242}" stroke="#365fc7" stroke-width="4" marker-end="url(#arrow)"/>`;
    });
  } else if (value.kind === "comparison") {
    content += text(value.leftTitle, 350, header, 28, 16) + text(value.rightTitle, 880, header, 28, 16);
    value.rows.forEach((row, i) => {
      const y = header + 190 + i * rowHeight;
      content += `<rect x="60" y="${y - 30}" width="1320" height="225" rx="12" fill="${i % 2 ? "#f1f5fa" : "#eaf0ff"}"/>` + text(row.label, 80, y + 12, 25, 10) + text(row.left, 350, y + 12, 25, 18) + text(row.right, 880, y + 12, 25, 18);
    });
  } else {
    const max = Math.max(...value.values.map(v => v.value), 1);
    value.values.forEach((item, i) => {
      const y = header + i * rowHeight;
      content += text(item.label, 80, y + 30, 26, 12) + `<rect x="430" y="${y}" width="${item.value / max * 650}" height="42" rx="6" fill="#4269c6"/>` + text(`${item.value} ${value.unit}`, 1100, y + 30, 24, 12);
    });
  }
  content += text(value.schematic ? "解释性示意；示例数值不代表实测结果" : "依据所附原文摘录；数值与单位需核对来源", 80, height - 28, 22, 55);
  return { value, width, height, svg: `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"><defs><marker id="arrow" markerWidth="8" markerHeight="8" refX="5" refY="3" orient="auto"><path d="M0,0 L6,3 L0,6" fill="#365fc7"/></marker></defs><rect width="100%" height="100%" fill="white"/><g fill="#17263e" font-family="Microsoft YaHei, Noto Sans CJK SC, sans-serif">${content}</g></svg>` };
}

export async function saveDiagram(repo: StudioRepository, artifacts: StudioArtifacts, projectId: string, raw: unknown, expectedRevision: number, key: string, signal: AbortSignal) {
  const rendered = diagramSvg(raw), value = rendered.value;
  const check = () => {
    const project = repo.get("project", projectId);
    if (!project || repo.isDeleted("project", projectId) || project.revision !== expectedRevision) throw new StudioError("VERSION_CONFLICT", "正文已改变，请重新核对图解。", 409);
    if (!value.schematic && !value.evidence.length) throw new StudioError("INVALID_EVIDENCE", "事实或实测图解需附原文证据；假设数据须标为 schematic。", 422);
    const briefId = project.data.briefId, briefRevision = project.data.briefRevision;
    const brief = typeof briefId === "string" && typeof briefRevision === "number" ? repo.version<{ supports: unknown[]; refutes: unknown[] }>("brief", briefId, briefRevision) : undefined;
    const bound = new Set([...(brief?.data.supports ?? []), ...(brief?.data.refutes ?? [])].map(ref => digest(ref)));
    for (const ref of value.evidence) {
      if (repo.isDeleted("document", ref.documentId)) throw new StudioError("INVALID_EVIDENCE", "图解资料已删除。", 422);
      validateEvidence(repo, ref);
      if (!bound.has(digest(ref))) throw new StudioError("INVALID_EVIDENCE", "图解证据须属于当前作品的冻结证据包，请先补研绑定。", 422);
    }
    signal.throwIfAborted();
  };
  check();
  const bytes = await sharp(Buffer.from(rendered.svg)).png().toBuffer();
  check();
  const asset = await artifacts.save({ ownerType: "project", ownerId: projectId, bytes, extension: "png", mime: "image/png", role: "illustration", title: value.title, sourceRevision: expectedRevision, width: rendered.width, height: rendered.height, format: "rich_article", idempotencyKey: `diagram:${key}` });
  try { check(); } catch (error) { const current = repo.get("asset", asset.id)!; repo.put("asset", asset.id, { ...current.data, stale: true }, current.revision); throw error; }
  return repo.transaction(() => {
    const old = repo.get("diagram", asset.id);
    if (old && digest(old.data.value) !== digest(value)) throw new StudioError("ARTIFACT_CONFLICT", "图解幂等键已用于其他说明或证据。", 409);
    if (!old) repo.put("diagram", asset.id, { projectId, sourceRevision: expectedRevision, value, renderer: "structured-v1", inspected: false }, 0);
    return { asset, caption: value.caption, question: value.question, inspected: false, note: "已本地渲染并登记；尚未独立看图检查。用 composition_save 绑定正文位置。" };
  });
}
