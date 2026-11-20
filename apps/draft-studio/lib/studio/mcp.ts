import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import type { StudioService } from "./service";
import { StudioError } from "./repository";
import { boundedRequest } from "./http";
import {modelToolResult} from './tool-receipts';
import { z } from "zod";
import {randomUUID} from "node:crypto";
import {toolFailure} from "./tool-errors";

/** A fresh stateless wire per request; business identity is the scoped bearer, never a tool argument. */
export async function handleStudioMcp(request: Request, service: StudioService): Promise<Response> {
  const url = new URL(request.url);
  if (!["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)) return new Response("仅允许本机访问。", { status: 403 });
  const origin = request.headers.get("origin");
  if (origin && origin !== url.origin) return new Response("来源不匹配。", { status: 403 });
  const conversation = service.authorize((request.headers.get("authorization") ?? "").replace(/^Bearer /, ""));
  if (!conversation) return new Response("会话凭据无效。", { status: 401 });
  const bounded = await boundedRequest(request);
  if (!bounded) return new Response("请求超过 1 MiB 上限。", { status: 413 });
  // Validate calls at the application boundary as well, so SDK prevalidation
  // cannot replace actionable error envelopes with a generic JSON-RPC fault.
  let incoming: any;try{incoming=await bounded.clone().json();}catch{}
  if(incoming?.method==='tools/call'){
    const name=String(incoming.params?.name??''),spec=service.tools(conversation)[name];
    if(spec){const parsed=spec.schema.safeParse(incoming.params?.arguments??{});if(!parsed.success){
      const failure=toolFailure(parsed.error);
      service.repo.append(conversation.id,'execution.tool',{name,elapsedMs:0,errorCode:failure.code,stage:'validation'});
      if(!spec.readOnly)service.repo.put('tool_candidate',randomUUID(),{ownerType:conversation.ownerType,ownerId:conversation.ownerId,conversationId:conversation.id,tool:name,status:'invalid',candidate:incoming.params?.arguments,validation:failure},0);
      return Response.json({jsonrpc:'2.0',id:incoming.id,result:{isError:true,content:[{type:'text',text:`${failure.code}: ${JSON.stringify(failure)}`}],structuredContent:{error:failure}}});
    }}
  }
  const server = new McpServer({ name: "draft_studio", version: "1.0.0" });
  for (const [name, tool] of Object.entries(service.tools(conversation))) {
    server.registerTool(name, { description: tool.description, inputSchema: tool.schema, annotations: { readOnlyHint: tool.readOnly, destructiveHint: false, idempotentHint: tool.readOnly || "idempotencyKey" in tool.schema.shape } }, async (args, extra) => {
      try {
        let result = modelToolResult(name,await tool.execute(args, extra.signal));
        const serialized=JSON.stringify(result);
        if(serialized?.length>24000&&service.tools(conversation).artifact_read&&['aihot_query','web_read','document_read','project_read','research_brief_read','knowledge_search','source_discover','source_candidates','artifact_diff'].includes(name)){
          const artifactId=service.stages.captureResult(conversation.ownerType,conversation.ownerId,name,result);
          await service.stages.flush();
          result={artifactId,characters:serialized.length,partial:true,preview:serialized.slice(0,12000),nextAction:'完整工具结果已登记落盘；artifact_read 按行定位，或用原工具的段落/分页参数精读。未返回部分不算已读。'};
        }
        return { content: [{ type: "text" as const, text: JSON.stringify(result) }], structuredContent: { result } };
      } catch (error) {
          const failure=toolFailure(error);
          return { isError: true, content: [{ type: "text" as const, text: `${failure.code}: ${JSON.stringify(failure)}` }], structuredContent: { error: failure } };
      }
    });
  }
  const transport = new WebStandardStreamableHTTPServerTransport({ enableJsonResponse: true });
  await server.connect(transport);
  try { return await transport.handleRequest(bounded); }
  finally { await server.close(); }
}
