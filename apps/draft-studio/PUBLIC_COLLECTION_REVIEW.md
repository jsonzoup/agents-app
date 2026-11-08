# 公开信源采集排查与修复（2026-11-01）

## 结论与旧版对照

arXiv 失败的首要原因是应用生产构建把 `pdfjs-dist` 打入服务端 chunks；PDF.js 随后相对导入不存在的 `pdf.worker.mjs`。网络下载成功也无法提取正文。第二个错误是将 papers 类别的“入口只提供发现”误作整个信源的能力限制，导致已验证全文仍不能启用。

旧版 `lib/reader.ts` / `server/app.ts` 使用搜索发现候选、直接 HTTP 正文读取、Jina Reader 兜底。优点是分层读取，缺点是明确不支持 PDF、主体选择粗糙，且 Reader 失败回退包含登录墙，不能原样迁入本轮公开全文门禁。新链路仍保留小墨原生 web_search；发现摘要不能代替正文。

本轮检查官方 arXiv [自动访问说明](https://info.arxiv.org/help/robots.html)、[API 手册](https://info.arxiv.org/help/api/user-manual.html)、分类 RSS 与实际 PDF/HTML。RSS 周末确实返回空 channel；保留最近目录回退。访问需节制，站点拒绝访问时不继续尝试替代路径。

Jina Reader 本次无密钥公开请求返回 HTTP 401，没有证明可作为可用兜底，因此未接入新证据链。旧 Reader 配置仅适用于旧链路，不意味着新采集默认使用 Jina。暂不增加浏览器集群、代理轮换或第三方付费采集服务。

## 已实现

- `next.config.ts` 外置 PDF.js，保持 worker 相对加载；`pdf-text.ts` 保留逐页文本，支持取消和资源释放，限制单篇页数。扫描 PDF 明确不支持。
- `sources.ts`：arXiv abs 读取 PDF，非访问拒绝/限流时可回退官方完整 HTML；绝不接受摘要。HTTP 的 abs/PDF/HTML 发现链接归一到 HTTPS，每个论文版本只保留一个候选。
- arXiv 请求起始时间按宿主串行间隔至少三秒；公开幂等 GET 对临时网络故障、408/429/部分 5xx 最多重试两次，遵守有界 Retry-After，取消立即停止。401/403/404、私网、解析失败不重试。保留逐次 DNS 检查、固定已验证 IP、重定向检查及正文体积上限。
- 信源启用依赖站点真实策略及已验证全文，修正旧 papers 类别标记；保留手动禁用。课程或论文摘要聚合入口仍可保持仅发现。
- 发现识别空覆盖链接的 aria-label，忽略导航/脚本/页脚，以及 `:href`、`data-href` 等非真实链接；日期路径优先新日期。
- The Batch 覆盖卡片、Eugene Yan 的 notebody、Distill 的 d-article、Meta 站点限定正文容器、NIST 正文区域和 arXiv ltx_document 已适配。正文识别后仍走完整性和主题门禁。
- ACL 首页最多继续读取两个最近会议表，再取具体论文 PDF；编号 0 的卷前言不采。无递归整站爬取。
- `scripts/diagnose-public-sources.ts --live` 可重复执行有界公开检查，记录发现/全文阶段、失败码与样本，应用知识规则后才标记样本通过。无模型调用、不写用户 Home。

## 真实验证及限制

逐样本记录见 `PUBLIC_SOURCE_DIAGNOSTICS.json`；后续 a16z 与 ACL/HF Papers 复核分别见 `PUBLIC_SOURCE_A16Z_DIAGNOSTICS.json`、`PUBLIC_SOURCE_PAPERS_DIAGNOSTICS.json`，后者覆盖较早结果。

| 来源 | 本次读取结果 |
|---|---|
| arXiv cs.AI / cs.CL / cs.LG | 全文 60,634 / 140,639 / 263,073 字符，17 / 37 / 69 页 |
| arXiv 1706.03762 HTML | 官方完整 HTML 提取 42,561 字符；未虚构 PDF 页码 |
| The Batch | 完整一期 23,114 字符 |
| Eugene Yan | 正文 25,810 字符 |
| Meta AI | 正文 7,675 字符 |
| Distill | 正文 50,477 字符 |
| NVIDIA Newsroom | 正文 6,042 字符 |
| NIST | 正文 2,766 字符 |
| Qwen 旧研究站 | 正文 14,110 字符 |
| a16z | 修复导航发现后 GPU 工程文章 18,856 字符；一条站点自身坏链接仍 404，非 AI 页面按规则跳过 |
| ACL | 会议表发现 → 论文 PDF，6 页、23,406 字符 |
| OpenReview 首页 | 当前未发现具体论文；API 试请求遇验证页/网络错误，不能声明恢复 |
| Qwen 新博客 | 当前 SPA 无可用文章发现结果，仍待接口适配；旧研究站可用 |
| HF Papers | 仅发现入口，不能独立作为论文全文验证；需接 arXiv 原文 |
| CNBC / The Verge | 本次各两个样本标记不公开或订阅预览，保留排除，不推断全站收费 |

样本成功不等于全站所有文章可抓，也不等于已经更新用户的来源验证状态。每篇正文仍需执行实际发现、栏目归属、公开性、内容主题、去重与版本检查。

`tests/studio-server.smoke.mjs --live-pdf` 在隔离 Home 启动真实 Next 生产服务，通过受鉴权 HTTP verify 路由验证 PDF 提取、归档、页码及读取；无付费模型调用。第一篇旧论文 PDF 请求超时，官方 HTML 也暴露嵌套容器误判，已据此修正并另测最新 PDF 成功；保留实际失败，不能只凭 Bun 测试宣布生产修好。

本轮没有修改 DeepSeek Harness 上游，也没有修改或清理用户 Home。8794 原服务仍有作品任务运行，未强制中断切换；隔离测试结果与在线部署状态分开记录。

## 验证记录

- 相关 45 项行为测试通过。最终完整回归：`bun run test:studio --timeout 20000`，39 个文件、156 项、2,774 次断言全部通过。首轮使用默认 5 秒时限有两项 MCP 初始化超时；已记录并使用 20 秒上限重跑完整套件，未删除断言或跳过测试。
- `bun run typecheck` 通过；最终独立生产构建 `.next-public-collector-final` 通过，BUILD_ID 为 `rEGt6J0ytkVaKNpC1sdKr`。
- 最终编译 HTTP smoke 与五个真实全文样本全部通过，记录见 `PUBLIC_COLLECTION_PRODUCTION_VERIFICATION.json`。这一验证使用真实生产接口和暂存 Home，并非页面占位或模拟 PDF worker。
- 本轮没有实际浏览器交互验证；采集问题通过真实 HTTP 验证，没有据此宣称浏览器端验证通过。
- 结束前在线 `/api/studio/tasks` 仍有作品与研究任务运行，因此没有重启旧服务、没有批量改写用户信源状态。更新尚未切换到 8794。
