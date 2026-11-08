"use client";
import type { Composition } from "../../lib/studio/composition";
import CopilotMarkdown from "../CopilotMarkdown";

/** The saved paragraph positions are shared by the work view and channel previews. */
export default function RichArticleBody({ body, illustrations = [], showPositions = false }: { body: string; illustrations?: Composition["richArticle"]; showPositions?: boolean }) {
  const paragraphs = body.split(/\n\s*\n/).filter(value => value.trim());
  if (!paragraphs.length) return <p className="ds-muted">正文生成后将在这里显示。</p>;
  return <div className="ds-rich-article-body">{paragraphs.map((paragraph, index) => <div key={index} data-paragraph={index + 1}>
    <CopilotMarkdown text={paragraph}/>
    {illustrations.filter(item => item.afterParagraph === index + 1).map((item, imageIndex) => <figure key={`${item.assetId}:${imageIndex}`} data-after-paragraph={item.afterParagraph}>
      {showPositions && <small className="ds-rich-image-position">插图 · 第 {item.afterParagraph} 段后</small>}
      <img src={`/api/studio/assets/${encodeURIComponent(item.assetId)}`} alt={item.caption || "正文插图"} loading="lazy"/>
      {item.caption && <figcaption>{item.caption}</figcaption>}
    </figure>)}
  </div>)}</div>;
}
