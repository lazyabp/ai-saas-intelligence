# Phase 5 报告：Watchlists and Notifications

日期：2026-01-01（环境时间）  
范围：`API-Driver.md` §15 Phase 5、`docs/MIGRATION_PLAN.md` Phase 5、任务 #62–#66  
状态：**已完成实现与验证，等待用户批准进入 Phase 6**

---

## 1. 文件创建

- `lib/db/migrations/0014_notifications.sql`（drizzle-kit 生成 + 手工补充重复数据防护 DO 块）
- `lib/db/migrations/meta/0014_snapshot.json`（drizzle-kit 生成）
- `lib/billing/watchlists.ts` — Watchlists / 监控项服务：认证与团队隔离、配额校验、创建/偏好更新/删除、删除时取消待发投递并把历史 `price_alert_events.monitor_id` 置空
- `app/api/v1/watchlists/route.ts` — `POST /api/v1/watchlists`
- `app/api/v1/watchlists/[id]/route.ts` — `GET /api/v1/watchlists/:id`
- `app/api/v1/watchlists/[id]/items/route.ts` — `POST /api/v1/watchlists/:id/items`
- `app/api/v1/watchlists/[id]/items/[itemId]/route.ts` — `PATCH`（偏好：`active`/`emailEnabled`）与 `DELETE /api/v1/watchlists/:id/items/:itemId`
- `app/api/v1/admin/notifications/dispatch/route.ts` — 管理员手动重建/重放某价格版本的告警（运维恢复与去重验证）
- `app/api/v1/admin/notifications/process/route.ts` — 管理员处理/重试 queued/failed 邮件投递
- `app/api/v1/admin/notifications/deliveries/route.ts` — 管理员查询投递明细与统计
- `worker/phase5-notifications.check.mjs` — Phase 5 集成检查脚本（61 checks）
- `docs/PHASE5_NOTIFICATIONS_REPORT.md` — 本报告

## 2. 文件修改

- `lib/db/schema.ts` — 新增 `notification_deliveries` 表定义与检查约束；`price_alert_events` 增加部分唯一索引 `price_alert_events_version_monitor_unique`（`price_version_id` + `monitor_id`，两者非空）
- `lib/db/migrations/meta/_journal.json` — 记录 0014 迁移（drizzle-kit 自动）
- `lib/billing/alerts.ts` — 重写为持久化通知服务：
  - 权益检查（`priceAlerts`）、按 monitor 幂等插入 `price_alert_events`（`ON CONFLICT DO NOTHING`）、更新 `last_alerted_at`
  - 每个事件写 `in_app` 投递行（立即 `sent`）；`emailEnabled` 时按收件人写入 `email` 投递行（`queued`）
  - 收件人：monitor owner；当团队权益 `teamSharing=true` 时追加未删除的 team owners（owner 角色）
  - 支持 `NOTIFICATION_DELIVERY_MODE=inline`（默认，dispatch 后立即处理）与 `queued`（仅落库，由处理端点投递）
  - `processNotificationDeliveries`：仅通过现有邮件服务 primitives 发送，记录 `status`/`attempts`/`provider_id`/`last_error`/`sent_at`；补发前再次校验 monitor 活跃、`emailEnabled` 与团队 `priceAlerts` 权益；最大尝试次数 3
  - `cancelPendingDeliveriesForMonitor`：停用/删除/关闭邮件偏好时把待发或失败的邮件投递标记 `skipped` 并写明原因
  - `getNotificationDeliveryStats` / `listNotificationDeliveries`：投递统计（成功率按 email 通道 `sent/(sent+failed)` 计算）与明细
- `lib/collection/review-state.ts` — 修复 P8：候选批准并真正发布新价格版本（非 `isSamePrice`）后调用 `dispatchPriceAlerts`（带 previousAmount）；页面 hash 变化批准、拒绝不触发通知；API 响应字段保持兼容
- `lib/email/service.ts` — `notifyUser` 增加可选 `options.allowDuplicate`，仅通知服务传入 `true`（按投递行去重，避免 60s 内容去重误抑制同一模型的不同价格变动）；通用认证/账单邮件行为不变
- `lib/email/resend.ts` — 支持可选 `RESEND_API_BASE_URL`（默认仍为 `https://api.resend.com`，便于测试/预发 mock）；网络异常信息包含请求地址与底层 cause 便于排查
- `lib/jobs/queries.ts` — `getMonitoringOverview()` 增加 `notifications` 统计，并填充 `rates.notificationDeliveryRate`（原为 `null`）
- `app/(dashboard)/dashboard/features-actions.ts` — `toggleMonitorEmailAction` 服务端检查 `priceAlerts` 权益；启停/邮件偏好变更改用共享服务（取消待发投递）；`deleteMonitorAction` 使用 FK 安全的删除逻辑
- `.env.example` — 增加 `NOTIFICATION_DELIVERY_MODE` 与 `RESEND_API_BASE_URL` 占位说明

## 3. 架构决策

1. **通知投递采用 DB Outbox（`notification_deliveries`）而非 BullMQ 电子邮件作业**
   - Worker 不持有 Resend 密钥；控制面负责组装/发送。
   - 即使队列/Redis 不可用，事件与投递行仍会持久化，不会静默丢失通知；邮件失败记录为 `failed` 并可通过管理员 `POST /api/v1/admin/notifications/process` 重试（`includeFailed: true`，最多 3 次）。
   - 默认 `inline` 模式在发布路径尝试即时发送并记录结果；`queued` 模式用于确定性投递与运维重试。
2. **去重**
   - 事件级：`price_alert_events` 部分唯一索引 + `ON CONFLICT DO NOTHING`，保证同价格版本 + 同 monitor 只有一条事件（重复 dispatch/重试幂等）。
   - 投递级：`notification_deliveries` 唯一索引 `(event_id, channel, user_id)`，保证每个收件人每通道仅一条投递；已 `sent` 的投递不会重复发送。
3. **权益集成**
   - 仅 `publicationStatus='published'` 且 `verificationStatus='verified'` 的价格版本触发通知；草稿、未验证、pending/拒绝候选、页面 hash 变化均不触发。
   - Free 权益 `priceAlerts=false`：dispatch 阶段跳过且不创建事件/投递；投递阶段再次校验（防止排队后降级）。
   - Plus/Pro 拥有 `priceAlerts`；团队共享（`teamSharing`）仅 Pro 生效。
4. **Watchlists API 复用现有 `price_monitors`**
   - 不新增 watchlist 表：团队隐式 watchlist 资源 id = 团队 id，items 即 `price_monitors` 记录；符合“现有 UI actions + 配额已存在，可选实现 API”的计划约束。
   - 使用会话认证（`getUser` + `getUserWithTeam`），跨团队访问返回 404 防止越权探测；创建受 `priceMonitors` 配额限制，超出返回 403 `PLAN_LIMIT_REACHED`。
   - 订阅仅决定通知，不创建任何采集任务/调度作业（测试断言 `collection_jobs` 无新增）。
   - 额外提供 `PATCH .../items/:itemId` 管理通知偏好（`active`/`emailEnabled`），并服务端强制邮件偏好需 `priceAlerts`。
5. **监控项删除的 FK 安全策略**
   - `price_alert_events.monitor_id` 外键未级联：删除事务内先取消该 monitor 的待发/失败邮件投递（`skipped`，原因 `MONITOR_DELETED`），再把历史事件的 `monitor_id` 置空（保留审计与 in-app 历史），最后删除 monitor。
   - 停用或关闭邮件偏好同样会即时取消对应待发投递（`MONITOR_INACTIVE` / `EMAIL_DISABLED`），发送前也会再次校验实时状态。

## 4. DB 变更

- 迁移 `0014_notifications.sql`（已应用，`drizzle.__drizzle_migrations` 共 17 行）：
  - 新建 `notification_deliveries`：`id bigserial PK`、`event_id integer NOT NULL FK price_alert_events ON DELETE CASCADE`、`channel varchar(24) default 'email'`、`user_id integer FK users ON DELETE SET NULL`、`status varchar(24) default 'queued'`、`attempts integer default 0`、`provider_id varchar(128)`、`last_error text`、`sent_at timestamp`、`created_at`/`updated_at`；CHECK `channel IN ('email','in_app')`、`status IN ('queued','sent','failed','skipped')`；唯一索引 `notification_deliveries_event_channel_user_unique (event_id, channel, user_id)`；索引 `notification_deliveries_status_created_idx (status, created_at)`。
  - `price_alert_events` 增加部分唯一索引 `price_alert_events_version_monitor_unique (price_version_id, monitor_id) WHERE price_version_id IS NOT NULL AND monitor_id IS NOT NULL`。
  - 迁移内增加重复数据防护：当历史表存在 `(price_version_id, monitor_id)` 重复非空行时 `RAISE EXCEPTION` 阻止带病迁移。
- Drizzle schema 与 `meta/0014_snapshot.json` 同步更新。

## 5. 依赖变化

- 无新增/升级任何 npm 依赖；未执行任何安装命令。沿用既有 `drizzle-orm`、`postgres`、`ioredis`、`zod` 与现有邮件服务。

## 6. 测试执行与结果

| 检查 | 结果 |
| --- | --- |
| `node worker/phase5-notifications.check.mjs` | **61 passed, 0 failed**（EXIT=0） |
| 根 `tsc --noEmit` | 0 errors |
| `worker/tsconfig.json` tsc | 0 errors |
| `next build`（production） | 成功 |
| `node worker/phase4-monitoring.check.mjs` | 48 passed, 0 failed |
| `node worker/phase1-worker-infra.check.mjs` | 25 passed, 0 failed（需 3000 server） |
| `node worker/phase2-control-plane.check.mjs` | 83 passed, 0 failed, 0 skipped |
| `node lib/collection/phase3-adapters.check.mjs` | 82 passed, 0 failed |
| `node worker/phase3-collection.check.mjs` | 50 passed, 0 failed |
| `node lib/collection/phase5-parsers.check.mjs` | 73 passed, 0 failed |
| `node lib/collection/phase5-integration.check.mjs` | 54 passed, 0 failed（需 3000 server + fixture dir） |
| `node lib/db/phase1-schema.check.mjs` | 22 passed, 0 failed |
| `node lib/intelligence/i18n.check.mjs` | 28 passed, 0 failed（需 3000 server） |
| `node lib/billing/phase6-entitlements.check.mjs` | 38 passed, 0 failed（需 3000 server） |

`phase5-notifications.check.mjs` 覆盖的证据项：

- Watchlists API：未认证 401、跨团队 404、Free 403、非法 body 400、未知模型 404、重复项 409、创建项 201、空 PATCH 400、缺失 item 404、Free 开启邮件偏好 403、Plus 配额上限 10 生效；订阅操作不产生 `collection_jobs` / `scheduled_collection`。
- 初始发布已发布+已验证价格：每个符合条件 monitor 恰 1 条事件（Free 团队排除）；每 recipient/channel 恰 1 条投递；`emailEnabled=false` 仅 in-app；Plus（teamSharing=false）仅 monitor owner 收邮件，Pro（teamSharing=true）两位存活 owner 均收邮件，已删除 owner 不收；in_app 立即 `sent`，email 初始 `queued`。
- 重复 dispatch（手动 API 重放）：`eventsCreated=0/eventsExisting=3/deliveriesCreated=0/deliveriesExisting=6`，DB 行数不变。
- Mock Resend 投递：每次恰好 3 封且收件人正确；投递记录 `sent`、`attempts=1`、`provider_id=mock_email_*`、`sent_at`；`email_logs` 写入 `sent`；重复 process 不再发送。
- 草稿/未验证价格：dispatch 明确 `skipped: NOT_PUBLISHED_OR_UNVERIFIED`，0 事件；published+unverified 被校验拒绝。
- pending 候选不触发；批准产生新发布版本后触发 alerts（P8），summary 带 `1 → 2.5 USD` 且事件/投递符合人数；页面 hash 相同批准不生成新版本且不通知；拒绝不通知。
- 发布价格变更（publish change）触发 alerts（`2.5 → 3 USD`）；Mock Resend 失败时投递记录 `failed`、`attempts` 递增、`last_error` 含 `Resend API 500`、`email_logs` 记录失败；故障恢复后重试成功写入 `provider_id`/`sent_at`，第 3 次达到上限后不再重试。
- monitor 停用：待发邮件变 `skipped`（`MONITOR_INACTIVE`），后续版本不再产生事件/投递，in-app 历史保留；重新启用后恢复；邮件偏好关闭取消待发（`EMAIL_DISABLED`）并阻止后续邮件；删除 monitor：事件 `monitor_id` 清空、历史行保留、待发邮件 `skipped`（`MONITOR_DELETED`）、后续版本不再产生事件。
- `/dashboard/alerts` 正常渲染最新 in-app 事件；管理员 deliveries API 统计与 DB 一致且未认证 401；monitoring overview `rates.notificationDeliveryRate` 与统计一致（email 通道成功率）且非空。
- 清理：恢复基线（`price_monitors=0`、`price_alert_events=0`、`notification_deliveries=0`、`email_logs=28`、`collection_jobs=0`、`worker_instances=0`，临时供应商/团队/用户全部删除）；未残留 3000/3101/3102/3104/3105 监听进程；Redis 仅保留 3 个队列元数据 key；fixtures 8 个文件保持原样。

## 7. 未执行测试及原因

- `lib/email/email.check.mjs`：会通过真实 Resend 向 `test@test.com` 实际发送邮件，本阶段未纳入回归以避免真实外发；本阶段通过 build/tsc、Phase 5 mock Resend 集成测试与 `notifyUser` 参数兼容性保证通用邮件行为未变。
- 未单独启动第二个 HTTP 服务测试默认 `inline` 模式：Phase 5 集成测试使用 `queued` 模式以确定性验证待发取消/失败重试；`inline` 仅是在 dispatch 后调用同一 `processNotificationDeliveries` 函数，该函数已通过管理员处理端点完整验证。

## 8. 已知限制

- Watchlist 资源为团队级隐式单列表（`id = teamId`，名称固定 `Default watchlist`），不支持自定义列表名或每用户多列表；`POST /api/v1/watchlists` 请求体必须为空对象。
- 邮件模板中的 `oldAmount` 在投递时由价格版本的 `parentVersionId` 推导；若某版本无父版本且调用方未传 previousAmount，则显示 `—`（摘要中可显示调用方传入值）。
- 失败投递不会自动定时重试，需管理员调用 `POST /api/v1/admin/notifications/process`（`includeFailed: true`）或后续 Phase 6 定时任务触发；最大 3 次尝试。
- 发送成功但进程在更新投递行前崩溃时，重试可能产生同一投递的重复邮件（at-least-once）；价格告警刻意绕过 60 秒内容去重以避免不同价格变动被误抑制。
- 投递状态主要在管理员 deliveries API 与 monitoring overview 暴露；用户端 `/dashboard/alerts` 仍展示事件历史，未新增投递状态 UI。
- 未新增通知相关定时任务/队列消费者；Redis/BullMQ 不可用不影响通知落库与后续处理。

## 9. 剩余风险

- `inline` 模式在审核批准/发布路径同步调用邮件发送，Resend 慢响应会拉长该请求耗时；当前 `sendResendEmail` 的 fetch 未设置显式超时（沿用既有行为），建议后续统一加超时与熔断。
- 并发重复 dispatch（例如管理员重放与正常发布同时发生）在极端窗口下仍可能重复发送同一投递（依赖唯一行 + 状态更新，无分布式锁）；生产可通过 `queued` 模式 + 单处理任务降低风险。
- `phase6-entitlements.check.mjs` 清理未显式列出 `notification_deliveries`，目前依赖 `price_alert_events` 的 FK 级联删除且本阶段基线为空；若未来测试在其期间创建告警事件需同步清理该表。
- 生产迁移 0014 前需确认 `price_alert_events` 无历史 `(price_version_id, monitor_id)` 重复非空行，否则迁移会主动报错阻止（这是预期保护）。
- Watchlists API 的团队权限沿用现有 dashboard actions（任何团队成员可管理团队订阅），未引入更细粒度角色限制。

## 10. 下一步

进入 **Phase 6：Admin Dashboard**（`API-Driver.md` §15 / `docs/MIGRATION_PLAN.md` Phase 6）：

- Worker 管理、队列管理、Job 管理、采集日志、失败管理与重试操作、监控指标（含 Phase 5 已就绪的通知投递指标展示）。
- 等待用户明确批准后开始。
