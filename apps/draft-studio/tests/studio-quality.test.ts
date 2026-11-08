import { test, expect } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { StudioRepository } from "../lib/studio/repository";
import { StudioQuality } from "../lib/studio/quality";
import type { validateReview } from "../lib/studio/domain";

test("quality gate stops unchanged repairs, enforces four rounds and does not let stale results pass a new cycle", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "draft-quality-")), repo = new StudioRepository(path.join(home, "db.sqlite")), quality = new StudioQuality(repo);
  const report = (severity: "major" | "minor", count: number, status = "failed") => ({ contentRevision: 1, contentHash: "fixture", evidenceHash: "fixture-evidence", status, issues: Array.from({ length: count }, () => ({ severity })) }) as ReturnType<typeof validateReview>;
  try {
    const generation = quality.begin("p", 1);
    quality.record("p", generation, "r1", report("major", 1), false);
    expect(() => quality.begin("p", 1)).toThrow("已经提交");
    quality.begin("p", 2); quality.record("p", generation, "r2", report("major", 1), false);
    quality.begin("p", 3); quality.record("p", generation, "r3", report("major", 2), false);
    expect(() => quality.begin("p", 4)).toThrow("连续两轮");
    expect(repo.get("quality_candidate", `p:${generation}`)?.data.reportId).toBe("r1");
    expect(() => quality.eligible("p", "r3")).toThrow("未通过");
    quality.reset("p");
    quality.record("p", generation, "old-pass", report("minor", 0, "passed"), false);
    expect(() => quality.eligible("p", "old-pass")).toThrow("未通过");
    const current = quality.begin("p", 5);
    quality.record("p", current, "stale-pass", report("minor", 0, "passed"), true);
    expect(() => quality.eligible("p", "stale-pass")).toThrow("未通过");
    quality.record("p", current, "pass", report("minor", 0, "passed"), false);
    expect(quality.eligible("p", "pass").attempts).toBe(1);
    const bounded = quality.begin("bounded", 1);
    for (let round = 1; round <= 5; round++) {
      if (round > 1) quality.begin("bounded", round);
      quality.record("bounded", bounded, `bounded-${round}`, report("major", 6 - round), false);
    }
    expect(() => quality.begin("bounded", 6)).toThrow("四轮修复");
  } finally { repo.close(); await rm(home, { recursive: true, force: true }); }
});

test("format retries share the original attempt budget and cannot revive a stale or stopped cycle", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "draft-quality-retry-")), repo = new StudioRepository(path.join(home, "db.sqlite")), quality = new StudioQuality(repo);
  try {
    const generation = quality.begin("p", 3);
    expect(() => quality.retryFailed("p", 4, generation)).toThrow("版本未提交");
    expect(quality.retryFailed("p", 3, generation)).toBe(generation);
    expect(quality.retryFailed("p", 3, generation)).toBe(generation);
    expect(() => quality.retryFailed("p", 3, generation)).toThrow("额度");
    expect(repo.get("quality_cycle", "p")?.data.attempts).toBe(1);
    expect(() => quality.begin("p", 3)).toThrow("已经提交");
    quality.begin("p", 4);
    expect(quality.retryFailed("p", 4, generation)).toBe(generation);
    expect(repo.get("quality_cycle", "p")?.data.attempts).toBe(2);
    quality.reset("p");
    expect(() => quality.retryFailed("p", 4, generation)).toThrow("轮次");
  } finally { repo.close(); await rm(home, { recursive: true, force: true }); }
});

test('creative-card revisions get a fresh independent review without resetting the repair budget',async()=>{
 const home=await mkdtemp(path.join(tmpdir(),'draft-card-review-budget-')),repo=new StudioRepository(path.join(home,'db.sqlite')),quality=new StudioQuality(repo);
 try{const generation=quality.begin('p',1,'card-one');expect(()=>quality.begin('p',1,'card-one')).toThrow('已经提交');expect(quality.begin('p',1,'card-two')).toBe(generation);expect(quality.retryFailed('p',1,generation,'card-two')).toBe(generation);expect(repo.get('quality_cycle','p')?.data.attempts).toBe(2);expect(()=>quality.retryFailed('p',1,generation,'unknown-card')).toThrow('版本未提交');}finally{repo.close();await rm(home,{recursive:true,force:true});}
});
