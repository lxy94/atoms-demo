# Atoms Demo

一个免登录、可交互的 AI 单页应用生成器 Demo。前端使用 Vue 3、Vite 和 Element Plus；Node API 将 DeepSeek 流式结果通过 SSE 返回。预置任务板无需模型额度即可体验。

## 本地运行

需要 Node.js 22+ 和 PostgreSQL。

1. 在 `backend` 目录执行 `npm ci`，配置环境变量后运行 `npm run migrate` 和 `npm start`。
2. 在 `frontend` 目录执行 `npm ci`，复制 `.env.example` 中的 `VITE_API_BASE_URL` 到 `frontend/.env.local`，再运行 `npm run dev`。

后端环境变量：`DATABASE_URL`、`DEEPSEEK_API_KEY`、`DEEPSEEK_MODEL`、`RATE_LIMIT_SALT`、`FRONTEND_ORIGINS`、`GLOBAL_LIMIT`、`IP_HOURLY_LIMIT`、`MAX_VERIFY_REPAIRS`。模型密钥只保存在后端，不能设置为 `VITE_` 变量。

## 用量保护

- 全局最多 20 次模型调用；单 IP 每滚动小时最多 6 次。
- 请求发往模型前先在 PostgreSQL 事务中占用配额。取消或失败的已派发请求也计数，不自动重试。
- Prompt 上限 3,000 字符，HTML 30 KB，模型单次输出最多 6,000 tokens。
- 自动化测试使用模拟服务，不消耗 DeepSeek 额度。

## 部署

- 前端：GitHub Pages。配置仓库 Pages 使用 GitHub Actions，添加仓库变量 `VITE_API_BASE_URL` 指向 Render 服务，并推送 `main` 分支。
- 后端与 PostgreSQL：Render。`render.yaml` 提供服务模板；设置 `DEEPSEEK_API_KEY` 和 `FRONTEND_ORIGINS`。服务启动时会幂等执行数据库迁移。
- 生成流程先调用模型拆解需求与架构计划，用户勾选确认功能后再生成。每次需求分析、代码生成和自动修复都计入模型额度；默认自测失败后最多自动修复 2 次（`MAX_VERIFY_REPAIRS` 可设为 0–2）。提交版本前运行 Node 静态规则检查与隔离 Playwright 交互验收；验收失败不会保存新版本。
- 前端直接访问 Render API；Render 提供 HTTPS 和服务路由，此架构不要求 Docker 或 Nginx。

Render 免费服务可能休眠，首次请求需要等待唤醒。提交前检查 GitHub Pages、`/health`、CORS 和额度，然后用真实模型完成一次生成与一次追改。不要把密钥、招聘方原始题面或带密钥日志提交到公开仓库。

## 已知范围

HTML/CSS/JavaScript 在 sandbox iframe 中运行；验收清单由用户手动确认，系统不尝试自动理解任意自然语言并执行 Playwright 测试。工作区及最多 10 个版本保存在当前浏览器 localStorage，不跨设备同步。

### 生成前的浏览器验收

在 backend 下运行 npm ci 和 npx playwright install chromium --only-shell。构建和启动时使用相同的 PLAYWRIGHT_BROWSERS_PATH，设为 0 可将浏览器安装在项目依赖目录。Render 的已有服务也需更新构建命令及环境变量。

DeepSeek 在一次响应内同时生成 HTML 和声明式 steps。Playwright 使用禁止外网访问的独立页面和沙箱 iframe 检查脚本、可见元素、操作结果及数字块重叠。仅检查通过才保存并发送 done。自测失败保留旧版本，不自动重试，已发起的模型请求仍计入额度。此检查仅覆盖指定路径，不保证所有功能正确。

