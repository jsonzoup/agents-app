import { test, expect } from "bun:test";
import { mkdtemp, rm, readFile, writeFile, symlink, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createServer } from "node:http";
import { StudioRepository } from "../lib/studio/repository";
import { StudioPersona } from "../lib/studio/persona";
import { StudioRuntime } from "../lib/studio/runtime";
import { StudioService } from "../lib/studio/service";
import { handleStudioMcp } from "../lib/studio/mcp";
import { LlmAdapter, ToolCallId, type GenerateOptions, type StreamChunk } from "@deepseek-ai/dsh-llm";
import { createOfflineStudioBackup, restoreStudioBackup } from "../lib/studio/backup";

class Echo extends LlmAdapter {
  requests: GenerateOptions[] = [];
  async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> { this.requests.push(options); yield { type: "block-start", index: 0, blockType: "text" }; yield { type: "block-end", index: 0, block: { type: "text", text: "完成" } }; yield { type: "finish", reason: { kind: "stop" } }; }
}
test("Home skills seed complete resources, preserve edits, validate boundaries and reject stale file/persona writes", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "draft-persona-files-")), repo = new StudioRepository(path.join(home, "db/workspace.sqlite"));
  try {
    const p = new StudioPersona(home, repo), catalog = p.catalog();
    expect(catalog.length).toBeGreaterThanOrEqual(15); expect(catalog.every(skill => !skill.error)).toBe(true);
    expect(catalog.find(skill => skill.name === "grilling")?.files.length).toBeGreaterThan(1);
    const file = p.read("draft-studio-creator", "SKILL.md");
    const changed = p.write(file.name, file.path, file.content + "\n用户规则\n", file.hash);
    expect(() => p.write(file.name, file.path, "old", file.hash)).toThrow("文件已被更新");
    expect(new StudioPersona(home, repo).read(file.name, file.path).hash).toBe(changed.hash);
    expect(() => p.write(file.name, file.path, "无 YAML", changed.hash)).toThrow("YAML");
    for (const target of ["../config/key.md", "a/../../secret.md", "C:/secret.md", "a\\secret.md", ".sessions/a.md", "nul.md"]) expect(() => p.write(file.name, target, "x", null)).toThrow();
    p.create("test-skill", "验证手动技能", "不要编造资料。");
    expect(p.current(["skill"]).data.areas.common.skills).not.toContain("test-skill");
    expect(() => p.create("test-skill", "duplicate")).toThrow("已存在");
    p.write("test-skill", "references/细则.md", "引用规范", null);
    expect(p.read("test-skill", "references/细则.md").content).toBe("引用规范");
    await writeFile(path.join(home, "skills/test-skill/bad.md"), Buffer.from([0xff, 0xff]));
    expect(() => p.read("test-skill", "bad.md")).toThrow("UTF-8");
    const outside = path.join(home, "outside"); await mkdir(outside); await writeFile(path.join(outside, "secret.md"), "private");
    await symlink(outside, path.join(home, "skills/test-skill/linked"), "junction");
    expect(() => p.read("test-skill", "linked/secret.md")).toThrow("符号链接");
    await rm(path.join(home, "skills/test-skill/linked"));
    const profile = p.current(["web_search", "skill"]);
    expect(profile.data.areas.common.tools).toContain("web_search");
    p.save(profile.data, 0, ["web_search", "skill"]);
    expect(() => p.save(profile.data, 0, ["web_search", "skill"])).toThrow();
    profile.data.areas.common.tools.push("fake_tool");
    expect(() => p.save(profile.data, 1, ["web_search", "skill"])).toThrow("不存在");
    expect(repo.list("skill_change").total).toBe(2);
  } finally { repo.close(); await rm(home, { recursive: true, force: true }); }
});

test("one invalid skill cannot break the catalogue, repair or disabling; case aliases cannot rewrite the skill entry", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "draft-persona-invalid-")), repo = new StudioRepository(path.join(home, "db.sqlite"));
  try {
    const persona = new StudioPersona(home, repo), profile = persona.current(["skill"]);
    persona.save(profile.data, 0, ["skill"]);
    const name = "draft-studio-creator", original = persona.read(name, "SKILL.md");
    await writeFile(path.join(home, "skills", name, "SKILL.md"), "---\nname: wrong\ndescription: invalid\n---\ninvalid");
    await writeFile(path.join(home, "skills/notes.txt"), "not a skill");
    await mkdir(path.join(home, "skills/Invalid Name"));
    const outside = path.join(home, "outside"); await mkdir(outside);
    await symlink(outside, path.join(home, "skills/broken-link"), "junction");
    const entries = persona.catalog();
    expect(entries.find(skill => skill.name === name)?.error).toBeDefined();
    for (const invalid of ["notes.txt", "Invalid Name", "broken-link"]) expect(entries.find(skill => skill.name === invalid)?.error).toBeDefined();
    expect(entries.some(skill => !skill.error && skill.name === "draft-studio-research")).toBe(true);
    for (const area of Object.values(profile.data.areas)) area.skills = area.skills.filter(skill => skill !== name);
    expect(persona.save(profile.data, 1, ["skill"]).revision).toBe(2);
    const bad = persona.read(name, "SKILL.md");
    for (const alias of ["skill.md", "Skill.md", "sKiLl.Md"]) expect(() => persona.write(name, alias, "invalid YAML bypass", bad.hash)).toThrow("SKILL.md");
    persona.write(name, "SKILL.md", original.content, bad.hash);
    expect(persona.catalog().find(skill => skill.name === name)?.error).toBeUndefined();
  } finally { repo.close(); await rm(home, { recursive: true, force: true }); }
});

test("skill snapshots reject additional native-discoverable and hidden files, changed bytes and deleted empty roots", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "draft-persona-integrity-")), repo = new StudioRepository(path.join(home, "db.sqlite"));
  try {
    const persona = new StudioPersona(home, repo), binding = persona.bind(repo.conversation("research", "r"), "research", ["skill"]);
    persona.checkSnapshot(binding);
    for (const name of ["extra.md", ".extra.md", "draft-studio-creator/extra.md"]) {
      const file = path.join(home, binding.root, name); await writeFile(file, "---\nname: extra\ndescription: 未授权\n---\nextra");
      expect(() => persona.checkSnapshot(binding)).toThrow("文件清单已改变"); await rm(file);
    }
    const profile = persona.current(["skill"]); for (const area of Object.values(profile.data.areas)) area.skills = [];
    persona.save(profile.data, 0, ["skill"]);
    const empty = persona.bind(repo.conversation("research", "empty"), "research", ["skill"]);
    await rm(path.join(home, empty.root), { recursive: true });
    expect(() => persona.checkSnapshot(empty)).toThrow("快照缺失");
  } finally { repo.close(); await rm(home, { recursive: true, force: true }); }
});

test("native scoped skill discovery and prompt obey frozen per-session persona; offline backup retains editable skills and snapshots", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "draft-persona-runtime-")), home = path.join(root, "home"), repo = new StudioRepository(path.join(home, "db/workspace.sqlite"));
  const persona = new StudioPersona(home, repo), adapter = new Echo(); let runtime: StudioRuntime | undefined;
  const options = { home, repository: repo, adapter, provider: "test", model: "test", skillRoots: [], persona: (conversation: Parameters<StudioPersona["bind"]>[0]) => persona.bind(conversation, "research", ["skill", "skill_resource_read", "todo_write", "ask_user_question", "get_goal", "create_goal", "update_goal"]) };
  try {
    const first = repo.conversation("research", "first");
    runtime = await StudioRuntime.create(options); const before = await runtime.inspect(first);
    expect(before.skills.some(skill => skill.name === "draft-studio-research")).toBe(true);
    const profile = persona.current(["skill", "skill_resource_read", "todo_write", "ask_user_question", "get_goal", "create_goal", "update_goal"]);
    profile.data.systemPrompt = "用户指定的新小墨人设";
    profile.data.areas.common.tools = profile.data.areas.common.tools.filter(name => name !== "ask_user_question");
    profile.data.areas.research.skills = [];
    persona.save(profile.data, 0, ["skill", "skill_resource_read", "todo_write", "ask_user_question", "get_goal", "create_goal", "update_goal"]);
    const skill = persona.read("draft-studio-creator", "SKILL.md"); persona.write(skill.name, skill.path, skill.content + "\n新内容\n", skill.hash);
    await writeFile(path.join(home, "skills", skill.name, "dependency.lock"), "真实技能依赖文件");
    const second = repo.conversation("research", "second"), after = await runtime.inspect(second);
    expect(after.skills.some(skill => skill.name === "draft-studio-research")).toBe(false);
    expect(after.tools.some(tool => tool.name === "ask_user_question")).toBe(false);
    expect(before.tools.some(tool => tool.name === "ask_user_question")).toBe(true);
    const binding = options.persona(first), newer = options.persona(second);
    expect(binding.systemPrompt).not.toBe(newer.systemPrompt);
    expect(await readFile(path.join(home, binding.root, skill.name, skill.path), "utf8")).toBe(skill.content);
    expect(await readFile(path.join(home, newer.root, skill.name, skill.path), "utf8")).toContain("新内容");
    await runtime.prompt(second, "你好"); await (await runtime.get(second)).agent.whenIdle();
    expect(JSON.stringify(adapter.requests[0])).toContain("用户指定的新小墨人设");
    await runtime.close(); runtime = await StudioRuntime.create(options);
    expect((await runtime.inspect(first)).skills.some(skill => skill.name === "draft-studio-research")).toBe(true);
    await runtime.close(); runtime = undefined;
    const backup = await createOfflineStudioBackup(home, repo), restoredHome = path.join(root, "restored");
    await restoreStudioBackup(backup.directory, restoredHome);
    const restoredRepo = new StudioRepository(path.join(restoredHome, "db/workspace.sqlite"));
    try { const restored = new StudioPersona(restoredHome, restoredRepo); expect(restored.read(skill.name, skill.path).content).toContain("新内容"); restored.checkSnapshot(binding); } finally { restoredRepo.close(); }
    expect(await readFile(path.join(restoredHome, "skills", skill.name, "dependency.lock"), "utf8")).toBe("真实技能依赖文件");
    expect(await readFile(path.join(restoredHome, newer.root, skill.name, "dependency.lock"), "utf8")).toBe("真实技能依赖文件");
  } finally { await runtime?.close(); repo.close(); await rm(root, { recursive: true, force: true }); }
}, 30000);

test("service capability catalog is actual, disabled MCP tools disappear, and maintenance uses native Harness MCP to edit and create skills", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "draft-persona-mcp-")), repo = new StudioRepository(path.join(home, "db/workspace.sqlite"));
  let service: StudioService;
  class Maintainer extends Echo {
    async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
      this.requests.push(options); const step = this.requests.length;
      const specs = [ { name: "skill", args: { name: "draft-studio-skill-maintenance" } }, { name: "mcp__draft_studio__skill_file_read", args: { name: "draft-studio-creator", path: "SKILL.md" } }, { name: "mcp__draft_studio__skill_file_write", args: { name: "draft-studio-creator", path: "references/ai-rule.md", content: "普通人能理解的表达。", expectedHash: null } }, { name: "mcp__draft_studio__skill_create", args: { name: "ai-created", description: "从维护对话新建", content: "按证据写作。" } } ];
      const spec = specs[step - 1];
      if (spec) { yield { type: "block-start", index: 0, blockType: "tool-call" }; yield { type: "block-end", index: 0, block: { type: "tool-call", id: ToolCallId(`persona-${step}`), name: spec.name, arguments: JSON.stringify(spec.args) } }; yield { type: "finish", reason: { kind: "tool-calls" } }; }
      else { yield { type: "block-start", index: 0, blockType: "text" }; yield { type: "block-end", index: 0, block: { type: "text", text: "技能已更新" } }; yield { type: "finish", reason: { kind: "stop" } }; }
    }
  }
  const adapter = new Maintainer();
  const server = createServer(async (incoming, outgoing) => { try { const chunks: Buffer[] = []; for await (const chunk of incoming) chunks.push(Buffer.from(chunk)); const response = await handleStudioMcp(new Request(`http://127.0.0.1:${(server.address() as { port: number }).port}/mcp`, { method: incoming.method, headers: incoming.headers as Record<string, string>, ...(chunks.length ? { body: Buffer.concat(chunks) } : {}) }), service); outgoing.writeHead(response.status, Object.fromEntries(response.headers)); outgoing.end(Buffer.from(await response.arrayBuffer())); } catch { outgoing.writeHead(500); outgoing.end(); } });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  service = new StudioService(home, repo, { adapter, mcpUrl: `http://127.0.0.1:${(server.address() as { port: number }).port}/mcp` });
  try {
    const catalog = await service.personaCatalog(); expect(catalog.tools.some(tool => tool.name === "edit_goal")).toBe(false); expect(catalog.tools.some(tool => tool.name === "skill_resource_read")).toBe(true);
    const first = service.createProject("旧作品", "article", "old"); expect(service.tools(first.conversation).web_search).toBeDefined();
    expect(service.tools(first.conversation)).toBe(service.tools(first.conversation));
    catalog.profile.data.areas.common.tools = catalog.profile.data.areas.common.tools.filter(name => name !== "web_search");
    await service.savePersona(catalog.profile.data, 0);
    const next = service.createProject("新作品", "article", "new"); expect(service.tools(next.conversation).web_search).toBeUndefined(); expect(service.tools(first.conversation).web_search).toBeDefined();
    const { conversation } = service.createSkillMaintenance("draft-studio-creator", "SKILL.md");
    expect(Object.keys(service.tools(conversation)).sort()).toEqual(["skill_catalog", "skill_create", "skill_file_read", "skill_file_write", "work_status_report"]);
    await service.submit(conversation, "请更新技能并新建技能", "maintain"); const runtime = await service.getRuntime(); await (await runtime.get(conversation)).agent.whenIdle();
    expect(service.persona.read("draft-studio-creator", "references/ai-rule.md").content).toContain("普通人");
    expect(service.persona.read("ai-created", "SKILL.md").content).toContain("按证据");
    expect(adapter.requests[0].tools?.some(tool => tool.name === "mcp__draft_studio__article_save")).toBe(false);
    expect(repo.events(conversation.id, 0, 500).some(event => event.kind === "skill.loaded")).toBe(true);
    expect(service.skillMaintenanceHistory()[0].id).toBe(conversation.ownerId);
    for (let index = 0; index < 101; index++) service.createSkillMaintenance();
    expect(service.skillMaintenanceHistory()).toHaveLength(102);
    expect(service.skillMaintenanceHistory().some(item => item.id === conversation.ownerId)).toBe(true);
  } finally { await service.close(); await new Promise<void>(resolve => server.close(() => resolve())); repo.close(); await rm(home, { recursive: true, force: true }); }
}, 30000);
