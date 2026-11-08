"use client";
import { useEffect, useState } from "react";
import { studioRequest } from "./api";
export default function ReviewSettings() {
  const [policy, setPolicy] = useState<{ images: boolean; video: boolean }>(), [error, setError] = useState(""), [saving, setSaving] = useState(false), [notice, setNotice] = useState("");
  useEffect(() => { void studioRequest<{ images: boolean; video: boolean }>("/review-policy").then(setPolicy).catch(e => setError(e.message)); }, []);
  return <section className="ds-card"><h2>创作与审校</h2><p>先保存可查看、可下载的初版，再审校文章。审校停止不会删除初版，也不会阻止继续生成素材。</p><p className="ds-muted">图片和视频审校默认关闭。开启后，同一素材字节版本最多检查一次，不自动反复修图或重做视频。未审校不会标记为已通过。</p>{error && <p role="alert" className="ds-error">{error}</p>}{policy && <form onSubmit={async e => { e.preventDefault(); if (saving) return; setSaving(true); setError(""); try { setPolicy(await studioRequest("/review-policy", { method: "PUT", body: JSON.stringify(policy) })); setNotice("已保存审校设置"); } catch (e) { setError((e as Error).message); } finally { setSaving(false); } }}><div className="ds-form"><label><span><input type="checkbox" checked={policy.images} onChange={e => setPolicy({ ...policy, images: e.target.checked })}/> 图片审校</span></label><label><span><input type="checkbox" checked={policy.video} onChange={e => setPolicy({ ...policy, video: e.target.checked })}/> 视频画面审校</span></label></div><button className="ds-primary" disabled={saving}>{saving ? "正在保存…" : "保存审校设置"}</button>{notice && <p role="status">{notice}</p>}</form>}</section>;
}
