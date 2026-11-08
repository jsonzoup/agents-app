import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import net from "node:net";
import { createServer } from "node:http";
import { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";
import JSZip from "jszip";

const home = await mkdtemp(path.join(tmpdir(), "draft-server-smoke-"));
const dist = process.env.DRAFT_STUDIO_DIST_DIR || ".next-refactor-check";
let child;
let searchMock;
try {
  await mkdir(path.join(home, "config"));
  // Explicit empty saved keys override .env.local. No model request or
  // external service is made by this production HTTP smoke test.
  await writeFile(path.join(home, "config", "model-settings.json"), JSON.stringify(Object.fromEntries(["chat", "image", "embedding", "tts", "search", "inspection"].map(name => [name, { model: name === "inspection" ? "" : "isolated-no-provider", url: "http://127.0.0.1:1", apiKey: "" }]))));
  const socket = net.createServer(); await new Promise(resolve => socket.listen(0, "127.0.0.1", resolve));
  const port = socket.address().port; await new Promise(resolve => socket.close(resolve));
  const origin = `http://127.0.0.1:${port}`;
  let output = "";
  child = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "-H", "127.0.0.1", "-p", String(port)], { cwd: process.cwd(), env: { ...process.env, WEKNORA_ENABLED: "false", DRAFT_STUDIO_HOME: home, DRAFT_STUDIO_DIST_DIR: dist, PORT: String(port), NEXT_TELEMETRY_DISABLED: "1" }, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
  for (const stream of [child.stdout, child.stderr]) stream.on("data", bytes => { output = (output + bytes.toString()).slice(-10000); });
  let ready = false;
  for (let attempt = 0; attempt < 120; attempt++) {
    if (child.exitCode !== null) throw new Error("Isolated production server exited before readiness");
    try { if ((await fetch(`${origin}/api/studio/session`)).ok) { ready = true; break; } } catch {}
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  assert(ready, "Isolated production server did not become ready");
  for (const route of ["/studio", "/research", "/topics", "/projects", "/knowledge", "/analytics", "/settings"]) assert.equal((await fetch(origin + route)).status, 200, route);
  const root = await fetch(origin + "/", { redirect: "manual" }); assert.equal(root.status, 307); assert.equal(new URL(root.headers.get("location")).pathname, "/studio");
  for (const days of [7, 30, 90]) {
    const response = await fetch(`${origin}/api/studio/analytics?days=${days}`); assert.equal(response.status, 200);
    const data = await response.json(); assert.equal(data.days, days); assert.equal(data.daily.length, days);
    assert.equal(data.totals.articles, 0); assert.equal(data.tokens.firstRecordedAt, null);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert(!JSON.stringify(data).includes("apiKey"));
  }
  assert.equal((await fetch(`${origin}/api/studio/analytics?days=365`)).status, 422);
  assert.deepEqual(await (await fetch(`${origin}/api/studio/editorial/status`)).json(),{version:"editorial-v2",legacyCompatible:false});
  assert.equal((await fetch(`${origin}/api/generate`,{method:"POST",headers:{"content-type":"application/json"},body:"{}"})).status,410);
  const session = await (await fetch(`${origin}/api/studio/session`)).json();
  const headers = { "content-type": "application/json", origin, "x-draft-studio-token": session.token };
  const hotspotSchedules = await (await fetch(`${origin}/api/studio/hotspot-schedules`)).json();
  assert(hotspotSchedules.items.some(item => item.id === "default"));
  const hotspotTask = { enabled: false, direction: "教育中的 AI", times: ["09:00", "18:00"], promotionThreshold: 10 };
  const savedHotspot = await fetch(`${origin}/api/studio/hotspot-schedules/education`, { method: "PUT", headers, body: JSON.stringify({ value: hotspotTask, expectedRevision: 0 }) });
  assert.equal(savedHotspot.status, 200); assert.equal((await savedHotspot.json()).data.direction, hotspotTask.direction);
  const knowledgeTask = { type: "knowledge", enabled: false, question: "AI", mode: "interval", intervalHours: 24 };
  const savedKnowledge = await fetch(`${origin}/api/studio/research-schedules/entity`, { method: "PUT", headers, body: JSON.stringify({ value: knowledgeTask, expectedRevision: 0 }) });
  assert.equal(savedKnowledge.status, 200); assert.equal((await savedKnowledge.json()).data.type, "knowledge");
  assert.equal((await (await fetch(`${origin}/api/studio/activities?category=knowledge`)).json()).total, 0);
  const voice={stance:"明确事实和边界",readerRelationship:"和读者共同判断",preferred:["具体的解释"],avoid:["虚构的焦虑"],examples:[]};
  assert.equal((await fetch(`${origin}/api/studio/editorial/voice`,{method:"PUT",headers,body:JSON.stringify({value:voice,expectedRevision:0})})).status,200);
  assert.equal((await fetch(`${origin}/api/studio/editorial/voice`,{method:"PUT",headers,body:JSON.stringify({value:voice,expectedRevision:0})})).status,409);
  assert.deepEqual((await(await fetch(`${origin}/api/studio/editorial/voice`)).json()).data,voice);
  assert.deepEqual(await (await fetch(`${origin}/api/studio/review-policy`)).json(), { images: false, video: false });
  assert.equal((await fetch(`${origin}/api/studio/review-policy`, { method: "PUT", headers, body: JSON.stringify({ images: true, video: false }) })).status, 200);
  assert.deepEqual(await (await fetch(`${origin}/api/studio/review-policy`)).json(), { images: true, video: false });
  assert.equal((await fetch(`${origin}/api/studio/review-policy`, { method: "PUT", headers, body: JSON.stringify({ images: "yes" }) })).status, 422);
  await fetch(`${origin}/api/studio/review-policy`, { method: "PUT", headers, body: JSON.stringify({ images: false, video: false }) });
  const collection = await (await fetch(`${origin}/api/studio/collection`)).json();
  assert.equal(collection.settings.data.enabled, false);
  assert.equal(collection.settings.data.refreshDays, 7);
  const collectSettings = { enabled: false, mode: "daily", times: ["08:00", "18:30"], timeZone: "Asia/Shanghai", perSource: 2, totalLimit: 4 };
  assert.equal((await fetch(`${origin}/api/studio/collection`, { method: "PUT", headers, body: JSON.stringify({ value: collectSettings, expectedRevision: collection.settings.revision }) })).status, 200);
  assert.equal((await fetch(`${origin}/api/studio/collection`, { method: "PUT", headers, body: JSON.stringify({ value: collectSettings, expectedRevision: collection.settings.revision }) })).status, 409);
  const collectionKey = "isolated-collection";
  const collectionRun = await fetch(`${origin}/api/studio/collection/run`, { method: "POST", headers, body: JSON.stringify({ idempotencyKey: collectionKey }) });
  assert.equal(collectionRun.status, 202); const acceptedCollection = await collectionRun.json();
  // Fresh isolated catalog has no enabled verified sources: skip, no network.
  let collected;
  for (let attempt = 0; attempt < 100; attempt++) {
    collected = (await (await fetch(`${origin}/api/studio/collection`)).json()).jobs.find(job => job.id === acceptedCollection.id);
    if (collected?.data.state === "succeeded") break;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert.equal(collected.data.state, "succeeded"); assert.equal(collected.data.checkpoint.archived, 0);
  assert.equal((await (await fetch(`${origin}/api/studio/collection/run`, { method: "POST", headers, body: JSON.stringify({ idempotencyKey: collectionKey }) })).json()).id, acceptedCollection.id);
  const assistant = await (await fetch(`${origin}/api/studio/assistant`)).json();
  assert(assistant.skills.length >= 15);
  assert(assistant.profile.data.areas.writing.skills.includes("draft-studio-composition"));
  assert(assistant.profile.data.areas.writing.tools.includes("composition_save")); assert(assistant.skillsPath.startsWith(home));
  assert(assistant.profile.data.areas.common.tools.includes("web_search"));
  const skillCreate = await fetch(`${origin}/api/studio/assistant/skills`, { method: "POST", headers, body: JSON.stringify({ name: "smoke-skill", description: "HTTP 隔离技能", content: "只引用公开证据。" }) });
  assert.equal(skillCreate.status, 201); const skillFile = await skillCreate.json();
  const skillSave = (expectedHash, content) => fetch(`${origin}/api/studio/assistant/skills/smoke-skill`, { method: "PUT", headers, body: JSON.stringify({ path: "SKILL.md", content, expectedHash }) });
  assert.equal((await skillSave(skillFile.hash, skillFile.content + "\n补充规则\n")).status, 200);
  assert.equal((await skillSave(skillFile.hash, skillFile.content)).status, 409);
  assert.equal((await fetch(`${origin}/api/studio/assistant/skills/smoke-skill?path=${encodeURIComponent("../config/model-settings.json")}`)).status, 422);
  assert.equal((await fetch(`${origin}/api/studio/assistant/skills/missing-skill`)).status, 404);
  assistant.profile.data.areas.research.skills.push("smoke-skill");
  const personaInput = { value: assistant.profile.data, expectedRevision: assistant.profile.revision };
  assert.equal((await fetch(`${origin}/api/studio/assistant`, { method: "PUT", headers, body: JSON.stringify(personaInput) })).status, 200);
  assert.equal((await fetch(`${origin}/api/studio/assistant`, { method: "PUT", headers, body: JSON.stringify(personaInput) })).status, 409);
  const maintenance = await (await fetch(`${origin}/api/studio/assistant/conversations`, { method: "POST", headers, body: JSON.stringify({ name: "smoke-skill" }) })).json();
  assert((await (await fetch(`${origin}/api/studio/assistant/conversations`)).json()).items.some(item => item.id === maintenance.conversation.ownerId));
  const maintenanceActivity = (await (await fetch(`${origin}/api/studio/activities`)).json()).items.find(item => item.id === maintenance.conversation.ownerId);
  assert(maintenanceActivity, "Skill maintenance must be visible in workbench history");
  const maintenanceLink = new URL(maintenanceActivity.href, origin);
  assert.equal(maintenanceLink.pathname, "/settings");
  assert.equal(maintenanceLink.searchParams.get("tab"), "小墨人设");
  assert.equal(maintenanceLink.searchParams.get("skillChat"), maintenance.conversation.ownerId);
  // Disabled fixture exercises the real daily schedule API without admitting paid research.
  const scheduleValue = { enabled: false, question: "验证 AI 每日研究计划", mode: "daily", times: ["18:30", "09:00", "09:00"], timeZone: "Asia/Shanghai" };
  const daily = await fetch(`${origin}/api/studio/research-schedules/daily-smoke`, { method: "PUT", headers, body: JSON.stringify({ value: scheduleValue, expectedRevision: 0 }) });
  assert.equal(daily.status, 200); const dailySaved = await daily.json();
  assert.deepEqual(dailySaved.data.times, ["09:00", "18:30"]); assert.equal(dailySaved.data.timeZone, "Asia/Shanghai");
  assert(!Number.isNaN(Date.parse(dailySaved.data.nextAt)));
  const dailySchedules = await (await fetch(`${origin}/api/studio/research-schedules`)).json();
  assert(dailySchedules.items.some(item => item.id === "daily-smoke" && item.data.mode === "daily"));
  assert.equal((await fetch(`${origin}/api/studio/research-schedules/daily-smoke`, { method: "PUT", headers, body: JSON.stringify({ value: { ...scheduleValue, times: ["25:00"] }, expectedRevision: dailySaved.revision }) })).status, 422);
  const recognition = await fetch(`${origin}/api/studio/source-recognition`);
  assert.equal(recognition.status, 200); assert.deepEqual((await recognition.json()).counts, []);
  assert.equal((await fetch(`${origin}/api/studio/source-recognition`, { method: "POST", headers, body: JSON.stringify({ ids: [], idempotencyKey: "invalid" }) })).status, 422);
  assert.equal((await fetch(`${origin}/api/studio/source-recognition/cancel`, { method: "POST", headers, body: "{}" })).status, 200);
  assert.equal((await fetch(`${origin}/api/studio/source-feeds/initialize`, { method: "POST", headers })).status, 200);
  const sources = await (await fetch(`${origin}/api/studio/source-feeds?limit=100`)).json();
  assert.equal(sources.total, 79); assert.equal(sources.items.length, 79);
  for (const source of sources.items) {
    assert.equal(source.crawlPolicy.id, source.id);
    assert(source.crawlPolicy.method && source.crawlPolicy.collect && source.crawlPolicy.extract);
    assert.equal(source.data.enabled, false, "Catalog initialization cannot enable unverified sources");
  }
  const editable = sources.items[1];
  const editBody = { title: "HTTP 编辑信源", url: editable.data.url, feedUrl: editable.data.feedUrl ?? null, type: editable.data.type, expectedRevision: editable.revision };
  const editSource = (body, requestHeaders = headers) => fetch(`${origin}/api/studio/source-feeds/${editable.id}`, { method: "PUT", headers: requestHeaders, body: JSON.stringify(body) });
  assert.equal((await editSource(editBody, { "content-type": "application/json", origin })).status, 403);
  const updatedSource = await editSource(editBody); assert.equal(updatedSource.status, 200);
  const editedSource = await updatedSource.json(); assert.equal(editedSource.id, editable.id); assert.equal(editedSource.data.title, editBody.title);
  assert.equal((await editSource(editBody)).status, 409);
  assert.equal((await editSource({ ...editBody, url: "http://127.0.0.1/private", expectedRevision: editedSource.revision })).status, 422);
  assert.equal((await editSource({ ...editBody, url: "https://unrelated.example/blog", expectedRevision: editedSource.revision })).status, 422);
  const toggleSource = body => fetch(`${origin}/api/studio/source-feeds/${editable.id}`, { method: "PATCH", headers, body: JSON.stringify(body) });
  assert.equal((await toggleSource({ enabled: true, expectedRevision: editedSource.revision })).status, 422);
  const disabledSource = await toggleSource({ enabled: false, expectedRevision: editedSource.revision }); assert.equal(disabledSource.status, 200);
  const disabledFeed = await disabledSource.json(); assert.equal(disabledFeed.data.disabledByUser, true); assert.equal(disabledFeed.data.enabled, false);
  assert.equal((await toggleSource({ enabled: false, expectedRevision: editedSource.revision })).status, 409);
  const sourceAfterDisable = (await (await fetch(`${origin}/api/studio/source-feeds?limit=100`)).json()).items.find(item => item.id === editable.id);
  assert.equal(sourceAfterDisable.enablement.canEnable, false); assert(sourceAfterDisable.enablement.reason);
  const create = () => fetch(`${origin}/api/studio/projects`, { method: "POST", headers, body: JSON.stringify({ title: "隔离验证作品", idempotencyKey: "production-smoke" }) });
  const created = await create(); assert.equal(created.status, 201); const first = await created.json();
  const tagProject = await (await fetch(`${origin}/api/studio/projects`, { method: "POST", headers, body: JSON.stringify({ title: "话题独立保存验证", idempotencyKey: "publishing-topics" }) })).json();
  const tagUrl = `${origin}/api/studio/projects/${tagProject.project.id}`;
  const tagInput = { title: "话题独立保存验证", body: "正文保持不变。", topics: ["#AI", "AI", "＃模型安全"], expectedRevision: 1 };
  const tagSaved = await fetch(tagUrl, { method: "PATCH", headers, body: JSON.stringify(tagInput) }); assert.equal(tagSaved.status, 200);
  const tagged = await tagSaved.json(); assert.deepEqual(tagged.data.topics, ["AI", "模型安全"]); assert.equal(tagged.data.body, tagInput.body);
  const editionArgs = { expectedRevision: tagged.revision, idempotencyKey: "initial-edition" };
  const editionResponse = await fetch(`${tagUrl}/draft`, { method: "POST", headers, body: JSON.stringify(editionArgs) }); assert.equal(editionResponse.status, 200);
  const edition = await editionResponse.json(); assert.equal(edition.data.status, "draft"); assert.equal(edition.data.coverage.images, false);
  assert.equal((await (await fetch(`${tagUrl}/draft`, { method: "POST", headers, body: JSON.stringify(editionArgs) })).json()).id, edition.id);
  assert.equal((await fetch(`${tagUrl}/draft`, { method: "POST", headers, body: JSON.stringify({ ...editionArgs, expectedRevision: 1, idempotencyKey: "stale" }) })).status, 409);
  const tagComposition = await (await fetch(`${tagUrl}/composition`)).json(); assert.deepEqual(tagComposition.topics, ["AI", "模型安全"]);
  assert.equal((await fetch(tagUrl, { method: "PATCH", headers, body: JSON.stringify(tagInput) })).status, 409);
  assert.equal((await fetch(tagUrl, { method: "PATCH", headers, body: JSON.stringify({ ...tagInput, expectedRevision: tagged.revision, topics: ["invalid tag"] }) })).status, 422);
  assert.equal((await fetch(tagUrl, { method: "DELETE", headers, body: JSON.stringify({ expectedRevision: tagged.revision }) })).status, 200);
  const metrics = await (await fetch(`${origin}/api/studio/analytics`)).json();
  assert.equal(metrics.pipeline.projects, 1); assert.equal(metrics.totals.articles, 0, "An empty new draft is not a written article");
  const again = await (await create()).json(); assert.equal(first.project.id, again.project.id); assert.equal(first.conversation.sessionId, again.conversation.sessionId);
  const workActivities = await (await fetch(`${origin}/api/studio/activities?category=project`)).json();
  const projectActivity = workActivities.items.find(item => item.id === first.project.id);
  assert.deepEqual(projectActivity.result, { href: `/projects/${first.project.id}`, label: "查看作品" });
  const feedback={projectRevision:1,channel:"微信公众号",recordedAt:new Date().toISOString(),source:"manual_platform",period:"发布后24小时",metrics:{reads:0},readerQuotes:[],authorReflection:"样本很少，先保留观察",nextExperiment:"下次测试更明确的问题开场"};
  const feedbackBody=JSON.stringify({value:feedback,idempotencyKey:"real-feedback"});
  const feedbackUrl=`${origin}/api/studio/projects/${first.project.id}/feedback`;
  assert.equal((await fetch(feedbackUrl,{method:"POST",headers:{"content-type":"application/json",origin},body:feedbackBody})).status,403);
  assert.equal((await fetch(feedbackUrl,{method:"POST",headers,body:feedbackBody})).status,200);
  assert.equal((await fetch(feedbackUrl,{method:"POST",headers,body:feedbackBody})).status,200);
  const recorded=await(await fetch(feedbackUrl)).json();assert.equal(recorded.total,1);assert.deepEqual(recorded.items[0].data.metrics,{reads:0});
  assert.equal((await fetch(feedbackUrl,{method:"POST",headers,body:JSON.stringify({value:{...feedback,projectRevision:999},idempotencyKey:"bad"})})).status,422);
  const projectPage = await fetch(`${origin}/projects/${first.project.id}`); assert.equal(projectPage.status, 200);
  const projectHtml = await projectPage.text();
  const styles = [...new Set([...projectHtml.matchAll(/href="([^" ]+\.css(?:\?[^" ]*)?)"/g)].map(match => match[1]))];
  assert(styles.length > 0, "Project page must load stylesheets");
  let css = "";
  for (const href of styles) { const sheet = await fetch(new URL(href, origin)); assert.equal(sheet.status, 200, href); css += await sheet.text(); }
  for (const required of ["--dsw-font-markdown-h1", "--dsw-font-markdown-code-block-small", "--dsw-elevation-soft", "--shiki-token-keyword", "data-conversation-scroll", "data-composer-card"]) assert(css.includes(required), `Missing DSH theme/geometry: ${required}`);
  assert.equal((await fetch(`${origin}/api/studio/projects/${first.project.id}/reviews`)).status, 200);
  assert.equal((await fetch(`${origin}/api/studio/projects/${first.project.id}/video-inspections`)).status, 200);
  assert.equal((await (await fetch(`${origin}/api/studio/projects/${first.project.id}/deliveries`)).json()).total, 0);
  const compositionUrl = origin + '/api/studio/projects/' + first.project.id + '/composition';
  const composition = await (await fetch(compositionUrl)).json(); assert.equal(composition.layout, null);
  const layoutInput = {value:{cards:[]},expectedRevision:0,expectedContentRevision:first.project.revision,idempotencyKey:'layout-http'};
  const layoutResponse = await fetch(compositionUrl,{method:'PUT',headers,body:JSON.stringify(layoutInput)}); assert.equal(layoutResponse.status,200);
  const layout = await layoutResponse.json(); assert.deepEqual(layout.data.value.cards,[]);
  assert.equal((await (await fetch(compositionUrl,{method:'PUT',headers,body:JSON.stringify(layoutInput)})).json()).id,layout.id);
  assert.equal((await fetch(compositionUrl,{method:'PUT',headers,body:JSON.stringify({...layoutInput,idempotencyKey:'stale-layout'})})).status,409);
  const attachmentBase = `${origin}/api/studio/projects/${first.project.id}/conversations`;
  const contextResponse = await fetch(`${attachmentBase}/context`); assert.equal(contextResponse.status, 200);
  for (const view of ["images", "video", "files"]) { const response = await fetch(`${origin}/api/studio/projects/${first.project.id}/assets?view=${view}`); assert.equal(response.status, 200); const page = await response.json(); if (view === "files") assert(page.items.every(item => ["stage_readable", "stage_snapshot"].includes(item.data.role))); else assert.equal(page.total, 0); }
  assert.equal((await fetch(`${origin}/api/studio/projects/${first.project.id}/assets?view=bad`)).status, 422);
  const exportUrl = `${origin}/api/studio/projects/${first.project.id}/assets/export`;
  assert.equal((await fetch(exportUrl)).status, 200, "Saved stage artifacts are exportable files");
  await mkdir(path.join(home, "media"), { recursive: true });
  const exportDb = new DatabaseSync(path.join(home, "db/workspace.sqlite"));
  try {
    for (const [id, mime, ext, revision] of [["export-image", "image/png", "png", first.project.revision], ["export-audio", "audio/wav", "wav", first.project.revision], ["export-old", "image/png", "png", 0]]) {
      const bytes = Buffer.from(`isolated-${id}`), relativePath = `media/${id}.${ext}`, at = new Date().toISOString();
      await writeFile(path.join(home, relativePath), bytes);
      const data = { title: id, ownerType: "project", ownerId: first.project.id, mime, role: "fixture", relativePath, bytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex"), sourceRevision: revision, stale: false };
      exportDb.prepare("INSERT INTO studio_records VALUES ('asset',?,1,?,'',?,?,?)").run(id, id, at, at, JSON.stringify(data));
    }
    const response = await fetch(exportUrl); assert.equal(response.status, 200);
    assert(response.headers.get("content-disposition").startsWith("attachment;"));
    const packed = await JSZip.loadAsync(await response.arrayBuffer());
    const manifest = JSON.parse(await packed.file("素材清单.json").async("string"));
    assert(manifest.assets.some(asset => asset.id === "export-image")); assert(manifest.assets.some(asset => asset.id === "export-audio")); assert(!manifest.assets.some(asset => asset.id === "export-old")); assert(manifest.assets.some(asset => asset.path.startsWith("图文素材/"))); assert(manifest.assets.some(asset => asset.path.startsWith("视频素材/语音/")));
  } finally {
    exportDb.prepare("DELETE FROM studio_records WHERE kind='asset' AND id IN ('export-image','export-audio','export-old')").run(); exportDb.close();
  }
  const generateUrl = `${origin}/api/studio/projects/${first.project.id}/generate`;
  assert.equal((await fetch(origin + "/api/studio/projects/" + first.project.id + "/channels")).status, 404);
  const generation = { selection: { channels: ["wechat"], outputs: ["cover_landscape"] }, expectedRevision: 9999, idempotencyKey: "stale-generation" };
  assert.equal((await fetch(generateUrl, { method: "POST", headers, body: JSON.stringify(generation) })).status, 409);
  assert.equal((await fetch(generateUrl, { method: "POST", headers, body: JSON.stringify({ ...generation, selection: { channels: [], outputs: [] } }) })).status, 422);
  assert.equal((await fetch(generateUrl, { method: "POST", headers, body: JSON.stringify({ ...generation, selection: { channels: ["article"], outputs: ["content", "images", "video"] } }) })).status, 422);
  assert.equal(contextResponse.headers.get("cache-control"), "no-store");
  const contextReading = await contextResponse.json();
  assert.equal(contextReading.sessionId, first.conversation.sessionId); assert(Number.isFinite(contextReading.revision));
  assert.equal(contextReading.compacting, false);
  assert.equal(contextReading.pressure.projectedTokens, undefined, "Unmeasured context must stay unknown");
  for (const privateField of ["apiKey", "systemPrompt", "messages", "tools", "skills"]) assert(!Object.hasOwn(contextReading, privateField));
  assert.equal((await fetch(`${origin}/api/studio/projects/nonexistent/conversations/context`)).status, 404);
  const upload = await fetch(`${attachmentBase}/attachments`, { method: "POST", headers, body: JSON.stringify({ type: "file", name: "explicit-notes.txt", data: Buffer.from("This is an explicitly uploaded isolated fixture.").toString("base64") }) });
  assert.equal(upload.status, 201); const attachment = await upload.json();
  assert.equal((await (await fetch(`${attachmentBase}/attachments/file/${attachment.attachment.attachmentId}`)).text()), "This is an explicitly uploaded isolated fixture.");
  assert.equal((await fetch(`${attachmentBase}/attachments`, { method: "POST", headers, body: JSON.stringify({ type: "image", mediaType: "image/png", data: Buffer.from("not-a-raster").toString("base64") }) })).status, 422);
  const settings = await (await fetch(`${origin}/api/studio/model-settings`)).json();
  assert(Object.values(settings).every(value => !value.configured && !value.apiKey));
  assert.equal((await fetch(`${origin}/api/studio/search/test`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ query: "fixture" }) })).status, 403);
  assert.equal((await fetch(`${origin}/api/studio/search/test`, { method: "POST", headers, body: JSON.stringify({ query: "" }) })).status, 422);
  let searchCalls = 0;
  searchMock = createServer(async (request, response) => {
    let body = ""; for await (const chunk of request) body += chunk;
    assert.equal(request.headers.authorization, "Bearer isolated-search-key");
    assert.equal(JSON.parse(body).query, "isolated query"); searchCalls++;
    response.setHeader("content-type", "application/json"); response.end(JSON.stringify({ results: [{ title: "Original fixture", url: "https://example.com/original?edition=2", snippet: "Discovery, not evidence", date: null }] }));
  });
  await new Promise(resolve => searchMock.listen(0, "127.0.0.1", resolve));
  const searchConfig = { search: { model: "deepseek", url: `http://127.0.0.1:${searchMock.address().port}`, apiKey: "isolated-search-key" } };
  const savedSearch = await fetch(`${origin}/api/studio/model-settings`, { method: "PATCH", headers, body: JSON.stringify(searchConfig) });
  assert.equal(savedSearch.status, 200); assert.equal((await savedSearch.json()).search.apiKey, undefined);
  const searchResult = await fetch(`${origin}/api/studio/search/test`, { method: "POST", headers, body: JSON.stringify({ query: "isolated query" }) });
  assert.equal(searchResult.status, 200); const found = await searchResult.json(); assert.equal(found.leads[0].evidence, false); assert.equal(searchCalls, 1);
  assert.equal((await fetch(`${origin}/api/studio/search/test`, { method: "POST", headers, body: JSON.stringify({ query: "isolated query" }) })).status, 429);
  const ddgSetting = await fetch(`${origin}/api/studio/model-settings`, { method: "PATCH", headers, body: JSON.stringify({ search: { model: "duckduckgo", url: "https://html.duckduckgo.com/html/" } }) });
  assert.equal(ddgSetting.status, 200); assert.equal((await ddgSetting.json()).search.configured, true);
  assert.equal((await fetch(`${origin}/api/studio/projects`, { method: "POST", headers: { "content-type": "application/json", origin }, body: "{}" })).status, 403);
  assert.equal((await fetch(`${origin}/mcp`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" })).status, 401);
  assert.equal((await fetch(`${origin}/api/studio/projects`, { method: "POST", headers, body: "x".repeat(1024 * 1024 + 1) })).status, 413);
  const response = await fetch(`${origin}/api/studio/capabilities`); assert.equal(response.status, 200);
  const capabilities = await response.json(); assert(capabilities.tools.length > 5); assert(capabilities.skills.some(skill => skill.name === "draft-studio-creator"));
  for (const route of ["/activities", "/tasks", "/topics", "/documents"]) assert.equal((await fetch(`${origin}/api/studio${route}`)).status, 200);
  const scheduleUrl = `${origin}/api/studio/research-schedules/default`;
  const initialSchedules = await (await fetch(`${origin}/api/studio/research-schedules`)).json();
  const defaultSchedule = initialSchedules.items.find(item => item.id === "default");
  assert.equal(defaultSchedule.data.enabled, true); assert.equal(defaultSchedule.data.budget.topics, 6);
  const schedule = { enabled: true, question: "AI 工具如何改变普通人的工作？", intervalHours: 24 };
  const saved = await fetch(scheduleUrl, { method: "PUT", headers, body: JSON.stringify({ value: schedule, expectedRevision: defaultSchedule.revision }) });
  assert.equal(saved.status, 200); const scheduled = await saved.json();
  assert.equal(scheduled.data.budget.documents, 60); assert.equal(scheduled.data.budget.concurrency, 2);
  assert(Date.parse(scheduled.data.nextAt) > Date.now());
  assert.equal((await fetch(scheduleUrl, { method: "PUT", headers, body: JSON.stringify({ value: schedule, expectedRevision: 0 }) })).status, 409);
  const disabled = await fetch(scheduleUrl, { method: "PUT", headers, body: JSON.stringify({ value: { ...schedule, enabled: false }, expectedRevision: scheduled.revision }) });
  assert.equal(disabled.status, 200); assert.equal((await disabled.json()).data.enabled, false);
  const schedules = await (await fetch(`${origin}/api/studio/research-schedules`)).json(); assert.equal(schedules.total, 3);
  const custom = await fetch(`${origin}/api/studio/research-schedules/custom`, { method: "PUT", headers, body: JSON.stringify({ value: { enabled: false, question: "", intervalHours: 12 }, expectedRevision: 0 }) });
  assert.equal(custom.status, 200); assert.equal((await custom.json()).data.question, defaultSchedule.data.question);
  const toDelete = await (await fetch(`${origin}/api/studio/projects`, { method: "POST", headers, body: JSON.stringify({ title: "隔离删除检查", idempotencyKey: "delete-smoke" }) })).json();
  const deleted = await fetch(`${origin}/api/studio/projects/${toDelete.project.id}`, { method: "DELETE", headers, body: JSON.stringify({ expectedRevision: toDelete.project.revision }) });
  assert.equal(deleted.status, 200, await deleted.text() + output.slice(-4000));
  assert.equal((await fetch(`${origin}/api/studio/projects/${toDelete.project.id}`)).status, 404);
  assert.equal((await fetch(`${origin}/api/studio/projects/${toDelete.project.id}/conversations`)).status, 404);
  assert(!(await (await fetch(`${origin}/api/studio/activities`)).json()).items.some(item => item.id === toDelete.project.id));
  assert.equal((await fetch(`${origin}/api/studio/documents/missing?version=1`)).status, 404);
  // Seed only the isolated Home to exercise real DELETE routes without models.
  const fixtureDb = new DatabaseSync(path.join(home, "db", "workspace.sqlite"));
  try {
    const at = new Date().toISOString();
    for (const kind of ["topic", "document"]) fixtureDb.prepare("INSERT INTO studio_records VALUES (?,?,1,?,?,?,?,?)").run(kind, "delete-http", "隔离删除记录", "accepted", at, at, JSON.stringify({ title: "隔离删除记录", status: "accepted", latest: 1 }));
    for (const kind of ["research", "source_recognition"]) fixtureDb.prepare("INSERT INTO studio_records VALUES (?,?,1,?,?,?,?,?)").run(kind, "source-link-smoke", "隔离信源维护", "completed", at, at, JSON.stringify({ title: "隔离信源维护", status: "completed" }));
    fixtureDb.prepare("INSERT INTO studio_records VALUES (?,?,1,?,?,?,?,?)").run("research", "zero-topics-history", "尚无选题的研究", "needs_research", at, at, JSON.stringify({ title: "尚无选题的研究", status: "needs_research" }));
    for (let index = 0; index < 23; index++) {
      const id = `hot-history-${String(index).padStart(2, "0")}`, data = { status: "completed", summary: `hot-history-summary-${index}` };
      for (const kind of ["hotspot_run", "research"]) fixtureDb.prepare("INSERT INTO studio_records VALUES (?,?,1,?,?,?,?,?)").run(kind, id, id, "completed", at, at, JSON.stringify(data));
    }
    fixtureDb.prepare("INSERT INTO studio_events(id,conversation_id,kind,data,created_at) VALUES (?,?,?,?,?)").run("maintenance-wait", maintenance.conversation.id, "harness.status", JSON.stringify({ status: "idle", waitingForUser: true }), at);
  } finally { fixtureDb.close(); }
  const linkedActivities = (await (await fetch(`${origin}/api/studio/activities`)).json()).items;
  const researchHistory = await (await fetch(`${origin}/api/studio/research-history?limit=100`)).json();
  assert(!researchHistory.items.some(item => [maintenance.conversation.ownerId, "source-link-smoke"].includes(item.id)));
  const isolatedHistory = await (await fetch(`${origin}/api/studio/research-history?q=source-link-smoke`)).json();
  assert.equal(isolatedHistory.total, 0, "Source maintenance must not appear as topic research");
  const emptyHistory = await (await fetch(`${origin}/api/studio/research-history?q=zero-topics-history`)).json();
  const hotHistory = await (await fetch(`${origin}/api/studio/hotspots/history`)).json();
  assert.equal(hotHistory.total, 23); assert.equal(hotHistory.items.length, 20);
  assert.equal(hotHistory.items[0].topicCount, 0); assert.equal(hotHistory.items[0].articleCount, 0); assert.equal(hotHistory.items[0].executionStatus, "idle");
  const hotSecond = await (await fetch(`${origin}/api/studio/hotspots/history?offset=20`)).json();
  assert.equal(hotSecond.items.length, 3);
  assert.equal(new Set([...hotHistory.items, ...hotSecond.items].map(item => item.id)).size, 23);
  const hotSearch = await (await fetch(`${origin}/api/studio/hotspots/history?q=hot-history-summary-22`)).json();
  assert.equal(hotSearch.total, 1); assert.equal(hotSearch.items[0].id, "hot-history-22");
  const oldHotspot = await (await fetch(`${origin}/api/studio/hotspots?runId=hot-history-22`)).json();
  assert(oldHotspot.runs.some(item => item.run.id === "hot-history-22"));
  assert.equal(emptyHistory.total, 1); assert.equal(emptyHistory.items[0].topicCount, 0);
  const pinnedHistory = await (await fetch(`${origin}/api/studio/research-history?pinnedId=zero-topics-history&limit=100`)).json();
  assert.equal(pinnedHistory.items[0].id, "zero-topics-history"); assert.equal(pinnedHistory.total, researchHistory.total);
  assert.deepEqual(pinnedHistory.items.map(item => item.id).sort(), researchHistory.items.map(item => item.id).sort());
  const sourceLink = new URL(linkedActivities.find(item => item.id === "source-link-smoke").href, origin);
  assert.equal(sourceLink.pathname, "/knowledge"); assert.equal(sourceLink.searchParams.get("view"), "sources"); assert.equal(sourceLink.searchParams.get("sourceRun"), "source-link-smoke");
  const waitingMaintenance = (await (await fetch(`${origin}/api/studio/tasks`)).json()).items.find(item => item.ownerId === maintenance.conversation.ownerId);
  assert.equal(waitingMaintenance.status, "waiting"); assert.equal(waitingMaintenance.href, maintenanceActivity.href);
  const deleteTargets = [["topics", "delete-http", 1], ["documents", "delete-http", 1], ["source-feeds", sources.items[0].id, sources.items[0].revision]];
  const oldTopicDetails = await fetch(`${origin}/api/studio/topics/delete-http/details`); assert.equal(oldTopicDetails.status, 200);
  assert.equal((await oldTopicDetails.json()).topic.id, "delete-http");
  assert.equal((await fetch(`${origin}/api/studio/topics/nonexistent/details`)).status, 404);
  for (const [route, id, revision] of deleteTargets) {
    const url = `${origin}/api/studio/${route}/${id}`;
    assert.equal((await fetch(url, { method: "DELETE", headers: { "content-type": "application/json" }, body: JSON.stringify({ expectedRevision: revision }) })).status, 403);
    assert.equal((await fetch(url, { method: "DELETE", headers, body: JSON.stringify({ expectedRevision: revision + 1 }) })).status, 409);
    assert.equal((await fetch(url, { method: "DELETE", headers, body: JSON.stringify({ expectedRevision: revision }) })).status, 200);
    assert.equal((await fetch(url, { method: "DELETE", headers, body: JSON.stringify({ expectedRevision: revision }) })).status, 200);
    assert.equal((await fetch(url)).status, 404);
    assert(!(await (await fetch(`${origin}/api/studio/${route}?limit=100`)).json()).items.some(item => item.id === id));
  }
  assert.equal((await fetch(`${origin}/api/studio/topics/delete-http/location`)).status, 404);
  assert.equal((await fetch(`${origin}/api/studio/topics/delete-http/details`)).status, 404);
  assert.equal((await fetch(`${origin}/api/studio/projects`, { method: "POST", headers, body: JSON.stringify({ title: "不可从删除选题创建", topicId: "delete-http", idempotencyKey: "deleted-topic" }) })).status, 410);
  await fetch(`${origin}/api/studio/source-feeds/initialize`, { method: "POST", headers });
  assert.equal((await (await fetch(`${origin}/api/studio/source-feeds?limit=100`)).json()).total, 78);
  if (process.argv.includes("--live-pdf")) {
    // Opt-in real public PDF through the compiled HTTP route. This is the
    // production worker-resolution regression; Bun-only tests cannot catch it.
    await fetch(`${origin}/api/studio/source-feeds/initialize`, { method: "POST", headers });
    const response = await fetch(`${origin}/api/studio/source-feeds/arxiv-ai/verify`, {
      method: "POST", headers, body: JSON.stringify({ sampleUrl: "https://arxiv.org/abs/2610.40589" }), signal: AbortSignal.timeout(120_000),
    });
    const verified = await response.json(); assert.equal(response.status, 200, JSON.stringify(verified) + output.slice(-2500));
    assert.equal(verified.data.status, "verified");
    assert.equal(verified.data.discoveryOnly, false);
    const versionId = verified.data.verifiedDocument, split = versionId.lastIndexOf(":");
    const document = await (await fetch(`${origin}/api/studio/documents/${versionId.slice(0, split)}?version=${versionId.slice(split + 1)}`)).json();
    assert(document.data.text.includes("quantum spins"));
    const pages = new Set(document.data.paragraphs.map(item => item.page)); assert(pages.size >= 10);
    console.log(JSON.stringify({ productionPdf: true, url: document.data.url, characters: document.data.text.length, pages: pages.size, userHomeTouched: false, modelRequests: 0 }));
    for (const [id, sampleUrl, minimum] of [
      ["arxiv-ai", "https://arxiv.org/html/1706.03762", 30000],
      ["meta-ai", "https://ai.meta.com/blog/introducing-muse-spark-meta-model-api/", 5000],
      ["distill", "https://distill.pub/2021/understanding-gnns/", 30000],
      ["the-batch", "https://www.deeplearning.ai/the-batch/issue-377", 10000],
    ]) {
      const checked = await fetch(`${origin}/api/studio/source-feeds/${id}/verify`, { method: "POST", headers, body: JSON.stringify({ sampleUrl }), signal: AbortSignal.timeout(120_000) });
      const feed = await checked.json(); assert.equal(checked.status, 200, JSON.stringify(feed));
      const version = feed.data.verifiedDocument, divider = version.lastIndexOf(":");
      const original = await (await fetch(`${origin}/api/studio/documents/${version.slice(0, divider)}?version=${version.slice(divider + 1)}`)).json();
      assert(original.data.text.length >= minimum);
      console.log(JSON.stringify({ productionFulltext: true, id, url: original.data.url, characters: original.data.text.length }));
    }
    const schedule = (await (await fetch(`${origin}/api/studio/collection`)).json()).settings;
    const selected = { enabled: false, mode: "interval", intervalHours: 24, sourceIds: ["arxiv-ai"], perSource: 1, totalLimit: 1 };
    assert.equal((await fetch(`${origin}/api/studio/collection`, { method: "PUT", headers, body: JSON.stringify({ value: selected, expectedRevision: schedule.revision }) })).status, 200);
    const job = await (await fetch(`${origin}/api/studio/collection/run`, { method: "POST", headers, body: JSON.stringify({ idempotencyKey: "live-public-collection" }) })).json();
    let result;
    for (let attempt = 0; attempt < 1200; attempt++) {
      result = (await (await fetch(`${origin}/api/studio/collection`)).json()).jobs.find(item => item.id === job.id);
      if (["succeeded", "failed", "cancelled"].includes(result.data.state)) break;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    assert.equal(result.data.state, "succeeded");
    assert.equal(result.data.checkpoint.attempts, 1);
    assert.equal(result.data.checkpoint.archived + result.data.checkpoint.duplicates, 1);
    console.log(JSON.stringify({ productionCollection: true, sources: result.data.checkpoint.sources.length, archived: result.data.checkpoint.archived, duplicates: result.data.checkpoint.duplicates, modelRequests: 0, userHomeTouched: false }));
  }
  assert.equal((await fetch(`${origin}/api/studio/knowledge/claims?kind=event`)).status, 200);
  assert.equal((await fetch(`${origin}/api/studio/knowledge/search?q=`)).status, 422);
  const engineResponse = await fetch(`${origin}/api/studio/knowledge/engine`); assert.equal(engineResponse.status, 200);
  const engine = await engineResponse.json(); assert(!("apiKey" in engine.config)); assert.equal(engine.jobs.total, 0);
  assert.equal(typeof engine.readiness.code, "string"); assert.equal(engine.readiness.code, engine.config.enabled ? "embedding_missing" : "disabled");
  assert.equal((await fetch(`${origin}/api/internal/embeddings/v1/embeddings`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ input: "unauthorized fixture" }) })).status, 401);
  // Positive admission exercises the real route and Harness session in an
  // isolated Home with explicitly empty provider keys, so no paid call occurs.
  const latestProject = (await (await fetch(`${origin}/api/studio/projects/${first.project.id}`)).json()).project;
  const selectedGeneration = { selection: { channels: ["wechat", "xiaohongshu"], outputs: ["cover_landscape"], instruction: "仅生成配图" }, expectedRevision: latestProject.revision, idempotencyKey: "generation-http" };
  const generationResponse = await fetch(generateUrl, { method: "POST", headers, body: JSON.stringify(selectedGeneration) });
  assert.equal(generationResponse.status, 202); const admittedGeneration = await generationResponse.json();
  assert.equal(admittedGeneration.sessionId, first.conversation.sessionId);
  const titledChats = await (await fetch(`${origin}/api/studio/projects/${first.project.id}/chat-sessions`)).json();
  assert(titledChats.items.every(chat => typeof chat.title === "string" && chat.title.length > 0), "Every chat must have a display title");
  const generationDetail = await (await fetch(`${origin}/api/studio/projects/${first.project.id}`)).json();
  assert.deepEqual(generationDetail.generationSelection, selectedGeneration.selection, "Project detail must restore the last submitted selection");
  const repeatedGeneration = await (await fetch(generateUrl, { method: "POST", headers, body: JSON.stringify(selectedGeneration) })).json();
  assert.equal(repeatedGeneration.intentId, admittedGeneration.intentId);
  const generationHistory = await (await fetch(`${attachmentBase}?after=0`)).json();
  assert(generationHistory.events.some(event => event.kind === "input.accepted" && event.data.text.includes("公众号、小红书") && event.data.text.includes("仅生成配图")));
  assert(!generationHistory.events.some(event => event.kind === "input.accepted" && event.data.text.includes("没有勾选内容，不重写已有正文")), "Internal task rules must not appear as user chat");
  console.log(JSON.stringify({ productionHttpSmoke: "passed", routes: 8, analyticsRanges: [7, 30, 90], idempotentProject: true, nativeToolDiscovery: capabilities.tools.length, nativeSkills: capabilities.skills.length, secretsReturned: false, modelRequests: 0, userHomeTouched: false }));
  if (process.argv.includes("--inspect-ui")) {
    console.log(JSON.stringify({ isolatedUi: origin + "/studio", project: origin + "/projects/" + first.project.id, stop: "Press Enter in this isolated test process to shut down; automatic limit 15 minutes." }));
    await new Promise(resolve => { const timer = setTimeout(resolve, 15 * 60000); process.stdin.resume(); process.stdin.once("data", () => { clearTimeout(timer); process.stdin.pause(); resolve(); }); });
  }
} finally {
  if (searchMock) await new Promise(resolve => searchMock.close(resolve));
  if (child && child.exitCode === null) { child.kill(); await new Promise(resolve => child.once("exit", resolve)); }
  const resolved = path.resolve(home), parent = path.resolve(tmpdir());
  assert.equal(path.dirname(resolved).toLowerCase(), parent.toLowerCase()); assert(path.basename(resolved).startsWith("draft-server-smoke-"));
  await rm(resolved, { recursive: true, force: true });
}
