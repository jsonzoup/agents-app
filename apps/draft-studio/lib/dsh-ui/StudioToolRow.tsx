"use client";
import React from "react";
import { IconBrowseOutlineRegular, IconSearchOutlineRegular, IconEditOutlineRegular, IconSparkleRegular } from "@deepseek-ai/dsh-client-ui-primitives";
import { ToolRow } from "./vendor/packages/client/ui-tool/src/client/tool/components/ToolRow.js";
import { TodoRow } from "./vendor/packages/client/ui-tool/src/client/tool/toolviews/todo-row.js";
import { toolRowModel } from "./vendor/packages/client/ui-tool/src/client/tool/models/tool-call-model.js";

// Only display metadata is mapped. Original wire names, arguments, errors and
// results remain in the native frozen call block and expanded IN/OUT view.
const metadata: Record<string, [string, "read" | "search" | "write" | "others", string[]]> = {
  web_search: ["搜索网页", "search", ["query"]], web_read: ["阅读网页", "read", ["url"]],
  knowledge_search: ["检索知识库", "search", ["query"]], knowledge_timeline: ["查阅时间线", "search", ["query", "entityId"]],
  document_read: ["阅读资料", "read", ["query", "documentId"]], attachment_read: ["阅读附件", "read", ["attachmentId"]],
  project_read: ["读取作品", "read", []], channel_read: ["查看渠道版本", "read", []],
  source_list: ["查看公开信源", "read", ["lens"]], source_discover: ["发现新资料", "search", ["sourceId"]], source_candidates: ["查看资料线索", "read", ["sourceId"]],
  article_save: ["保存文章", "write", ["title"]], section_save: ["保存创作内容", "write", ["kind"]],
  research_questions: ["查看研究问题", "read", []], research_question_save: ["记录研究判断", "write", ["question"]],
  research_save: ["保存研究简报", "write", ["title"]], research_finish: ["完成本轮研究", "write", ["reason"]],
  topic_review_submit: ["审校研究选题", "others", ["topicId"]], topic_submit: ["提交选题", "write", ["title"]],
  source_candidate_skip: ["记录未采用的线索", "write", ["reason"]],
  project_create: ["创建作品", "write", ["topicId"]], channel_select: ["切换内容形式", "write", ["channel"]],
  document_classify: ["整理资料分类", "write", ["rationale"]], document_archive: ["归档公开原文", "write", ["url"]],
  project_evidence_attach: ["关联研究证据", "write", ["briefId"]],
  knowledge_entity_save: ["登记知识实体", "write", ["name"]], knowledge_relation_save: ["记录证据关系", "write", ["explanation"]],
  knowledge_claim_save: ["记录可追溯观点", "write", ["title"]], knowledge_sync: ["同步检索索引", "others", []],
  image_generate_submit: ["生成配图", "others", ["prompt"]], asset_read: ["查看素材", "read", ["assetId"]],
  image_view: ["查看图片内容", "read", ["question"]],
  media_inspect: ["检查媒体素材", "others", ["assetId"]], voice_generate_submit: ["生成配音", "others", ["text"]],
  video_render_submit: ["渲染视频", "others", ["title"]], video_inspection_read: ["查看视频检查", "read", ["jobId"]],
  quality_review_submit: ["提交独立审校", "others", []], quality_report_read: ["查看审校问题", "read", ["reviewId"]],
  quality_review_retry: ["重新审校", "others", ["reviewId"]], delivery_save: ["保存本地交付", "write", []],
  progress_read: ["查看创作进度", "read", []], progress_update: ["更新创作进度", "write", ["message", "stage"]],
  job_read: ["查看后台任务", "read", ["jobId"]], job_wait: ["等待后台任务", "others", ["jobId"]],
  job_cancel: ["取消后台任务", "others", ["jobId"]], job_retry: ["重试后台任务", "others", ["jobId"]],
  skill: ["加载创作技能", "read", ["name"]], skill_resource_read: ["读取技能规范", "read", ["skillName", "resource"]],
};
const normalize = (name: string) => name.replace(/^mcp__draft_studio__/, "");
const icons = { read: IconBrowseOutlineRegular, search: IconSearchOutlineRegular, write: IconEditOutlineRegular, others: IconSparkleRegular };
const NativeToolRow = ToolRow as React.ComponentType<Record<string, any>>;
const NativeTodoRow = TodoRow as React.ComponentType<Record<string, any>>;

export default function StudioToolRow(props: Record<string, any>) {
  const name = normalize(props.toolName);
  if (name === "todo_write") return <NativeTodoRow {...props}/>;
  const model = toolRowModel(props.toolName, props.block, props.cwd, props.home);
  const [title, variant, keys] = metadata[name];
  const Icon = icons[variant];
  // args is DSH's incremental argument reader; incomplete streamed values are
  // useful previews. Never replace frozen args with a synthesized JSON payload.
  const summary = keys.map(key => props.block.args.text(key)).find(value => typeof value === "string" && value.trim())?.split(/\r?\n/)[0] ?? "";
  return <NativeToolRow useDisclosure={props.useDisclosure} t={props.t} toolName={props.toolName}
    variant={variant} icon={<Icon size={14}/>} title={title} summary={summary}
    bodyRaw={model.bodyRaw} output={model.output} errorSummary={model.errorSummary}
    state={model.state} inspect={props.inspect}/>;
}
StudioToolRow.supports = (name: string) => normalize(name) === "todo_write" || Boolean(metadata[normalize(name)]);
