import { StudioError } from "./repository";

/** Keep PDF.js external in next.config: its native worker is a sibling module. */
export async function extractPdfText(bytes: Uint8Array, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const task = pdfjs.getDocument({ data: new Uint8Array(bytes), useSystemFonts: false, isEvalSupported: false });
  const abort = () => { void task.destroy().catch(() => undefined); };
  signal?.addEventListener("abort", abort, { once: true });
  try {
    signal?.throwIfAborted();
    const pdf = await task.promise;
    if (pdf.numPages > 1000) throw new StudioError("PDF_TOO_LARGE", "PDF 超过单篇 1000 页提取上限。", 422);
    const pageTexts: string[] = [];
    for (let page = 1; page <= pdf.numPages; page++) {
      signal?.throwIfAborted();
      const current = await pdf.getPage(page), content = await current.getTextContent();
      pageTexts.push(content.items.map(item => "str" in item ? item.str + (item.hasEOL ? "\n" : " ") : "").join("").trim());
      current.cleanup();
    }
    signal?.throwIfAborted();
    if (pageTexts.join("").trim().length < 100) throw new StudioError("SCAN_UNSUPPORTED", "扫描 PDF 没有可提取正文，尚不支持作为证据。", 422);
    return pageTexts;
  } catch (error) { signal?.throwIfAborted(); throw error; }
  finally { signal?.removeEventListener("abort", abort); await task.destroy(); }
}
