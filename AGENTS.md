# Agent 行为约束（saas-starter 项目）

## 必须遵守

1. **不得擅自安装任何 npm / pnpm / pip / go 等依赖包**。需要安装时必须先向用户说明用途、依赖名、版本（如果有特定版本要求），得到明确同意后再执行。

2. **不得擅自修改全局配置**（包括但不限于系统环境变量、npm/pnpm 全局配置、git 全局配置、hosts 文件）。需要改动时先请示。

3. **不得在项目目录外创建文件**。所有改动必须在工作目录内。

4. **输出错误时必须附带完整堆栈**，不能只给 "fetch failed" 这种笼统描述。

## 项目约定

- 技术栈：Next.js 15 (App Router) + React 19 + TypeScript + Tailwind 4 + Drizzle ORM + PostgreSQL + Stripe
- 认证：jose JWT + bcrypt + Server Actions；OAuth (Google/GitHub) 手写流程
- State 管理：SWR（客户端）+ Server Components（服务端）
- 支付：Stripe Checkout + Webhook
- 数据库迁移：手写 SQL 或 Drizzle 迁移脚本

## 开发环境注意事项

- Windows + Node.js v22.22.1 + pnpm
- 本地 PostgreSQL 在 localhost:5432，库名 `saas_starter`
- Stripe Test Mode，测试卡 `4242 4242 4242 4242`
- 本地代理在 `127.0.0.1:10808`（HTTP CONNECT），Node.js 原生 fetch 不认系统代理，调用 Google 域名时会失败
