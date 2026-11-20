import { expect, test } from "bun:test";
import { modelToolResult } from "../lib/studio/tool-receipts";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { StudioRepository } from "../lib/studio/repository";
import { StudioService } from "../lib/studio/service";

test("incomplete research_create receipt preserves draft recovery fields", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "research-draft-receipt-")), repo = new StudioRepository(path.join(home, "db.sqlite")), service = new StudioService(home, repo);
  try {
    const { conversation } = service.createResearch("百度战略研究", "baidu");
    const result = await service.tools(conversation).research_create.execute({ brief: { question: "百度下一步做什么？" }, idempotencyKey: "draft" }, new AbortController().signal) as any;
    expect(result.saved).toBe(false); expect(result.draftId).toBeTruthy(); expect(result.issues.length).toBeGreaterThan(0);
    expect(modelToolResult("research_create", result)).toEqual(result);
    const drafts = await service.tools(conversation).research_drafts.execute({ offset: 0 }, new AbortController().signal) as any;
    expect(drafts.items[0].draftId).toBe(result.draftId);
  } finally { await service.close(); repo.close(); await rm(home, { recursive: true, force: true }); }
});
