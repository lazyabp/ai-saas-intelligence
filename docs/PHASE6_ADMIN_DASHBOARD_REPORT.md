# Phase 6 报告：Admin Dashboard（Worker / Queue / Job 监控与控制）

日期：2027-01-02（环境时间）  
范围：`API-Driver.md` §12 / §15 Phase 6、`docs/MIGRATION_PLAN.md` Phase 6、任务 #67–#70  
状态：**已完成实现与验证，等待用户批准进入 Phase 7**

---

## 1. 文件创建

- `app/(admin)/admin/monitoring/jobs/[id]/page.tsx` — 作业详情页（`/admin/monitoring/jobs/:id`）：作业字段（类型/状态/优先级/供应商/sourceId/modelId/runId/attempts/timeout/worker/队列状态/各时间戳）、错误码与错误消息、payload JSON、作业日志表（attempt/stage/level/message/metadata/worker/createdAt），以及 retry/cancel 操作；未知作业走 `notFound()`
- `worker/phase6-admin-ui.check.mjs` — Phase 6 集成检查脚本（86 checks），自启生产 Next.js（3106），播种隔离的供应商/Worker/作业/日志/临时普通用户，验证访问控制、渲染、i18n、UI retry/cancel（解析并提交页面渲染出的 server-action 表单）、监控 API 一致性、HTML 密钥泄露扫描，并清理所有数据/队列/进程
- `docs/PHASE6_ADMIN_DASHBOARD_REPORT.md` — 本报告

## 2. 文件修改

- `app/(admin)/admin/monitoring/page.tsx` — 重写为完整监控驾驶舱：
  - Health metrics：Active / Offline / Draining workers、最久心跳间隔、Active / Pending / Completed / Failed / Dead-letter / Stalled jobs、平均执行时间、重试次数
  - Rates：供应商采集成功率、解析失败率、价格校验失败率、通知送达成功率
  - Queue overview：队列名、可用性/错误、waiting / active / delayed / prioritized / completed / failed 计数
  - Notification deliveries 摘要（total / queued / sent / failed / skipped）
  - Workers 表：workerId、有效状态（active/draining/offline）、并发、版本、当前活跃作业数、心跳间隔、最近心跳、注册时间、能力摘要（只展示 `jobTypes` 字符串或键名，不输出 hostname/pid/原始 capabilities）
  - Jobs 区：状态筛选标签（all + 6 种状态）、分页（`?status=&supplierSlug=&page=`）、类型/状态/供应商/attempts/worker/创建时间/错误/操作列，ID 链接到详情页
  - Failed jobs 区：failed + dead_letter 列表，含错误码/错误消息/更新时间与 Retry 操作
  - Provider collection history：每个供应商的总作业数、各状态计数、成功率、平均耗时、最近作业时间、最近错误码
  - Review queue 区：pending 候选数、`/admin/reviews?status=pending` 与 `/admin/review-logs` 链接
  - 保留并 i18n 化：定时采集概览、触发采集表单、采集运行表、快照历史表
  - 顶部 `MonitoringRefresh`（立即刷新 + 可选 15s 自动刷新）
- `app/(admin)/admin/collection-actions.ts`
  - 新增 `retryJobAction`、`cancelJobAction`（`validatedActionWithAdmin`，校验 jobId，调用既有 `retryCollectionJob` / `cancelCollectionJob`，`revalidatePath('/admin/monitoring')` 与详情页，返回结构化成功标记/错误）
  - `triggerCollectionAction`：queued 模式返回 `jobId` 与 `jobStatus` 供表单展示详情链接；inline/queued 成功后 `revalidatePath` 监控页（inline 还刷新审核页）
- `components/collection/admin-forms.tsx`
  - 新增 `MonitoringRefresh`（客户端刷新控件，自动刷新默认关闭）
  - 新增 `JobActions`（按作业状态展示 Retry / Cancel 表单，`useActionState` + `router.refresh()`，成功/错误提示）
  - `TriggerCollectionForm` 接入 i18n 并在 queued 后展示 `Queued job #id (status)` 详情链接
  - `ReviewDecisionForm` 行为保持不变（保留原有审核页面兼容）
- `lib/jobs/queue.ts` — `getQueueHealth()` 的 `getJobCounts` 增加合法状态 `prioritized`（BullMQ 对带 priority 的作业使用 prioritized 集合；`paused` 不是 BullMQ v6 的 JobType，故未加入）
- `lib/locales/en.json`、`lib/locales/zh.json` — 同步新增 `adminMonitoring` 词典块（约 140 个键，包含 `jobStatus.*`、`workerStatus.*` 动态前缀键）；两份字典键完全一致（共 1097 键，缺失 0 / 多余 0）

## 3. 架构决策

1. **复用 Phase 1–5 控制面能力，不新增后台 API 或表**
   - 页面直接调用 `getMonitoringOverview`、`getWorkerMonitoring`、`getProviderMonitoring`、`listFailedJobs`、`listCollectionJobs`、`getCollectionJobDetail`、`getScheduleOverview`、`getCollectionOverview`、`listCollectionRuns`、`listSnapshots`；这些查询均带 `'server-only'`，仅在服务端组件执行。
   - 作业操作走既有 `lib/jobs/service.ts` 的 `retryCollectionJob` / `cancelCollectionJob`，自动复用其状态机校验（仅 `failed|dead_letter|cancelled` 可重试，仅 `queued` 可取消）、幂等键重建、日志写入与 BullMQ 入队/移除。
2. **作业控制使用 Server Actions + 渐进增强表单**
   - 与现有 admin（plans/users/reviews）一致，表单由 `validatedActionWithAdmin` 保护；管理员校验失败返回 `Forbidden` 且不改动数据。
   - 表单在 SSR HTML 中带 React 隐藏 action 字段，无 JS 也能提交；客户端使用 `useActionState` 并在成功后 `router.refresh()` 同步列表。
3. **监控页刷新策略**
   - 服务端 `dynamic = 'force-dynamic'` 每次请求实时聚合；客户端提供手动"立即刷新"和可选的 15 秒自动刷新（默认关闭，避免常驻轮询负载）；不使用 SSE/WebSocket。
4. **安全与信息最小化**
   - 监控页面与详情页均先 `requireAdmin()`（未登录重定向 `/sign-in`，非管理员重定向 `/dashboard`）；管理 API 已有 401/403。
   - HTML 中不渲染任何环境变量、Redis/PostgreSQL 连接串、Worker API key、Resend key、Worker hostname/pid、worker_credentials 等；Worker 能力仅显示 `jobTypes` 字符串列表或键名；日志 metadata 仅显示作业本身产生的标识（如 bullJobId、错误码）。
   - 队列错误仅显示 `QUEUE_UNAVAILABLE` 代码，不暴露内网地址。
5. **作业详情独立路由**
   - `/admin/monitoring/jobs/[id]` 与监控列表解耦，详情包含完整 payload、attempts、队列状态与最多 500 条日志；未知/非法 ID 触发 `notFound()`。
6. **i18n**
   - 监控页与详情页全部标签走 `t('adminMonitoring.*')`，英文/中文同键同步；状态/Worker 状态通过模板前缀键按值翻译。
7. **无 DB 变更 / 无新依赖**
   - 现有 `collection_jobs`、`collection_job_logs`、`worker_instances`、`worker_heartbeats` 表及其索引已覆盖监控聚合查询，无需新增迁移。

## 4. DB 变更

无。未新增/修改表、列、索引或迁移文件；未修改既有迁移。

## 5. 依赖变化

无。未安装任何新包；继续使用既有 `bullmq`、`ioredis`、`drizzle-orm`、`postgres`（测试脚本）。

## 6. 测试执行与结果

| 检查项 | 结果 |
| --- | --- |
| `node worker/phase6-admin-ui.check.mjs`（自启生产服务 3106） | **86 passed, 0 failed** |
| `tsc --noEmit`（根项目） | exit 0 |
| `tsc -p worker/tsconfig.json` | exit 0 |
| `next build`（`NODE_ENV=production`） | exit 0 |
| `lib/intelligence/i18n.check.mjs` | 28 passed, 0 failed |
| `lib/db/phase1-schema.check.mjs` | 22 passed, 0 failed |
| `lib/billing/phase6-entitlements.check.mjs` | 38 passed, 0 failed |
| `worker/phase1-worker-infra.check.mjs` | 25 passed, 0 failed |
| `worker/phase2-control-plane.check.mjs` | 83 passed, 0 failed, 0 skipped |
| `worker/phase3-collection.check.mjs` | 50 passed, 0 failed |
| `worker/phase4-monitoring.check.mjs` | 48 passed, 0 failed |
| `worker/phase5-notifications.check.mjs` | 61 passed, 0 failed |
| `lib/collection/phase3-adapters.check.mjs` | 82 passed, 0 failed |
| `lib/collection/phase5-parsers.check.mjs` | 73 passed, 0 failed |
| `lib/collection/phase5-integration.check.mjs` | 54 passed, 0 failed |

`phase6-admin-ui.check.mjs` 覆盖项：
- 访问控制：未登录 `/admin/monitoring` 重定向 `/sign-in`；非管理员被 `requireAdmin` 重定向 `/dashboard` 且响应不含监控数据；管理 API 未登录 401、非管理员 403。
- 播种渲染：隔离供应商 + active/offline 两个 Worker + queued/failed/dead_letter/completed/stalled(stalled by timeout) 五类作业与日志；监控页渲染 Worker 表（含心跳年龄、活跃作业数、能力，且不暴露 hostname/pid）、健康指标卡、四类成功率/失败率数值（与 `/api/v1/admin/monitoring/overview` 一致）、队列概览（含 `prioritized` 计数）、失败作业错误码/消息、供应商采集历史、通知摘要、审核队列链接、定时采集/运行/快照区块。
- 筛选与分页：`?status=queued`、`?status=failed` 范围正确，`?page=2` 正常返回。
- 作业详情：`/admin/monitoring/jobs/:id` 渲染标题、payload、attempts/worker、错误码/消息、队列状态、全部日志（stage/level）；queued 作业仅有 Cancel 表单；未知 ID 返回 not-found 标记。
- UI 操作（通过页面实际渲染的 server-action 表单提交，非直接调 API）：
  - 列表页对 failed 作业点击 Retry → DB 状态重置为 queued、attempt_count=0、错误清空、写入 retry/enqueued 日志、生成 bull_job_id 且 Redis 队列存在该作业。
  - 列表页对 queued 作业点击 Cancel → DB 状态 cancelled、写入 `Job <id> cancelled by administrator` 日志。
  - 详情页对 cancelled 作业点击 Retry → 重新入队、新幂等键、队列存在。
  - 非管理员提交同一 Retry 表单 → 被拒绝（响应含 Forbidden），dead_letter 作业状态与日志数不变。
- 操作后状态：监控页失败列表随重试更新（旧错误消失、dead_letter 仍在）；供应商历史计数与最终队列计数一致（queued 2、active 1、completed 1、dead_letter 1、failed 0）。
- i18n：`admin_locale=zh` 下监控页与详情页渲染 zh 标签且不混入英文探针值；en/zh `adminMonitoring` 键数量一致。
- 密钥泄露扫描（监控页、筛选页、详情页、zh 页）：不含 `AUTH_SECRET`、`POSTGRES_URL`、`RESEND_API_KEY`、`REDIS_URL` 实际值、`WORKER_API_KEY`、`redis://`、`postgres://`/`postgresql://`、`WORKER_API_KEY`/`AUTH_SECRET`/`RESEND_API_KEY` 字面量、worker hostname。
- 既有页面回归：`/admin`、`/admin/reviews`、`/admin/plans` 管理员访问均 200，导航保留监控入口。
- 清理：删除脚本创建的全部作业/日志/Worker/心跳/临时用户/供应商；关闭生产服务且退出码非 TIMEOUT；验证端口 3000/3105/3106 无监听、Redis 仅 5 个基础队列键（0 个作业键）。

## 7. 未执行测试原因

- `lib/email/email.check.mjs`：会真实发送邮件，按前序阶段约定未执行。
- 浏览器端 E2E（Playwright/人工点击）：仓库检查脚本未使用浏览器自动化；UI 操作通过 SSR 渲染出的真实 server-action 表单（含 `$ACTION_REF/KEY` 隐藏字段）以 multipart POST 验证，覆盖了无 JS 渐进增强路径；客户端 `router.refresh()`/自动刷新定时器未在真实浏览器中观测。
- 触发采集表单提交：为避免在测试中发起外部网络采集或创建真实采集任务，未提交 trigger 表单；其业务逻辑（inline/queued）由既有 Phase 2/3/4 检查覆盖。
- 未手测真实 Worker 进程消费 retried 作业：Phase 6 检查只验证入队与 Redis 中存在对应作业；消费由 Worker 既有 Phase 1–4 流程负责。

## 8. 已知限制

- **PPR 流式响应状态码**：`experimental.ppr` 下管理页非管理员重定向与未知作业 `notFound()` 通过流式响应返回 HTTP 200 + RSC 标记（`NEXT_REDIRECT` / `NEXT_HTTP_ERROR_FALLBACK;404`），而非 HTTP 3xx/404；浏览器仍会跳转/显示 404，且响应不包含受保护数据（API 层严格返回 401/403）。测试按该行为断言。
- 作业操作仅覆盖既有服务允许的转换：Retry 仅 failed/dead_letter/cancelled，Cancel 仅 queued；不支持批量重试/取消、队列暂停/恢复、Worker 排空（draining）控制、日志实时流。
- 作业列表 UI 仅支持按状态筛选与分页；API 已有的 jobType/supplierSlug/sourceId 筛选未全部暴露为 UI 控件。
- 队列计数未展示 `paused`（BullMQ v6 `getJobCounts` 类型不支持 `paused`），新增展示 `prioritized`；`waiting` 在某些带 priority 的场景下可能为 0 而作业在 `prioritized` 中。
- 自动刷新为客户端 15 秒 `router.refresh()` 可选开关，页面初始不自动轮询；没有 SSE/WebSocket 推送。
- 作业详情日志最多展示 500 条（与既有 `getCollectionJobDetail` 上限一致）。
- 监控页单次请求并行聚合 workers/jobs/providers/failed jobs/runs/snapshots/schedule 多组查询，数据量极大时可能变慢。

## 9. 剩余风险

- Worker 注册的 `capabilities` 由 Worker 端上报；UI 仅渲染 `jobTypes` 字符串或顶层键名，不输出任意值，但若 Worker 将敏感信息写入 `jobTypes` 数组本身仍会显示（建议 Worker 侧保持 capabilities 仅含非敏感元数据）。
- 作业日志 `metadata` 以 JSON 展示，可能包含 `bullJobId`、`idempotencyKey` 等内部标识（非凭据/非网络地址）；如需更严格可后续改为白名单字段。
- Retry/Cancel 依赖 `revalidatePath` + 客户端 `router.refresh()`；若客户端刷新失败，用户可手动"立即刷新"。
- 监控聚合未做缓存；未来作业量很大时可考虑物化/缓存指标或降低默认列表上限。
- 既有运行环境风险未变：Redis 为 6.0.16（BullMQ 建议 ≥6.2）、本地 `OAUTH_PROXY` 会影响服务端 fetch（测试已显式禁用）。

## 10. 下一步

按 `API-Driver.md` §15 Phase 7 与 `docs/MIGRATION_PLAN.md` Phase 7 计划执行（**仅准备部署产物与文档，不实际部署**）：
- `Dockerfile`、`worker/Dockerfile`、`docker-compose.example.yml`
- 部署文档（环境变量清单、Web/Worker 分离部署、队列依赖、迁移与健康检查）
- 备份与恢复文档
- 上线就绪检查清单（readiness checklist）

**当前停止点：等待用户明确批准进入 Phase 7。**
