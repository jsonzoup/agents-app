"use client";
import Link from "next/link";
import { useEffect, useState } from "react";
import { ArrowUpRight, Layers, FileText, Globe, Image, Film, ArrowRight, RefreshCw } from "lucide-react";
import type { StudioAnalytics, MetricKey } from "../../lib/studio/analytics";
import { studioRequest, post } from "./api";
import Shell from "./Shell";

const number = (value: number) => value.toLocaleString("zh-CN");
const metrics = [
  { key: "topics", label: "合格选题", href: "/topics", Icon: Layers },
  { key: "articles", label: "已写文章", href: "/projects", Icon: FileText },
  { key: "documents", label: "收集资料", href: "/knowledge", Icon: Globe },
  { key: "images", label: "生成图片素材", href: "/projects", Icon: Image },
  { key: "videos", label: "生成视频", href: "/projects", Icon: Film },
  { key: "sniffs", label: "热点嗅探次数", href: "/knowledge?view=hotspots", Icon: Globe },
  { key: "sniffDocuments", label: "嗅探收录资料", href: "/knowledge?view=hotspots", Icon: FileText },
  { key: "researches", label: "选题研究次数", href: "/research", Icon: Layers },
  { key: "adoptedTopics", label: "已采纳选题", href: "/topics?status=adopted", Icon: FileText },
] as const;

function useAnalytics(days: 7 | 30 | 90) {
  const [data, setData] = useState<StudioAnalytics>(), [error, setError] = useState(""), [refresh, setRefresh] = useState(0), [loading, setLoading] = useState(true);
  useEffect(() => {
    let active = true, inFlight = false;
    const load = async () => {
      if (inFlight) return; inFlight = true;
      try { const result = await studioRequest<StudioAnalytics>(`/analytics?days=${days}`); if (active) { setData(result); setError(""); } }
      catch (error) { if (active) setError((error as Error).message); }
      finally { inFlight = false; if (active) setLoading(false); }
    };
    setLoading(true); void load(); const timer = setInterval(() => { if (document.visibilityState === "visible") void load(); }, 30_000);
    return () => { active = false; clearInterval(timer); };
  }, [days, refresh]);
  return { data, error, loading, reload: () => setRefresh(value => value + 1) };
}
function Trend({ data }: { data: StudioAnalytics }) {
  const [key, setKey] = useState<MetricKey | "tokens">("documents");
  const series = data.daily.map(day => ({ date: day.date, value: key === "tokens" ? day.inputTokens + day.outputTokens : day[key] }));
  const max = Math.max(0, ...series.map(day => day.value)), total = series.reduce((sum, day) => sum + day.value, 0);
  const prior = key === "tokens" ? data.tokens.previousInput + data.tokens.previousOutput : data.previous[key];
  const label = key === "tokens" ? "记录到的 Token" : metrics.find(metric => metric.key === key)!.label;
  const delta = total - prior;
  return <section className="ds-card ds-trend" aria-label="积累趋势"><div className="ds-heading"><div><h2>每天都在积累什么</h2><p className="ds-muted">近 {data.days} 天 · {label} {number(total)} · 较前 {data.days} 天{delta >= 0 ? "增加" : "减少"} {number(Math.abs(delta))}</p></div><select aria-label="趋势指标" value={key} onChange={event => setKey(event.target.value as typeof key)}>{metrics.map(metric => <option key={metric.key} value={metric.key}>{metric.label}</option>)}<option value="tokens">Token 用量</option></select></div>
    <div className="ds-trend-bars" role="img" aria-label={`最近 ${data.days} 天${label}共 ${number(total)}，单日最高 ${number(max)}`}>
      {series.map(day => <div className="ds-trend-column" key={day.date} title={`${day.date} · ${number(day.value)}`}><span style={{ height: `${day.value / Math.max(1, max) * 100}%` }} /></div>)}
    </div><div className="ds-trend-axis"><span>{series[0]?.date}</span><span>UTC · 单日最高 {number(max)}</span><span>{series.at(-1)?.date}</span></div>
    {!total && <p className="ds-muted">这段时间还没有记录到该指标的新增。</p>}
    <details className="ds-analytics-detail"><summary>查看每日数字</summary><div className="ds-table-scroll"><table><caption>{label} · 每日记录</caption><thead><tr><th>日期（UTC）</th><th>数量</th></tr></thead><tbody>{series.map(day => <tr key={day.date}><td>{day.date}</td><td>{number(day.value)}</td></tr>)}</tbody></table></div></details>
  </section>;
}
function TopicPreview({ data }: { data: StudioAnalytics }) {
  return <section className="ds-topic-overview" aria-label="选题池概况"><div className="ds-heading"><div><span className="ds-eyebrow">从发现到表达</span><h2>值得继续的选题</h2><p className="ds-muted">{number(data.totals.topics)} 个合格选题，{number(data.pipeline.unusedTopics)} 个还未开始创作。</p></div><Link href="/topics" className="ds-inline-link">打开选题池 <ArrowRight size={15}/></Link></div>
    {data.topics.length ? <div className="ds-topic-preview-grid">{data.topics.map(topic => <Link className="ds-card ds-topic-preview" key={topic.id} href={`/topics?topicId=${encodeURIComponent(topic.id)}&panel=xiaomo`}><span className="ds-tag">待创作</span><h3>{topic.title}</h3>{topic.thesis && <p>{topic.thesis}</p>}<small>查看依据与研究过程 <ArrowUpRight size={14}/></small></Link>)}</div> : <div className="ds-card"><p>{data.totals.topics ? "现有选题都已关联作品，可以继续创作或开启新研究。" : "小墨还没有产出符合门槛的选题。开启研究后，合格选题会出现在这里。"}</p><Link href={data.totals.topics ? "/projects" : "/research"} className="ds-inline-link">{data.totals.topics ? "继续创作" : "开始研究"} <ArrowRight size={14}/></Link></div>}
    {data.pipeline.historicalTopics > 0 && <p className="ds-muted">另有 {number(data.pipeline.historicalTopics)} 个历史选题待重新研究，未计入合格选题。</p>}
  </section>;
}
export function WorkbenchOverview() {
  const { data, error, loading, reload } = useAnalytics(7);
  if (!data) return <section aria-label="工作概况" className="ds-card">{error ? <p role="alert" className="ds-error">概况加载失败：{error} <button onClick={reload}>重试</button></p> : <p role="status">正在整理选题与创作数据…</p>}</section>;
  return <><div className="ds-heading ds-overview-heading"><h2>小墨的工作概况</h2><Link href="/analytics" className="ds-inline-link">数据分析 <ArrowUpRight size={15}/></Link></div>{error && <p role="alert" className="ds-error">数据暂未刷新：{error}</p>}<div className="ds-home-metrics" aria-busy={loading}>{metrics.slice(0, 3).map(metric => <Link key={metric.key} href={metric.href}><span>{metric.label}</span><strong>{number(data.totals[metric.key])}</strong><small>近 7 天新增 {number(data.recent[metric.key])}</small></Link>)}<Link href="/knowledge?view=wiki"><span>知识实体</span><strong>{number(data.entities.total)}</strong><small>历史待核验 {number(data.entities.historical)}</small></Link></div><TopicPreview data={data}/></>;
}
export default function AnalyticsPage() {
  const [days, setDays] = useState<7 | 30 | 90>(30);
  const { data, error, loading, reload } = useAnalytics(days);
  return <Shell><div className="ds-page ds-analytics"><div className="ds-heading"><div><span className="ds-eyebrow">小墨的创作足迹</span><h1>数据分析</h1><p className="ds-muted">看看研究留下了什么，也看看下一篇作品可以从哪里开始。</p></div><div className="ds-actions"><select aria-label="统计时间范围" value={days} onChange={event => setDays(Number(event.target.value) as typeof days)}><option value={7}>近 7 天</option><option value={30}>近 30 天</option><option value={90}>近 90 天</option></select><button aria-label="刷新数据" onClick={reload} disabled={loading}><RefreshCw size={16}/></button></div></div>
    {error && <p className="ds-error" role="alert">数据加载失败：{error}</p>}{!data && !error && <p role="status">正在汇总实际记录…</p>}
    {data && <div aria-busy={loading}><p className="ds-muted ds-analytics-updated">{loading ? "正在更新所选范围…" : `更新于 ${new Date(data.generatedAt).toLocaleString("zh-CN")}`} · 总量为当前保留的数据，新增按所选时间范围统计</p><div className="ds-metric-grid">{metrics.map(({ key, label, href, Icon }) => <Link key={key} href={href} className="ds-card ds-metric"><span><Icon size={17}/>{label}<ArrowUpRight size={14}/></span><strong>{number(data.totals[key])}</strong><small>本期新增 {number(data.recent[key])} · 上期 {number(data.previous[key])}</small></Link>)}</div>
      <div className="ds-analytics-columns"><Trend data={data}/><section className="ds-card ds-pipeline"><h2>选题走到哪一步了</h2><p className="ds-muted">当前保留的合格选题，按是否关联作品去重。</p><div className="ds-pipeline-number"><strong>{data.totals.topics ? Math.round(data.pipeline.usedTopics / data.totals.topics * 100) + "%" : "—"}</strong><span>已开始创作</span></div><div className="ds-progress-track"><span style={{ width: `${data.totals.topics ? data.pipeline.usedTopics / data.totals.topics * 100 : 0}%` }}/></div><dl><div><dt>还未开始</dt><dd>{number(data.pipeline.unusedTopics)}</dd></div><div><dt>已采纳开始创作</dt><dd>{number(data.pipeline.usedTopics)}</dd></div><div><dt>已有正文的选题</dt><dd>{number(data.pipeline.writtenTopics)}</dd></div><div><dt>已交付的选题</dt><dd>{number(data.pipeline.deliveredTopics)}</dd></div><div><dt>全部作品项目（含直接创作）</dt><dd>{number(data.pipeline.projects)}</dd></div><div><dt>已有正文、尚未交付的作品</dt><dd>{number(data.pipeline.awaitingReview)}</dd></div><div><dt>已交付项目</dt><dd>{number(data.pipeline.delivered)}</dd></div></dl><Link href="/topics" className="ds-inline-link">挑选下一篇 <ArrowRight size={14}/></Link></section></div>
      <section className="ds-card"><h2>研究与知识构建</h2><p className="ds-muted">选题研究 {number(data.totals.researches)} 次，完成 {number(data.research.completed)} 次，其中 {number(data.research.withTopics)} 次产出合格选题。嗅探、审校与维护分开计数。</p><p>原文知识提取：完成 {number(data.knowledgeBuilding.completed)} / {number(data.knowledgeBuilding.total)} 篇 · 待处理 {number(data.knowledgeBuilding.pending)} · 处理中 {number(data.knowledgeBuilding.running)} · 失败 {number(data.knowledgeBuilding.failed)}</p><p className="ds-muted">全文收录不等于已构建知识。小墨分批读取已存原文，提取有原句依据的实体和关系；类别为零表示尚无登记，不代表原文中没有。</p><div className="ds-actions"><button onClick={async () => { try { await post("/knowledge/build", {enabled: !data.knowledgeBuilding.enabled}); reload(); } catch(error) { alert((error as Error).message); } }}>{data.knowledgeBuilding.enabled ? "暂停自动知识构建" : "开启自动知识构建"}</button>{data.knowledgeBuilding.failed > 0 && <button onClick={async () => { try { await post("/knowledge/build", {retryFailed:true}); reload(); } catch(error) { alert((error as Error).message); } }}>重试最近 3 篇失败资料</button>}</div></section>
      <div className="ds-analytics-columns"><section className="ds-card ds-entity-stats"><div className="ds-heading"><h2>知识库正在认识的世界</h2><Link href="/knowledge?view=wiki" className="ds-inline-link">知识 Wiki <ArrowUpRight size={14}/></Link></div><div className="ds-entity-total"><strong>{number(data.entities.total)}</strong><span>登记实体 · {number(data.entities.relations)} 条登记关系</span></div><div className="ds-entity-categories">{data.entities.categories.map(category => <div key={category.label}><span>{category.label}</span><strong>{number(category.count)}</strong></div>)}</div><p className="ds-muted">{number(data.entities.evidenceLinked)} 个实体附有证据引用。历史资料另有 {number(data.entities.historical)} 个实体待核验，未混入上方统计；同名实体合并统计（{data.entities.duplicates} 条重复登记）；证据须能定位到未删除的原文版本。</p><details className="ds-analytics-detail"><summary>历史待核验实体的分类（{number(data.entities.historical)} 个）</summary><div className="ds-entity-categories">{data.entities.historicalCategories.map(category => <div key={category.label}><span>{category.label}</span><strong>{number(category.count)}</strong></div>)}</div></details><Link href="/knowledge?view=graph" className="ds-inline-link">查看知识图谱 <ArrowRight size={14}/></Link></section>
      <section className="ds-card ds-token-stats"><h2>Token 用量</h2><p className="ds-muted">Harness 持久事件中记录到的服务商用量，包含研究、创作与审校。</p><div className="ds-token-pair"><div><span>输入 Token（含已报告缓存）</span><strong>{number(data.tokens.input)}</strong><small>本期 {number(data.tokens.recentInput)}</small></div><div><span>输出 Token</span><strong>{number(data.tokens.output)}</strong><small>本期 {number(data.tokens.recentOutput)}</small></div></div><p className="ds-muted">其中已报告缓存输入 {number(data.tokens.cachedInput)}。{data.tokens.firstRecordedAt ? `记录始于 ${new Date(data.tokens.firstRecordedAt).toLocaleDateString("zh-CN")}。` : "尚无 Harness 用量记录。"}</p><p className="ds-knowledge-notice">{data.tokens.exactTurns} 轮已通过 Harness 完整用量核对；{data.tokens.partialTurns} 轮仅汇总可获得的记录，{data.tokens.unreportedAttempts} 条调用结果缺少有效用量，{data.tokens.incompleteSamples} 条样本缓存口径不完整。以上数字不能视为完整账单，历史缺失不记为已知的零消耗。</p></section></div>
      <section className="ds-card ds-creator-signals"><h2>现在值得关注</h2><ul><li>{data.pipeline.unusedTopics ? `有 ${number(data.pipeline.unusedTopics)} 个合格选题尚未创作，可以先从已有证据包出发。` : "当前没有待创作的合格选题，可以启动新的研究方向。"} <Link href="/topics">查看选题</Link></li><li>{data.pipeline.awaitingReview ? `${number(data.pipeline.awaitingReview)} 个作品已有正文但未交付，值得检查审校与交付进度。` : "当前没有已有正文且尚未交付的作品。"} <Link href="/projects">查看作品</Link></li><li>{data.entities.total === 0 ? "原文已收集不等于知识关系已构建；目前还没有登记实体，可以围绕下一篇作品补充实体与证据关系。" : `${number(data.entities.total - data.entities.evidenceLinked)} 个登记实体尚未附带证据引用，检索时应注意事实边界。`} <Link href="/knowledge?view=wiki">查看知识</Link></li></ul></section>
      <details className="ds-card ds-analytics-detail"><summary>这些数字如何计算</summary><ul>{data.notes.map(note => <li key={note}>{note}</li>)}</ul><p>已写文章表示存在正文，并不代表已完成独立审校。选题转化只表示关联了作品，不表示已写完或传播成功。</p></details>
    </div>}
  </div></Shell>;
}
