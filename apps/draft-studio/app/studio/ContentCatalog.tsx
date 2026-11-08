"use client";
import { useEffect, useState } from "react";
import { generationOutputs, outputHints, type OutputKind } from "../../lib/studio/generation";
import type { SavedComposition } from "../../lib/studio/composition";
import { studioRequest } from "./api";
import { AssetPreview } from "./AssetPreview";
import RichArticleBody from "./RichArticleBody";
import TopicTags from "./TopicTags";
import CopyContentButton from "./CopyContentButton";

export default function ContentCatalog({ projectId, revision, title, shortTitle, shortBody = "", summary = "", body, topics = [], onGenerate, onEdit, onPreview }: { projectId: string; revision: number; title: string; shortTitle: string; shortBody?: string; summary?: string; body: string; topics?: string[]; onGenerate: (kind: OutputKind) => void; onEdit: () => void; onPreview: () => void }) {
  const [data, setData] = useState<{ title: string; shortTitle: string; shortBody?: string; summary?: string; body: string; contentRevision: number; contentHash: string; layout: { data: SavedComposition } | null }>(), [error, setError] = useState("");
  useEffect(() => { let active = true, loading = false; const load = () => { if (loading) return; loading = true; return studioRequest<{ title: string; shortTitle: string; shortBody?: string; summary?: string; body: string; contentRevision: number; contentHash: string; layout: { data: SavedComposition } | null }>(`/projects/${projectId}/composition`).then(result => { if (active) { setData(result); setError(""); } }).catch(error => { if (active) setError(error.message); }).finally(() => { loading = false; }); }; void load(); const timer = setInterval(() => void load(), 4000); return () => { active = false; clearInterval(timer); }; }, [projectId, revision]);
  const layout = data?.layout?.data.projectId === projectId ? data.layout.data : undefined;
  const outdated = Boolean(layout && (layout.stale || data?.contentRevision !== revision || layout.contentHash !== data?.contentHash || data?.title !== title || data?.shortTitle !== shortTitle || data?.body !== body));
  const value = layout?.value;
  function ids(kind: OutputKind): string[] {
    if (kind === "rich_article") return [...(value?.coverLandscape ? [value.coverLandscape] : []), ...(value?.richArticle?.map(item => item.assetId) ?? [])];
    if (kind === "cards") return value?.cards ?? [];
    if (kind === "cover_landscape") return value?.coverLandscape ? [value.coverLandscape] : [];
    if (kind === "cover_toutiao_list") return value?.coverToutiaoList ? [value.coverToutiaoList] : [];
    if (kind === "cover_toutiao") return value?.coverToutiao ? [value.coverToutiao] : [];
    if (kind === "cover_portrait") return value?.coverPortrait ? [value.coverPortrait] : [];
    const video = kind === "video_landscape" ? value?.videos?.landscape : kind === "video_portrait" ? value?.videos?.portrait : undefined;
    return video ? [video.assetId, video.coverAssetId] : [];
  }
  return <section aria-label="创作内容"><div className="ds-heading"><div><h2>一份作品，多种表达</h2><p className="ds-muted">内容独立制作，按需重新生成。切换渠道预览不会重复创作。</p></div></div>{error && <p role="alert" className="ds-error">{error}</p>}<div className="ds-content-catalog">{(Object.keys(generationOutputs) as OutputKind[]).map(kind => {
    const media = ids(kind), text = kind === "title" ? title : kind === "short_title" ? shortTitle : kind === "summary" ? summary : kind === "short_text" ? shortBody : kind === "text" ? body : "", stale = Boolean(media.length && outdated), available = Boolean(text || media.length || kind === "topics" && topics.length);
    const missing = kind === "rich_article" && (available || body.trim()) ? !body.trim() ? "缺少正文" : !value?.richArticle?.length ? "缺少插图" : !value.coverLandscape ? "缺少封面" : null : null;
    return <article className={`ds-content-tile${kind === "rich_article" ? " ds-rich-article-tile" : ""}`} key={kind}><div className="ds-heading"><h3>{generationOutputs[kind]}</h3><span className="ds-tag">{stale ? "待更新" : missing || (available ? "已有内容" : "待创作")}</span></div><p className="ds-muted">{outputHints[kind]}</p>{text && <p className="ds-content-excerpt">{text}</p>}{kind === "topics" && <TopicTags topics={topics}/>}
      {kind === "rich_article" ? <>
        {outdated && <p className="ds-muted" role="status">正文已更新，旧插图位置暂不展示；请让小墨重新排版。</p>}
        <div className="ds-rich-article-document" role="region" aria-label="图文正文与插图位置" tabIndex={0}>
          <h2>{title || "作品标题"}</h2>
          {!outdated && value?.coverLandscape && <figure className="ds-rich-article-cover"><small className="ds-rich-image-position">封面 · 独立于正文插图</small><AssetPreview asset={{ id: value.coverLandscape, title: "图文封面", role: "cover", mime: "image/png" }}/></figure>}
          <RichArticleBody body={body} illustrations={!outdated ? value?.richArticle : undefined} showPositions/>
        </div>
        {!outdated && !value?.richArticle?.length && <p className="ds-muted">尚未编排正文插图，生成图文后会在对应段落间展示。</p>}
      </> : <>{media.length > 0 && !stale && <div className="ds-content-media">{media.slice(0, 3).map((id, index) => <AssetPreview key={id} asset={{ id, title: generationOutputs[kind], role: "", mime: kind.startsWith("video_") && index === 0 ? "video/mp4" : "image/png" }}/>)}</div>}{media.length > 3 && <small>共 {media.length} 张</small>}</>}
      <div className="ds-actions"><button onClick={() => onGenerate(kind)}>{available ? "重新生成" : "生成"}</button>{(text || kind === "topics" && topics.length > 0) && <CopyContentButton text={kind === "topics" ? topics.map(tag => `#${tag}`).join(" ") : text}/>}{(text || kind === "topics") && <button onClick={onEdit}>编辑</button>}{media.length > 0 && <button onClick={onPreview}>预览</button>}</div></article>;
  })}</div></section>;
}
