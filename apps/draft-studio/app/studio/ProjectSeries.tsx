import type { ProjectSeries as SeriesIdentity } from "../../lib/studio/project-series";

export default function ProjectSeries({ series }: { series?: SeriesIdentity | null }) {
  if (!series) return null;
  return <div className="ds-project-series" aria-label="系列归属">
    <div><span>系列：{series.title}</span><span className="ds-project-series-sequence">第 {series.sequence} 期</span></div>
    {series.chapter && <p>大纲标题：{series.chapter}</p>}
  </div>;
}
