import { appendFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { createUserMessage, LlmAdapter, ToolCallId, type GenerateOptions, type StreamChunk } from "@deepseek-ai/dsh-llm";
import { StudioRepository } from "../../lib/studio/repository";
import { StudioRuntime } from "../../lib/studio/runtime";

const home = process.argv[2];
if (!home || !path.basename(home).startsWith("draft-crash-")) throw new Error("Isolated crash fixture Home required");
class CrashAdapter extends LlmAdapter {
  async *stream(_options: GenerateOptions): AsyncIterable<StreamChunk> {
    yield { type: "block-start", index: 0, blockType: "tool-call" };
    yield { type: "block-end", index: 0, block: { type: "tool-call", id: ToolCallId("external-submit"), name: "external_submit", arguments: "{}" } };
    yield { type: "finish", reason: { kind: "tool-calls" } };
  }
}
const repo = new StudioRepository(path.join(home, "db.sqlite"));
const runtime = await StudioRuntime.create({ home, repository: repo, adapter: new CrashAdapter(), provider: "fixture", model: "fixture", skillRoots: [],
  setup: async (ctx, agent) => {
    ctx.tools.register({ name: "external_submit", description: "Isolated irreversible submission fixture", parameters: { type: "object", properties: {}, additionalProperties: false },
      output: { schema: { type: "object", properties: {} }, render: () => [] },
      async execute() {
        await appendFile(path.join(home, "submission-count"), "submitted\n");
        await ctx.sessions.flush(agent.session);
        await writeFile(path.join(home, "crash-ready"), "ready");
        await new Promise(() => {});
        return undefined;
      },
    });
  },
});
const conversation = repo.conversation("project", "original");
const message = createUserMessage({ source: { kind: "user" }, content: [{ type: "text", text: "Complete original task without repeating submission" }] });
repo.put("crash_input", "original", { conversation, message }, 0);
await runtime.prompt(conversation, "", message);
// Keep the process alive while the native tool remains in flight.
setInterval(() => {}, 1000);
