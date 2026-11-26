"use client";
import { useEffect, useRef, useState } from "react";
import { generationChannels } from "../../lib/studio/generation";
import type { SavedComposition } from "../../lib/studio/composition";
import { studioRequest } from "./api";
import RichArticleBody from "./RichArticleBody";
import TopicTags from "./TopicTags";
import CopyContentButton from "./CopyContentButton";
import { wechatArticleBody, defaultChannelFooters, type ChannelFooters } from "../../lib/studio/wechat-footer";

type PreviewData = { title: string; shortTitle: string; shortBody?: string; body: string; contentRevision: number; contentHash: string; coverTitleNeedsReview?: boolean; layout: { revision: number; data: SavedComposition } | null };
const url = (id: string) => `/api/studio/assets/${encodeURIComponent(id)}`;

function copyArticleHtml(article: HTMLElement | null, wechat: boolean) {
  if (!article) return;
  const copy = article.cloneNode(true) as HTMLElement;
  copy.querySelectorAll("button, video, .ds-preview-platform, .ds-preview-placeholder, .ds-preview-byline, .ds-preview-directions, .ds-actions, .ds-muted, [role=status], .ds-preview-cover-missing").forEach(node => node.remove());
  if (wechat) {
    for (const heading of copy.querySelectorAll<HTMLElement>(".ds-rich-article-body :is(h1,h2,h3,h4,h5,h6)")) {
      const level = Number(heading.tagName[1]);
      const style = { fontSize: `${Math.max(16, 24 - level * 2)}px`, fontWeight: "700", lineHeight: "1.5", color: "#202738" };
      Object.assign(heading.style, style, { margin: "24px 0 12px" });
      // Carry the emphasis with the text if a paste target normalizes the heading block.
      const emphasis = heading.ownerDocument.createElement("strong");
      Object.assign(emphasis.style, style);
      emphasis.append(...heading.childNodes);
      heading.append(emphasis);
    }
  }
  return copy.innerHTML;
}

export default function ChannelPreview({ projectId, revision, title, shortTitle, shortBody = "", body, topics = [] }: { projectId: string; revision: number; title: string; shortTitle: string; shortBody?: string; body: string; topics?: string[] }) {
  const article = useRef<HTMLElement>(null);
  const [channel, setChannel] = useState<keyof typeof generationChannels>("wechat"), [data, setData] = useState<PreviewData>(), [error, setError] = useState(""), [card, setCard] = useState(0), [orientation, setOrientation] = useState<"landscape" | "portrait">("portrait");
  const [footers, setFooters] = useState<ChannelFooters>(defaultChannelFooters), [footerReady, setFooterReady] = useState(false);
  useEffect(() => { let active = true; studioRequest<ChannelFooters>("/channel-footers").then(value => { if (active) { setFooters(value); setFooterReady(true); } }).catch(() => { if (active) setError("无法读取渠道结尾设置，请刷新重试。"); }); return () => { active = false; }; }, []);
  useEffect(() => { let active = true, loading = false; const load = () => { if (loading) return; loading = true; return studioRequest<PreviewData>(`/projects/${projectId}/composition`).then(value => { if (active) { setData(value); setError(""); } }).catch(error => { if (active) setError(error.message); }).finally(() => { loading = false; }); }; void load(); const timer = setInterval(() => void load(), 4000); return () => { active = false; clearInterval(timer); }; }, [projectId, revision]);
  const saved = data?.layout?.data.projectId === projectId ? data.layout.data : undefined;
  const stale = Boolean(saved && (saved.stale || data?.contentRevision !== revision || saved.contentHash !== data?.contentHash || data?.body !== body || data?.title !== title || data?.shortTitle !== shortTitle));
  const layout = !stale ? saved?.value : undefined, cards = layout?.cards ?? [], current = Math.min(card, Math.max(0, cards.length - 1));
  const video = layout?.videos?.[orientation], videoMode = channel === "channels" || channel === "douyin";
  const previewBody = channel === "xiaohongshu" ? shortBody : body;
  const footer = channel === "wechat" || channel === "toutiao" ? footers[channel] : "";
  const image = (id: string, caption?: string) => <figure key={id}><img src={url(id)} alt={caption || "作品配图"}/>{caption && <figcaption>{caption}</figcaption>}</figure>;
  return <section className="ds-preview-workspace" aria-label="渠道预览"><div className="ds-preview-channels" role="group" aria-label="预览渠道">{Object.entries(generationChannels).map(([key, label]) => <button key={key} aria-pressed={key === channel} onClick={() => setChannel(key as typeof channel)}>{label}</button>)}</div><div className="ds-actions">{footerReady ? <CopyContentButton key={channel} html={() => copyArticleHtml(article.current, channel === "wechat")} text={[(videoMode || channel === "xiaohongshu") ? shortTitle || title : title, wechatArticleBody(previewBody, footer), topics.map(tag => `#${tag}`).join(" ")].filter(Boolean).join("\n\n")}/> : <span>正在读取渠道结尾设置…</span>}</div><p className="ds-muted">小红书使用短正文，其他渠道使用完整正文；切换预览不触发小墨或生成任务。平台实际发布效果可能不同。</p>{error && <p role="alert" className="ds-error">{error}</p>}{!stale && data?.coverTitleNeedsReview && <p className="ds-muted" role="status">标题已修改，现有封面图片仍保留原有文字，请检查是否需要重新生成。</p>}{stale && <p className="ds-muted" role="status">正文或素材已有更新，旧排版暂不展示；请让小墨重新关联素材。</p>}<article ref={article} className={`ds-channel-preview ds-preview-${channel}`}>
    <div className="ds-preview-platform">{generationChannels[channel]} · 预览</div>
    {videoMode ? <><div className="ds-preview-directions">{(["portrait", "landscape"] as const).map(value => <button key={value} aria-pressed={orientation === value} onClick={() => setOrientation(value)}>{value === "portrait" ? "竖版 9:16" : "横版 16:9"}</button>)}</div>{video ? <video key={video.assetId} src={url(video.assetId)} poster={url(video.coverAssetId)} controls playsInline preload="metadata" style={{ aspectRatio: orientation === "portrait" ? "9 / 16" : "16 / 9" }}/> : <div className="ds-preview-placeholder">尚未关联{orientation === "portrait" ? "竖版" : "横版"}视频与封面</div>}<h2>{shortTitle || title}</h2><p className="ds-preview-plain">{body}</p></> : channel === "xiaohongshu" ? <>{cards.length ? <><div className="ds-preview-carousel">{image(cards[current], `贴图 ${current + 1}`)}</div><div className="ds-actions"><button disabled={!current} onClick={() => setCard(current - 1)}>上一张</button><span>{current + 1} / {cards.length}</span><button disabled={current >= cards.length - 1} onClick={() => setCard(current + 1)}>下一张</button></div></> : layout?.coverPortrait ? image(layout.coverPortrait, "竖版封面") : <div className="ds-preview-placeholder">尚未关联贴图或竖版封面</div>}<h2>{shortTitle || title}</h2>{shortBody.trim() ? <p className="ds-preview-plain">{shortBody}</p> : <p className="ds-muted" role="status">尚未生成短正文，请在创作内容中生成“短正文”或在文章页编辑。</p>}<small className="ds-muted" role={Array.from(shortBody).length >= 1000 ? "alert" : undefined}>短正文 {Array.from(shortBody).length} / 999 字</small></> : <><h1>{title || "作品标题"}</h1><div className="ds-preview-byline">{channel === "wechat" ? "原创 · 作者" : channel === "toutiao" ? "作者 · 原创内容" : "作品正文"}</div>{(channel === "toutiao" ? layout?.coverToutiao : layout?.coverLandscape) ? <div className="ds-preview-article-cover" aria-label={`${generationChannels[channel]}封面`}>{image((channel === "toutiao" ? layout!.coverToutiao : layout!.coverLandscape)!, `${generationChannels[channel]}封面`)}</div> : (channel === "wechat" || channel === "toutiao") && <div className="ds-preview-cover-missing" role="status">尚未关联对应渠道封面；请生成公众号宽幅封面或头条文章封面。</div>}{(channel === "wechat" || channel === "toutiao") && !layout?.richArticle?.length && <p className="ds-muted" role="status">尚未关联正文插图；生成“图文”后将在段落间展示配图。</p>}<RichArticleBody body={body} illustrations={layout?.richArticle}/>{footerReady && footer.trim() && body.trim() && !body.includes(footer) && <section className="ds-wechat-footer"><hr/>{footer.split("\n").map((paragraph, index) => <p key={index}>{paragraph || "\u00a0"}</p>)}</section>}</>}
    <TopicTags topics={topics}/>
  </article></section>;
}
