---
name: draft-studio-workflow-v3
description: Execute Draft Studio research, writing, review and media tasks with the workflow-v3 tool contract, durable stage records and bounded recovery.
---

# 研究与创作执行契约 workflow-v3

本契约覆盖旧技能里的工具步骤；editorial-v2 的内容质量字段继续有效。研究价值、作者判断、读者获得、标题兑现、真实情绪与叙事标准见 draft-studio-editorial-v2，按任务读取其方法参考。

恢复先 workflow_prepare，读取当前版本、依赖与能力。需看已保存成果用 artifact_list/read/diff；阶段 JSON/Markdown 为不可变审计投影，数据库版本仍是权威，不能修改文件冒充业务保存。

工具说明与 tool_contract_read 返回的 schema 是参数权威。旧 research_save/image_generate_submit/voice_generate_submit 已退役。研究首次 research_create 提交完整 brief，后续 research_patch 明确 id/expectedRevision，只传改动字段。文章绑定的来源简报只读；补研建立当前作品自己的简报，再 project_evidence_attach 绑定新交接，不能修改来源简报或携带别的研究 questionIds。

用 evidence_select 登记已读段落连续原句，支持证据字段用 {evidenceId} 复用；不猜原句、段落和版本。支持与反方证据是冻结集合，研究比较和判断引用须在集合内。

所选文字一次保存并核对实际字数，再保存当前创作卡。article_commit 可以原子保存文字与对应创作卡。文字稳定后提交独立审校；一次批量修复全部实质问题。未变化的输入复用原任务，不能换幂等键求不同意见。可选风格偏好不触发重写。事实、核心正文或证据变化退回全审；宿主计算复检范围。

独立审校在同一个冻结会话完成。技能可并列加载且本轮仅一次；证据上下文不足时 evidence_read 读取冻结原文段落，不把摘录没出现误判成原文不存在。实质阶段可 review_checkpoint_save，最终仍需结构化提交。截断、中断、未检查保留 incomplete。审校没有通过不得冒充通过，不为了时限放宽事实门槛。

图片和口播稳定后 media_prepare 冻结当前版本计划，image_submit 只传 planId/itemId，voice_submit 传 planId/sceneId；宿主读取规格、口播和版本。失效计划重新预检，远端受理不明保留原任务核实，不能换键重发。job_wait 让出执行，由后台通知续接；不反复轮询。没有实际看图、听音须明确未检查。

错误先按 code/issues/nextAction 修正。版本冲突重读受影响对象；缺配置换 query 不会修复；同阶段同对象同根因连续两轮无进展停止该路径，继续可独立完成的部分并说明阻塞。格式补交仅一次且沿用会话和阶段时限，不重做已完成检查。
