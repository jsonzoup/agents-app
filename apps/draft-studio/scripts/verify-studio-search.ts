import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { StudioSettings } from "../lib/studio/settings";
import { searchWeb, searchEndpoints } from "../lib/studio/search";
import { StudioError } from "../lib/studio/repository";

const home = await mkdtemp(path.join(tmpdir(), "draft-live-search-"));
try {
  const settings = await new StudioSettings(home).snapshot();
  const results = [];
  for (const provider of ["duckduckgo", ...(process.argv.includes("--deepseek") ? ["deepseek"] : [])] as (keyof typeof searchEndpoints)[]) {
    settings.search = { model: provider, url: searchEndpoints[provider], apiKey: "" };
    const start = Date.now();
    try {
      const result = await searchWeb({ query: "DeepSeek official news" }, settings, new AbortController().signal);
      results.push({ provider, status: "passed", durationMs: Date.now() - start, count: result.leads.length, leads: result.leads, warnings: result.warnings });
    } catch (error) {
      results.push({ provider, status: "unavailable", durationMs: Date.now() - start, code: error instanceof StudioError ? error.code : "FAILED", reason: error instanceof StudioError ? error.message : "连接测试失败" });
    }
  }
  const report = { checkedAt: new Date().toISOString(), isolatedHome: true, modelGenerations: 0, results };
  await writeFile("SEARCH_VERIFICATION.json", JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report));
} finally { await rm(home, { recursive: true, force: true }); }
