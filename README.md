# Atoms Demo

一个免登录、可交互的 AI 单页应用生成器 Demo。前端使用 Vue 3、Vite 和 Element Plus；Node API 将 DeepSeek 流式结果通过 SSE 返回。预置任务板无需模型额度即可体验。

## 本地运行

需要 Node.js 22+ 和 PostgreSQL。`backend/.env.example` 默认允许本机回环连接跳过平台调用限额；该豁免只认本机 socket，Render 的 `UNLIMITED_LOCAL` 明确设为 `false`。DeepSeek 仍按其账户规则计费。

1. 在 `backend` 目录运行 `npm ci`，复制 `.env.example` 为 `.env`，填写 DeepSeek Key 和可访问的数据库连接串。本机没有 PostgreSQL 时，可将可信数据库连接串填在本机 `.env`。
2. 在 `backend` 目录运行 `npm run install:browser`、`npm run migrate`、`npm start`。Playwright Chromium 安装在 `backend/node_modules`，不使用 C 盘临时目录。
3. 在 `frontend` 目录运行 `npm ci`，复制 `.env.local.example` 为 `.env.local`，再运行 `npm run dev`。本地页面会直连本机 API，不会误用 Render API。

模型 Key 只保存在后端，不能设置为 `VITE_` 变量。

## 用量保护

- 全局最多 20 次模型调用；单 IP 每滚动小时最多 6 次。
- 可在后端配置 `UNLIMITED_IPS`，用逗号分隔精确公网 IP；匹配的 IP 跳过全局和单 IP 限额。只填可信个人网络的公网地址，变更网络或动态 IP 后需更新。共享 NAT 下的其他用户也会获得相同豁免；DeepSeek API 本身仍可能产生费用。
- 请求发往模型前先在 PostgreSQL 事务中占用配额。取消或失败的已派发请求也计数，不自动重试。
- Prompt 上限 3,000 字符；模型输出有大小上限。
- 自动化测试使用模拟服务，不消耗 DeepSeek 额度。

## 部署

- 前端：GitHub Pages。配置仓库 Pages 使用 GitHub Actions，添加仓库变量 `VITE_API_BASE_URL` 指向 Render 服务，并推送 `main` 分支。
- 后端与 PostgreSQL：Render。`render.yaml` 提供服务模板；设置 `DEEPSEEK_API_KEY` 和 `FRONTEND_ORIGINS`。服务启动时会幂等执行数据库迁移。
- 生成流程先调用模型拆解需求与架构计划，用户勾选确认功能后再生成。每次需求分析、代码生成和自动修复都计入模型额度；默认自测失败后最多自动修复 2 次（`MAX_VERIFY_REPAIRS` 可设为 0–2）。提交版本前运行 Node 静态规则检查与隔离 Playwright 交互验收；验收未通过不会保存新版本。若验收器自身无法启动，则停止并报告环境故障，不再调用模型修复。
- 生成请求通过客户端 `requestKey` 和 PostgreSQL 租约实现跨实例幂等：同一用户的相同请求键只允许一个实例调用模型；处理中重复提交返回冲突，成功后的重放直接返回已保存版本，过期租约允许恢复。相同请求键不可用于不同内容；失败或中断后可用原请求键重试。
- 前端直接访问 Render API；Render 提供 HTTPS 和服务路由，此架构不要求 Docker 或 Nginx。

Render 免费服务可能休眠，首次请求需要等待唤醒。提交前检查 GitHub Pages、`/health`、CORS 和额度，然后用真实模型完成一次生成与一次追改。不要把密钥、招聘方原始题面或带密钥日志提交到公开仓库。

## 已知范围

最多 10 个版本保存在当前浏览器 localStorage，不跨设备同步。

### 生成前的浏览器验收

本地在 backend 目录运行 `npm run install:browser` 安装 Chromium。Render 的 `render.yaml` 已在构建阶段安装 Playwright Chromium，并设置 `PLAYWRIGHT_BROWSERS_PATH=0`；下次部署会按此配置安装浏览器。

DeepSeek 输出 Vue 源码、功能说明和声明式验收步骤。服务端运行类型检查、Vite 生产构建和隔离 Playwright 交互测试；同一份工程全部通过才保存、预览和导出。生成代码问题最多自动修复两次；构建或验收器环境故障会停止并报告，不额外调用模型。检查范围限于声明的路径。

### 免费计划下查看请求阶段日志

Render 的免费计划可在服务的 **Logs → Application logs** 查看后端结构化日志。生成请求的 SSE 首个 `status` 事件会带 `requestId`；复制该值并在 Application logs 中搜索，可按 `generation.started`、`generation.model_started`、`generation.verification_started`、`generation.saved` 等事件追踪同一请求。需求分析失败时，响应 JSON 也会返回 `requestId`。日志只保留阶段、耗时、调用序号及错误类别，不记录用户提示词、DeepSeek 密钥或生成页面源码。`model_started` 表示后端开始发起模型请求，`generation.model_completed` 表示生成结果已返回；`cancelled_before_model`、`client_disconnected` 与 `paused` 可区分调用前取消、客户端断开和主动暂停。`quotaAllowed` 表示配额策略放行，`quotaCharged` 表示全局/IP 计数器实际增加；白名单请求会放行但不扣平台额度。额度拒绝及验收器故障也会单独记录，验收器故障不会自动触发模型修复。

