"use client";
import { useEffect, useState } from "react";
import { defaultChannelFooters, type ChannelFooters } from "../../lib/studio/wechat-footer";
import { studioRequest } from "./api";

export default function ChannelFooterSettings() {
  const [value, setValue] = useState<ChannelFooters>(defaultChannelFooters), [loaded, setLoaded] = useState(false), [saving, setSaving] = useState(false), [notice, setNotice] = useState("");
  useEffect(() => { let active = true; studioRequest<ChannelFooters>("/channel-footers").then(data => { if (active) { setValue(data); setLoaded(true); } }).catch(error => { if (active) setNotice(`读取失败：${error.message}`); }); return () => { active = false; }; }, []);
  return <form className="ds-card ds-form" onSubmit={async event => {
    event.preventDefault(); if (!loaded || saving) return; setSaving(true); setNotice("");
    try { setValue(await studioRequest<ChannelFooters>("/channel-footers", { method: "PUT", body: JSON.stringify(value) })); setNotice("渠道结尾已保存。"); }
    catch (error) { setNotice(`保存失败：${(error as Error).message}`); } finally { setSaving(false); }
  }}><h2>渠道文章结尾</h2><p className="ds-muted">分别设置公众号和头条的互动提示，用于渠道预览、复制和图文素材导出。留空则不添加。</p>
    {([ ["wechat", "公众号结尾"], ["toutiao", "头条结尾"] ] as const).map(([key, label]) => <label key={key}>{label}<textarea rows={5} maxLength={2000} disabled={!loaded || saving} value={value[key]} onChange={event => setValue(old => ({ ...old, [key]: event.target.value }))}/></label>)}
    <div className="ds-actions"><button className="ds-primary" disabled={!loaded || saving}>{saving ? "正在保存…" : "保存渠道结尾"}</button></div>{notice && <p role="status">{notice}</p>}
  </form>;
}
