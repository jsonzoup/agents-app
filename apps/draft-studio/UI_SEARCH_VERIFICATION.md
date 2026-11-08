# 界面、知识库与搜索修复验证

日期：2026-11-01。范围仅 `apps/draft-studio/`，上游只读，保留用户资料。

## 本轮实现

1. 页面移除 1160px 主体限宽，桌面两侧 28px、小屏 16px；模型设置使用自适应卡片网格。
2. 小墨按参考图调整：简洁标题、绿色头像、平面工具活动、可展开思考摘要/嵌套调用、工作计划、底部附件和发送、真实上下文环及 token 浮层。没有度量显示未知；工具原始参数和结果仍可展开。继续复用 Harness Markdown，不伪造会话和进度。
3. 知识库与引擎设置显示明确 readiness；缺少独立 Embedding 密钥时解释原因并链接配置，配置深链可定位卡片。关键词与图谱继续工作；真实语义服务尚未通过，不能把提示改善称为语义修复完成。
4. 原生 Node DuckDuckGo 网页搜索无需 Python/密钥，解析真实结果并解码跳转，保留 URL 参数；限制响应大小、超时、节流与验证码冷却，不自动使用收费后备。接入上游契约所用 DeepSeek Search API，保留 Tavily。搜索设置可选择服务并保存/测试；每次研究绑定原配置。只给 DeepSeek 官方域名复用文本密钥，不把 Tavily 密钥转发到其他提供方。
5. `/api/studio/search/test` 有本机会话校验、输入验证及测试间隔限制；真实搜索结果仍标 `evidence:false`，需阅读全文归档后采用。

## 验证证据

- `SEARCH_VERIFICATION.json`：隔离 Home，一次 DuckDuckGo、一次 DeepSeek 真实搜索各返回 8 条。无媒体生成，未返回费用数值。
- `tests/studio-search.test.ts`：解析、验证码、空壳、超长查询、域名/日期、错误/超时/取消、大小上限、凭据边界、provider 切换、readiness。
- `tests/studio-ui.test.tsx`：真实/未知/超窗上下文值，嵌套调用、错误和参数转义；此为组件渲染测试，不能替代浏览器。
- `.next-ui-search` 独立生产构建通过。
- `DRAFT_STUDIO_DIST_DIR=.next-ui-search node tests/studio-server.smoke.mjs` 通过：7 路由、52 工具、13 技能，以及搜索配置、CSRF、空输入、模拟真实协议响应和限流。用户 Home 未触碰。
- 并行构建期间全套测试有一次 crash worker 启动超时；独立重跑 2/2 通过（原会话恢复和 Node 自然退出），未修改恢复逻辑或放宽断言。随后串行全套复验结果另附。
- 浏览器连接返回 `Local browser use is disabled in Work settings`。390/768/1280/1440 真实视觉、键盘、滚动、深链交互尚未验证，不标完成。已请求用户开启，本轮其他工作继续。

## 运行与保留事项

旧构建 `.next-refactor-check` 保留。上线前检查新旧任务，等待正在运行的用户创作结束；不因更新中断它。界面改变不意味着既有 47 项全量规格已全部交付，剩余验收继续见 `IMPLEMENTATION_STATUS.md`。

最终串行回归：89 pass、0 fail、900 断言、31 文件（43.95s）。并行启动超时独立和全套重跑均通过。

类型检查最终通过。`git diff --check` 通过，上游 `git status --short` 为空。

### 切换状态

2026-11-01 04:44 UTC：运行任务 1 个，文章 session 正在原生 ask-user 调用等待回答。生产仍为 `.next-refactor-check`（PID 30676）；新版 `.next-ui-search` 已完成隔离验证，未强制打断当前调用。已向用户询问切换时机，保留原 session、用户配置和 Home。

### 验证边界

- 布局和组件已实现且构建/SSR 测试通过；截图对照、四尺寸视觉与交互不算通过。
- 语义检索缺 Embedding 凭据，未假造可用状态，未借用图片或 TTS 密钥。
- 默认新会话使用免费 DuckDuckGo；原会话继续冻结其原搜索设置，保存新配置不会偷偷改写历史会话。
- 真实结果可能含收费网站或错误线索；结果仅用于发现，全文验证仍排除收费/非公开/不可抓取材料。
- PDF 标准字体警告仍存在，本次未把它当作已修复。
