/** Shared by the list and ZIP export. Categories describe use, not file extension. */
export const assetCategories = {
  cards: "图文素材/贴图/插图",
  rich_article: "图文素材/图文/插图",
  article_covers: "图文素材/封面",
  article_files: "图文素材/正文与附件",
  voice: "视频素材/语音/音频",
  voice_files: "视频素材/语音/字幕与时间轴",
  landscape_video: "视频素材/横版/视频",
  landscape_cover: "视频素材/横版/封面",
  landscape_files: "视频素材/横版/字幕与工程",
  landscape_frames: "视频素材/横版/检查画面",
  portrait_video: "视频素材/竖版/视频",
  portrait_cover: "视频素材/竖版/封面",
  portrait_files: "视频素材/竖版/字幕与工程",
  portrait_frames: "视频素材/竖版/检查画面",
  video_other: "视频素材/待确认方向",
  delivery: "综合交付附件",
} as const;
export type AssetCategory = keyof typeof assetCategories;
export type AssetCollection = "article" | "video";
export const categoryKeys = Object.keys(assetCategories) as AssetCategory[];

/** SQL predicates run before COUNT/LIMIT; filtering a single fetched page loses assets. */
export function assetCategorySQL() {
  const field = (key: string) => `json_extract(studio_records.data,'$.${key}')`;
  const mime = field("mime"), role = field("role"), format = field("format");
  const composition = (path: string, array = false) => `EXISTS(SELECT 1 FROM studio_record_versions c${array ? `,json_each(c.data,'$.value.${path}') b` : ""} WHERE c.kind='composition' AND c.id=${field("ownerId")} AND json_extract(c.data,'$.contentRevision')=${field("sourceRevision")} AND ${array ? (path === "cards" ? "b.value" : "json_extract(b.value,'$.assetId')") : `json_extract(c.data,'$.value.${path}')`}=studio_records.id)`;
  const landscape = `(${format} IN ('video_landscape','cover_landscape','cover_toutiao','cover_toutiao_list') OR (coalesce(${format},'') NOT IN ('video_portrait','cover_portrait') AND ${field("width")}>${field("height")}))`;
  const portrait = `(${format} IN ('video_portrait','cover_portrait') OR (coalesce(${format},'') NOT IN ('video_landscape','cover_landscape','cover_toutiao','cover_toutiao_list') AND ${field("height")}>${field("width")}))`;
  const main = `CASE
    WHEN ${mime} LIKE 'audio/%' THEN 'voice'
    WHEN ${role} IN ('subtitles','word_timestamps') THEN 'voice_files'
    WHEN ${format} IN ('video_portrait','video_landscape') OR ${mime} LIKE 'video/%' OR ${role} IN ('video_project','video_subtitles') OR ${role} LIKE 'frame-%' THEN
      CASE WHEN ${landscape} THEN CASE WHEN ${mime} LIKE 'video/%' THEN 'landscape_video' WHEN ${role} LIKE 'frame-%' THEN 'landscape_frames' ELSE 'landscape_files' END
      WHEN ${portrait} THEN CASE WHEN ${mime} LIKE 'video/%' THEN 'portrait_video' WHEN ${role} LIKE 'frame-%' THEN 'portrait_frames' ELSE 'portrait_files' END ELSE 'video_other' END
    WHEN ${format}='cards' OR ${composition("cards", true)} THEN 'cards'
    WHEN ${role}='cover' THEN 'article_covers'
    WHEN ${mime} LIKE 'image/%' OR ${format}='rich_article' OR ${composition("richArticle", true)} THEN 'rich_article'
    WHEN ${role} IN ('delivery_bundle','delivery_manifest') THEN 'delivery'
    ELSE 'article_files' END`;
  const cover = `CASE WHEN ${role}='cover' AND coalesce(${format},'')!='cards' THEN CASE
    WHEN ${composition("videos.landscape.coverAssetId")} OR ${landscape} THEN 'landscape_cover'
    WHEN ${composition("videos.portrait.coverAssetId")} OR ${portrait} THEN 'portrait_cover' END END`;
  return { main, cover };
}
