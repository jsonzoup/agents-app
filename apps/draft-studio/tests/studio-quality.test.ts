import { test, expect } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { StudioRepository } from "../lib/studio/repository";
import { StudioQuality } from "../lib/studio/quality";
import { digest, type validateReview } from "../lib/studio/domain";

test("quality gate stops after two reviews and does not let stale results pass a new cycle", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "draft-quality-")), repo = new StudioRepository(path.join(home, "db.sqlite")), quality = new StudioQuality(repo);
  const report = (severity: "major" | "minor", count: number, status = "failed") => ({ contentRevision: 1, contentHash: "fixture", evidenceHash: "fixture-evidence", status, issues: Array.from({ length: count }, () => ({ severity })) }) as ReturnType<typeof validateReview>;
  try {
    const generation = quality.begin("p", 1);
    quality.record("p", generation, "r1", report("major", 1), false);
    expect(() => quality.begin("p", 1)).toThrow("已经提交");
    quality.begin("p", 2); quality.record("p", generation, "r2", report("major", 1), false);
    expect(() => quality.begin("p", 3)).toThrow("第二轮");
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
    for (let round = 1; round <= 2; round++) {
      if (round > 1) quality.begin("bounded", round);
      quality.record("bounded", bounded, `bounded-${round}`, report("major", 6 - round), false);
    }
    expect(() => quality.begin("bounded", 3)).toThrow("第二轮");
  } finally { repo.close(); await rm(home, { recursive: true, force: true }); }
});

test('new messages renew review quotas while preserving only unchanged current approval',async()=>{
 const home=await mkdtemp(path.join(tmpdir(),'draft-review-followup-')),repo=new StudioRepository(path.join(home,'db.sqlite')),quality=new StudioQuality(repo);
 try{
  const card=repo.put('creative_brief','p',{contentRevision:1,stale:false,value:'frozen'},0);
  repo.put('project','p',{contentHash:'content',evidenceHash:'evidence'},0);
  repo.put('quality_report','pass',{projectId:'p',contentRevision:1,contentHash:'content',evidenceHash:'evidence',editorialCardHash:digest(card.data),status:'passed',stale:false},0);
  quality.reset('p');quality.restartForMessage('p');
  expect(quality.eligible('p','pass').attempts).toBe(0);
  repo.put('creative_brief','p',{...card.data,value:'changed'},card.revision);
  quality.restartForMessage('p');expect(()=>quality.eligible('p','pass')).toThrow('未通过');
  repo.put('creative_brief','p',card.data,2);
  repo.put('project','p',{contentHash:'new',evidenceHash:'evidence'},1);
  quality.restartForMessage('p');expect(()=>quality.eligible('p','pass')).toThrow('未通过');
 }finally{repo.close();await rm(home,{recursive:true,force:true});}
});

test("format retries share the original attempt budget and cannot revive a stale or stopped cycle", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "draft-quality-retry-")), repo = new StudioRepository(path.join(home, "db.sqlite")), quality = new StudioQuality(repo);
  try {
    const generation = quality.begin("p", 3);
    expect(() => quality.retryFailed("p", 4, generation)).toThrow("版本未提交");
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

test('review infrastructure failures refund once while valid verdicts and bounded failure stop remain intact',async()=>{
 const home=await mkdtemp(path.join(tmpdir(),'draft-review-refund-')),repo=new StudioRepository(path.join(home,'db.sqlite')),quality=new StudioQuality(repo);
 try{
  const generation=quality.begin('p',11);
  repo.put('job','broken',{kind:'quality_review',ownerId:'p',ownerType:'project',state:'failed',errorCode:'REVIEW_PROTOCOL_LIMIT',input:{generation},config:{}},0);
  quality.begin('p',13);
  expect(repo.get('quality_cycle','p')?.data.attempts).toBe(1);
  quality.reconcileFailures('p');expect(repo.get('quality_cycle','p')?.data.attempts).toBe(1);
  repo.put('job','valid-failed-verdict',{kind:'quality_review',ownerId:'p',ownerType:'project',state:'succeeded',input:{generation},config:{}},0);
  quality.begin('p',15);expect(repo.get('quality_cycle','p')?.data.attempts).toBe(2);
  expect(()=>quality.begin('p',16)).toThrow('两轮');
  repo.put('job','broken-again',{kind:'quality_review',ownerId:'p',ownerType:'project',state:'failed',errorCode:'SKILL_NOT_LOADED',input:{generation},config:{}},0);
  expect(()=>quality.begin('p',17)).toThrow('服务连续两次');
  expect(repo.get('quality_cycle','p')?.data.status).toBe('stopped');
  quality.reset('p');expect(quality.begin('p',18)).not.toBe(generation);
  expect(repo.get('quality_cycle','p')?.data.attempts).toBe(1);
 }finally{repo.close();await rm(home,{recursive:true,force:true});}
});
