"use client";
import { useEffect, useState } from "react";
import { studioRequest } from "./api";
import CopilotMarkdown from "../CopilotMarkdown";
import { AssetPreview, assetRoleLabel } from "./AssetPreview";
import { assetCategories, type AssetCategory } from "../../lib/studio/asset-categories";

type Asset = { id: string; data: { title: string; mime: string; role: string; bytes: number; stale: boolean; sourceRevision?: number; narration?: { sceneId: string; sequence: number | null; text: string | null } } };
type Evidence = { documentId: string; documentVersion: number; paragraphId: string; quote: string; title: string; publisher: string; url: string; independenceKey: string; page?: number };
type Bundle = { revision: number; evidenceHash: string; supports: Evidence[]; refutes: Evidence[]; gaps: string[]; brief?:{editorial?:unknown} };
export type Section = { kind: string; value?: { revision: number; data: Record<string, unknown> } };
export function Fields({ value }: { value: unknown }) {
  if (value === null || value === undefined) return null;
  if (typeof value === "string") return <CopilotMarkdown text={value}/>;
  if (typeof value === "number" || typeof value === "boolean") return <span>{String(value)}</span>;
  if (Array.isArray(value)) return <ol className="ds-content-list">{value.map((item, index) => <li key={index}><Fields value={item}/></li>)}</ol>;
  const labels: Record<string, string> = { version:"流程版本",reader:"目标读者",question:"核心问题",valuePromise:"价值承诺",judgment:"核心判断",humanSituation:"真实处境",understandingChange:"理解变化",counterPosition:"最强反方",emotionalBasis:"情绪依据",emotionalMovement:"情绪变化观察",quote:"原句",feeling:"感受",reason:"理由",ending:"结尾",identity:"叙述身份",firsthandEvidence:"亲历依据",titlePromises:"标题承诺",angle:"角度",text:"文字",promise:"承诺",fulfillmentQuote:"正文兑现原句",evidence:"依据",boundary:"边界",selectedTitle:"采用标题",surfacePromises:"各形态承诺",surface:"内容形态",hook:"视频开场",articleConnection:"与文章判断的联系",knowledgeGap:"观众知识缺口",learning:"本幕获得的理解",visualPurpose:"画面解释目的",visual:"画面内容",subtitle:"字幕重点",emotionalReason:"情绪与节奏依据",scopeReason:"研究范围理由",horizontal:"横向比较",vertical:"纵向演变",alternative:"替代方案",difference:"差异",stage:"阶段",change:"变化",findings:"研究发现",claim:"判断",nature:"依据类型",decisionChange:"对读者选择的影响",unresolved:"未解决问题", thesis: "核心判断", readerValue: "读者价值", readerSituation: "读者处境", mechanism: "解释机制", narration: "口播", scenes: "分镜", title: "标题", sceneCode: "场景代码", style: "视觉风格", purpose: "解释职责", bounds: "事实边界", alternatives: "替代解释", duration: "时长（秒）", opening: "开场", development: "展开", turn: "转折", landing: "收束", shareLine: "分享语", commonBelief: "常见看法", counterAngle: "新角度", emotionalArc: "情绪变化", readerMirror: "读者共鸣", sceneAnchor: "生活场景", voiceAnchor: "表达基调" };
  const metadata = new Set(["contentRevision", "contentHash", "evidenceHash", "stale", "invalidatedBy"]);
  return <dl className="ds-fields">{Object.entries(value as Record<string, unknown>).filter(([key]) => !metadata.has(key)).map(([key, item]) => <div key={key}><dt>{labels[key] ?? key}</dt><dd>{key === "sceneCode" ? <pre className="ds-source-code">{String(item)}</pre> : <Fields value={item}/>}</dd></div>)}</dl>;
}
export function SectionPanel({ sections, kinds }: { sections: Section[]; kinds: string[] }) {
  const selected = sections.filter(section => kinds.includes(section.kind) && section.value);
  if (!selected.length) return <p className="ds-empty">小墨保存的创作卡、分镜或视觉说明会显示在这里。</p>;
  return <>{selected.map(section => <section className="ds-card" key={section.kind}><div className="ds-heading"><h3>{{ creative_brief: "创作卡", visual_spec: "视觉说明", video_script: "口播与分镜", scene: "场景工程" }[section.kind]}</h3><span className="ds-tag">{section.value!.data.stale ? "已过期，等待更新" : `版本 ${section.value!.revision}`}</span></div><Fields value={section.value!.data}/></section>)}</>;
}
export function EvidencePanel({ projectId, revision }: { projectId: string; revision: number }) {
  return <ProjectEvidence key={projectId} projectId={projectId} revision={revision}/>;
}
function ProjectEvidence({ projectId, revision }: { projectId: string; revision: number }) {
  const [bundle, setBundle] = useState<Bundle | null>(), [error, setError] = useState("");
  useEffect(() => { let active = true; void studioRequest<{ bundle: Bundle | null }>(`/projects/${projectId}/evidence`).then(result => { if (active) { setBundle(result.bundle); setError(""); } }).catch(error => { if (active) setError(error.message); }); return () => { active = false; }; }, [projectId, revision]);
  if (error) return <p role="alert" className="ds-error">{error}</p>;
  if (!bundle) return <p className="ds-empty">尚未绑定原文证据。小墨研究后会把支持与反证关联到这篇作品。</p>;
  return <section>{Boolean(bundle.brief?.editorial)&&<details className="ds-card"><summary>研究判断与创作交接</summary><Fields value={bundle.brief?.editorial}/></details>}<p className="ds-muted">交接简报版本 {bundle.revision} · {new Set(bundle.supports.map(ref => ref.independenceKey)).size} 组独立依据</p>{([ ["支持依据", bundle.supports], ["反证与限制", bundle.refutes] ] as const).map(([title, refs]) => <section key={title}><h3>{title}</h3>{!refs.length && <p className="ds-muted">尚未登记；这不代表不存在反证。</p>}{refs.map((ref, index) => <article className="ds-card" key={`${ref.documentId}:${ref.paragraphId}:${index}`}><a className="ds-source-link" href={ref.url} target="_blank" rel="noreferrer">{ref.title} ↗</a><small>{ref.publisher} · 原文版本 {ref.documentVersion}{ref.page ? ` · 第 ${ref.page} 页` : ""}</small><blockquote>{ref.quote}</blockquote><small>段落 {ref.paragraphId}</small></article>)}</section>)}{bundle.gaps.length > 0 && <section className="ds-card"><h3>仍需弄清的问题</h3><ul>{bundle.gaps.map(gap => <li key={gap}>{gap}</li>)}</ul></section>}</section>;
}
export function AssetPanel({ projectId, video = false }: { projectId: string; video?: boolean }) {
  return <AssetGroups key={`${projectId}:${video}`} projectId={projectId} video={video}/>;
}
function AssetGroups({projectId, video}: {projectId:string; video:boolean}) {
  const [group,setGroup]=useState(video ? "voice" : "cards"),[part,setPart]=useState("video");
  const groups=video ? [["voice","语音"],["landscape","横版"],["portrait","竖版"],["video_other","待确认方向"]] : [["cards","贴图的插图"],["rich_article","图文的插图"],["article_covers","图文封面"],["article_files","正文与附件"]];
  const parts=group==="voice" ? [["video","音频"],["files","字幕与时间轴"]] : [["video","视频"],["cover","封面"],["files","字幕与工程"],["frames","检查画面"]];
  const category=(group==="voice" ? (part==="files" ? "voice_files" : "voice") : ["landscape","portrait"].includes(group) ? `${group}_${part}` : group) as AssetCategory;
  const media=category==="voice" || category==="video_other" || category.endsWith("_video");
  return <section aria-label={video ? "视频素材分类" : "图文素材分类"}><div className="ds-tabs" aria-label="素材用途">{groups.map(([key,label])=><button key={key} aria-pressed={group===key} onClick={()=>{setGroup(key);setPart("video");}}>{label}</button>)}</div>{video && group!=="video_other" && <div className="ds-tabs" aria-label="视频素材类型">{parts.map(([key,label])=><button key={key} aria-pressed={part===key} onClick={()=>setPart(key)}>{label}</button>)}</div>}<AssetVersions key={`${projectId}:${category}`} projectId={projectId} video={media} category={category}/></section>;
}
function AssetVersions({ projectId, video, category }: { projectId: string; video: boolean; category: AssetCategory }) {
  const [open,setOpen]=useState(false);
  return <><ProjectAssets projectId={projectId} video={video} category={category}/><details className="ds-asset-downloads" onToggle={event=>setOpen(event.currentTarget.open)}><summary>历史版本</summary>{open && <ProjectAssets projectId={projectId} video={video} category={category} history/>}</details></>;
}
function ProjectAssets({ projectId, video, category, history = false }: { projectId: string; video: boolean; category: AssetCategory; history?: boolean }) {
  const [versions,setVersions]=useState<{revision:number;total:number}[]>([]),[selectedVersion,setSelectedVersion]=useState<number>(),[currentRevision,setCurrentRevision]=useState<number>();
  const [assets, setAssets] = useState<Asset[]>([]), [files, setFiles] = useState<Asset[]>([]), [error, setError] = useState(""), [offset, setOffset] = useState(0), [total, setTotal] = useState(0);
  const [fileOffset, setFileOffset] = useState(0), [fileTotal, setFileTotal] = useState(0), [loaded, setLoaded] = useState(false);
  useEffect(() => {
    let active = true, loading = false;
    const load = async () => {
      if (loading) return;
      loading = true;
      const results = await Promise.allSettled([
        studioRequest<{ items: Asset[]; total: number; currentRevision?: number; historyVersions?: {revision:number;total:number}[] }>(`/projects/${projectId}/assets?view=${video ? "video" : "images"}&category=${category}&limit=12&offset=${offset}&scope=${history ? "history" : "current"}${selectedVersion !== undefined ? `&revision=${selectedVersion}` : ""}`),
        studioRequest<{ items: Asset[]; total: number; historyVersions?: {revision:number;total:number}[] }>(`/projects/${projectId}/assets?view=files&category=${category}&limit=10&offset=${fileOffset}&scope=${history ? "history" : "current"}${selectedVersion !== undefined ? `&revision=${selectedVersion}` : ""}`),
      ]);
      loading = false;
      if (!active) return;
      if (results[0].status === "fulfilled") {
        const result = results[0].value;
        setCurrentRevision(result.currentRevision);
        if (history) {
          const fileVersions = results[1].status === "fulfilled" ? results[1].value.historyVersions ?? [] : [];
          const versions = [...new Set([...(result.historyVersions ?? []),...fileVersions].map(v=>v.revision))].sort((a,b)=>b-a).map(revision=>({revision,total:0}));
          setVersions(versions);
          if (versions.length && (selectedVersion === undefined || !versions.some(v=>v.revision===selectedVersion))) { setSelectedVersion(versions[0].revision); setOffset(0); setFileOffset(0); return; }
        }
        if (offset && offset >= result.total) setOffset(Math.max(0, Math.floor((result.total - 1) / 12) * 12));
        setAssets(result.items); setTotal(result.total); setLoaded(true);
      }
      if (results[1].status === "fulfilled") {
        const result = results[1].value;
        if (fileOffset && fileOffset >= result.total) setFileOffset(Math.max(0, Math.floor((result.total - 1) / 10) * 10));
        setFiles(result.items); setFileTotal(result.total);
      }
      setError(results.filter(value => value.status === "rejected").map(value => (value as PromiseRejectedResult).reason.message).join("；"));
    };
    void load(); const timer = setInterval(() => void load(), 5000); return () => { active = false; clearInterval(timer); };
  }, [projectId, video, category, offset, fileOffset, history, selectedVersion]);
  return <>{error && <p className="ds-error" role="alert">{error}</p>}{history && <label>历史内容版本<select aria-label="历史内容版本" value={selectedVersion ?? ""} onChange={event=>{setSelectedVersion(Number(event.target.value));setAssets([]);setFiles([]);setOffset(0);setFileOffset(0);setLoaded(false);}}>{!versions.length && <option value="">暂无历史素材</option>}{versions.map(version=><option key={version.revision} value={version.revision}>{version.revision ? `内容版本 ${version.revision}` : "版本未知"}</option>)}</select></label>}<h3>{history ? "历史" : "当前"}{assetCategories[category].split("/").slice(1).join(" · ")} <small>{!history && currentRevision ? `内容版本 ${currentRevision} · ` : ""}共 {total + fileTotal} 份</small></h3><p className="ds-muted">素材可直接预览；展示不代表审校通过。真实听音尚未验证。</p>{loaded && !assets.length && !fileTotal && <p className="ds-empty">{history ? (versions.length ? "此版本暂无对应素材。" : "暂无历史素材。") : `当前版本暂无${assetCategories[category].split("/").slice(1).join(" · ")}。点击上方“生成／重新生成”选择需要的内容。`}</p>}<div className="ds-asset-grid">{assets.map(asset => <article className="ds-card" key={asset.id}><div className="ds-heading"><h3>{asset.data.narration?.sequence ? `${asset.data.narration.sequence}. ` : ""}{assetRoleLabel(asset.data.role)}</h3>{asset.data.stale && <span className="ds-tag">历史素材 · 需复核</span>}</div><AssetPreview asset={{ id: asset.id, ...asset.data }}/>{asset.data.mime.startsWith("audio/") && <p className="ds-narration-excerpt" title={asset.data.narration?.text || "原口播文案未记录"}>{asset.data.narration?.text || "原口播文案未记录"}</p>}<small>{(asset.data.bytes / 1024).toFixed(1)} KB · 内容版本 {asset.data.sourceRevision ?? "未知"}</small><a className="ds-source-link" href={`/api/studio/assets/${asset.id}`} download>下载素材 ↗</a></article>)}</div>{total > 12 && <div className="ds-actions"><button disabled={!offset} onClick={() => setOffset(Math.max(0, offset - 12))}>上一页素材</button><small>第 {Math.floor(offset / 12) + 1} 页</small><button disabled={offset + 12 >= total} onClick={() => setOffset(offset + 12)}>下一页素材</button></div>}{fileTotal > 0 && <details className="ds-asset-downloads"><summary>附加下载（{fileTotal}）</summary>{files.map(asset => <p key={asset.id}><a href={`/api/studio/assets/${asset.id}`} download>{assetRoleLabel(asset.data.role)} ↗</a>{asset.data.stale && <small> · 历史版本</small>}</p>)}{fileTotal > 10 && <div className="ds-actions"><button disabled={!fileOffset} onClick={() => setFileOffset(Math.max(0, fileOffset - 10))}>上一页文件</button><button disabled={fileOffset + 10 >= fileTotal} onClick={() => setFileOffset(fileOffset + 10)}>下一页文件</button></div>}</details>}</>;
}
