"use client";
import { useState } from "react";

export default function ExportAssetsButton({ projectId, disabled }: { projectId: string; disabled?: boolean }) {
  const [busy, setBusy] = useState(false), [error, setError] = useState("");
  async function download(collection?: "article" | "video") {
    setBusy(true); setError("");
    try {
      const response = await fetch(`/api/studio/projects/${encodeURIComponent(projectId)}/assets/export${collection ? `?collection=${collection}` : ""}`);
      if (!response.ok) { const result = await response.json(); throw new Error(result.error || "素材导出失败，请重试。"); }
      const url = URL.createObjectURL(await response.blob()), link = document.createElement("a");
      const encodedName = response.headers.get("content-disposition")?.match(/filename\*=UTF-8''([^;]+)/i)?.[1];
      let filename = "素材.zip";
      if (encodedName) { try { filename = decodeURIComponent(encodedName); } catch { /* Keep the safe fallback. */ } }
      link.href = url; link.download = filename; document.body.append(link); link.click(); link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch (error) { setError((error as Error).message); }
    finally { setBusy(false); }
  }
  return <><button disabled={disabled || busy} onClick={() => void download()} title="导出当前版本，按图文、贴图、视频方向与用途分目录">{busy ? "正在导出…" : "导出所有素材"}</button><button disabled={disabled || busy} onClick={() => void download("article")}>导出图文素材</button><button disabled={disabled || busy} onClick={() => void download("video")}>导出视频素材</button>{error && <span role="alert" className="ds-error">{error}</span>}</>;
}
