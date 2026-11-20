import JSZip from "jszip";
import { StudioError, type StudioRepository } from "./repository";
import type { StudioArtifacts } from "./artifacts";
import type { AssetCategory, AssetCollection } from "./asset-categories";
import type { SavedComposition } from "./composition";
import { defaultChannelFooters, wechatArticleBody, type ChannelFooters } from "./wechat-footer";

const exportFolders: Record<AssetCategory, string> = {
  cards: "图文素材/贴图", rich_article: "图文素材/图文",
  article_covers: "图文素材", article_files: "图文素材",
  voice: "视频素材/语音", voice_files: "视频素材/语音/字幕与时间轴",
  landscape_video: "视频素材/横版", landscape_cover: "视频素材/横版",
  landscape_files: "视频素材/横版/字幕与工程", landscape_frames: "视频素材/横版/检查画面",
  portrait_video: "视频素材/竖版", portrait_cover: "视频素材/竖版",
  portrait_files: "视频素材/竖版/字幕与工程", portrait_frames: "视频素材/竖版/检查画面",
  video_other: "视频素材/待确认方向", delivery: "综合交付附件",
};
const exportRoleNames: Record<string,string> = {summary_delivery:"\u6458\u8981",cover:"封面",video:"视频",article_delivery:"正文",short_body_delivery:"短正文",delivery_bundle:"作品与证据包",delivery_manifest:"交付清单",video_project:"视频工程",video_subtitles:"字幕"};

/** Cross-platform archive name, bounded by UTF-8 bytes for common filesystems. */
export function assetArchiveFilename(title: unknown, collection?: AssetCollection) {
  let stem = String(title ?? "").replace(/[<>:"/\\|?*\x00-\x1f\x7f-\x9f]/g, "_").trim().replace(/[. ]+$/g, "");
  if (!stem || /^\.+$/.test(stem)) stem = "未命名作品";
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(stem)) stem = `_${stem}`;
  const suffix = collection === "article" ? "-图文素材.zip" : collection === "video" ? "-视频素材.zip" : "-素材.zip";
  const encoder = new TextEncoder();
  while (encoder.encode(stem + suffix).length > 220) stem = Array.from(stem).slice(0, -1).join("");
  stem = stem.replace(/[. ]+$/g, "") || "未命名作品";
  return stem + suffix;
}

/** Freeze IDs before reading bytes: pagination must never mix content versions. */
export async function exportProjectAssets(repo: StudioRepository, artifacts: StudioArtifacts, id: string, collection?: AssetCollection) {
  repo.assertActive("project", id);
  const project = repo.get("project", id);
  if (!project) throw new StudioError("NOT_FOUND", "作品不存在。", 404);
  const composition = repo.get<SavedComposition>("composition", id), compositionRevision = composition?.revision;
  const footerSettings = repo.get<ChannelFooters>("channel_footers", "default");
  const layout = composition?.data.contentRevision === project.revision && !composition.data.stale ? composition.data.value : undefined;
  const cardOrder = layout?.cards ?? [];
  const articleOrder = [...(layout?.richArticle ?? [])].sort((a,b) => a.afterParagraph - b.afterParagraph);
  const records = repo.transaction(() => {
    const items = [];
    for (let offset = 0; ; offset += 100) {
      const page = repo.projectAssets(id, { scope: "current", collection, offset, limit: 100 });
      items.push(...page.items);
      if (offset + page.items.length >= page.total || !page.items.length) break;
    }
    return items;
  });
  if (!records.length) throw new StudioError("NO_ASSETS", "当前版本还没有素材，历史版本不会混入导出包。", 422);
  const zip = new JSZip(), manifest = [];
  if ((!collection || collection === "article") && typeof project.data.body === "string" && project.data.body.trim()) {
    const footers = footerSettings?.data ?? defaultChannelFooters;
    zip.file("图文素材/公众号正文.md", `# ${project.data.title}\n\n${wechatArticleBody(project.data.body, footers.wechat)}\n`);
    zip.file("图文素材/头条正文.md", `# ${project.data.title}\n\n${wechatArticleBody(project.data.body, footers.toutiao)}\n`);
  }
  const unplaced = new Map<AssetCategory, number>();
  const usedNames = new Set<string>();
  // Stable fallback for assets not yet placed in the composition; never claim
  // their creation time is their position in the finished content.
  records.sort((a,b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
  for (const entry of records) {
    const { asset, bytes } = await artifacts.read(entry.id);
    const data = asset.data;
    const extension = data.relativePath.split(".").at(-1)?.replace(/[^a-zA-Z0-9]/g, "") || "bin";
    const origin = repo.get<{sequence?:number; narration?:string; sceneId?:string}>("media_provenance", `voice:${entry.id}`)?.data;
    const narration = (entry.data.narration ?? (origin ? {sequence:origin.sequence,text:origin.narration,sceneId:origin.sceneId} : undefined)) as {sequence?: number; text?: string} | undefined;
    const name = exportRoleNames[data.role] ?? (data.title.replace(/gpt(?:[-_ ]*image)?(?:[-_ ]*\d+(?:\.\d+)?)?/gi, "").replace(/[<>:"/\\|?*\x00-\x1f]/g, "_").trim().slice(0, 80) || "素材");
    for (const category of entry.data.categories as AssetCategory[]) {
      const folder = exportFolders[category];
      if (collection && !(folder + "/").startsWith(collection === "article" ? "图文素材/" : "视频素材/")) continue;
      const positions = category === "cards" ? cardOrder.flatMap((assetId,index) => assetId === entry.id ? [{sequence:index+1}] : []) : category === "rich_article" ? articleOrder.flatMap((item,index) => item.assetId === entry.id ? [{sequence:index+1,afterParagraph:item.afterParagraph}] : []) : [];
      const ordered = category === "cards" || category === "rich_article" || category === "voice" || category === "voice_files";
      if (!positions.length) positions.push({sequence: (category === "voice" || category === "voice_files") && Number.isInteger(narration?.sequence) && narration!.sequence! > 0 ? narration!.sequence! : 0});
      for (const position of positions) {
        const sequence = position.sequence || undefined;
        const fallback = ordered && !sequence ? (unplaced.get(category) ?? 0) + 1 : undefined;
        if (fallback) unplaced.set(category, fallback);
        const prefix = sequence ? `${String(sequence).padStart(3,"0")}-` : fallback ? `未编排-${String(fallback).padStart(3,"0")}-` : "";
        const label = category === "cards" ? "贴图" : category === "rich_article" ? "图文插图" : category === "voice" ? "口播" : data.role === "word_timestamps" ? "时间轴" : data.role === "subtitles" ? "字幕" : name;
        const coverName = data.format === "cover_toutiao_list" ? "头条列表缩略图" : data.format === "cover_toutiao" ? "头条文章封面" : data.format === "cover_landscape" ? "公众号封面" : name;
        const stem = `${prefix}${ordered ? label : coverName}`;
        let uniqueStem=stem, suffix=2;
        // Human-readable numeric suffixes also distinguish equal names across extensions.
        while (usedNames.has(`${folder}/${uniqueStem}`.toLowerCase())) uniqueStem=`${stem}${suffix++}`;
        usedNames.add(`${folder}/${uniqueStem}`.toLowerCase());
        const filename = `${folder}/${uniqueStem}.${extension}`;
        zip.file(filename, bytes, { compression: "STORE" });
        manifest.push({ id: entry.id, title: data.title, category, type: folder, path: filename, sequence, ...("afterParagraph" in position ? {afterParagraph:position.afterParagraph} : {}), bytes: bytes.byteLength, sha256: data.sha256, narration });
      }
    }
  }
  // Source data may change while IO is pending; never deliver a mixed snapshot.
  repo.assertActive("project", id);
  if (repo.get("project", id)?.revision !== project.revision || repo.get("composition", id)?.revision !== compositionRevision || repo.get("channel_footers", "default")?.revision !== footerSettings?.revision || records.some(entry => repo.get("asset", entry.id)?.revision !== entry.revision)) throw new StudioError("VERSION_CONFLICT", "导出期间内容、渠道结尾或素材已更新，请重新导出当前版本。", 409);
  manifest.sort((a,b)=>a.type.localeCompare(b.type) || (a.sequence ?? Number.MAX_SAFE_INTEGER) - (b.sequence ?? Number.MAX_SAFE_INTEGER) || a.path.localeCompare(b.path));
  zip.file("素材清单.json", JSON.stringify({ projectId: id, title: project.data.title, contentRevision: project.revision, assets: manifest }, null, 2));
  return { bytes: await zip.generateAsync({ type: "nodebuffer", streamFiles: true }), revision: project.revision, filename: assetArchiveFilename(project.data.title, collection) };
}
