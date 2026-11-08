"use client";
import { useEffect, useState } from "react";
import { post, studioRequest } from "./api";

type Coverage = { enabled: boolean; total: number; pending: number; running: number; failed: number };
export default function KnowledgeBuildTask() {
  const [coverage, setCoverage] = useState<Coverage>(), [busy, setBusy] = useState(false), [error, setError] = useState(""), [notice, setNotice] = useState("");
  const load = async () => { const data = await studioRequest<{ knowledgeBuilding: Coverage }>("/analytics?days=7"); setCoverage(data.knowledgeBuilding); };
  useEffect(() => { void load().catch(error => setError(error.message)); }, []);
  const act = async (value: { enabled?: boolean; retryFailed?: boolean }) => {
    setBusy(true); setError(""); setNotice("");
    try {
      const result = await post<{ job: { id: string } | null }>("/knowledge/build", value);
      setNotice(result.job ? "已安排一批知识构建，可在工作记录中查看。" : "设置已保存；当前没有可立即安排的批次，或前台工作尚未结束。");
      await load();
    } catch (cause) { setError((cause as Error).message); } finally { setBusy(false); }
  };
  return <section className="ds-card"><h3>默认知识构建</h3><p className="ds-muted">小墨从已收录的原文提取有证据的实体和关系。它按待处理资料自动分批运行，与指定实体的联网研究不同。</p>
    {coverage && <><p>待处理 {coverage.pending} · 处理中 {coverage.running} · 失败 {coverage.failed} · 共 {coverage.total} 篇{!coverage.enabled && " · 已暂停"}</p><div className="ds-actions"><button disabled={busy} onClick={() => void act({ enabled: !coverage.enabled })}>{coverage.enabled ? "暂停自动构建" : "开启自动构建"}</button><button disabled={busy || !coverage.enabled} onClick={() => void act({})}>立即处理待处理资料</button>{coverage.failed > 0 && <button disabled={busy} onClick={() => void act({ retryFailed: true })}>重试最近失败资料</button>}</div></>}
    {notice && <p role="status">{notice}</p>}{error && <p className="ds-error" role="alert">{error}</p>}
  </section>;
}
