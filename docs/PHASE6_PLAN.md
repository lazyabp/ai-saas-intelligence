# Phase 6：套餐权益审计、修正与用户功能实现

本文档记录四种套餐（Free / Base / Plus / Pro）与项目实际实现、服务端约束的逐项对照，以及本轮修正与新增内容。

## 1. 套餐与权益模型

权益定义集中在 `lib/billing/entitlements.ts`（`PLAN_ENTITLEMENTS`），套餐归属由 `lib/billing/server.ts` 的 `getPlanContextForTeam` / `getCurrentPlanContext` 按 `teams.plan_id + subscription_status(active|trialing)` 计算，未订阅或匿名一律按 Free 处理。

| 权益键 | Free $0 | Base $9 | Plus $29 | Pro $79 |
| --- | --- | --- | --- | --- |
| `savedCalculations` 保存方案 | 2 | 20 | 无限 | 无限 |
| `compareModels` 同时对比模型数 | 2 | 5 | 10 | 10 |
| `historyDays` 价格历史窗口 | 30 | 90 | 无限 | 无限 |
| `priceMonitors` 价格监控 | 0 | 5 | 50 | 200 |
| `csvExportsPerMonth` CSV 导出/月 | 0 | 10 | 无限 | 无限 |
| `csvImport` 批量 CSV 导入 | false | false | true | true |
| `priceAlerts` 价格变化邮件提醒 | false | false | true | true |
| `budgets` 预算方案数 | 0 | 1 | 1 | 无限 |
| `multiScenario` 多场景模拟 | false | false | true | true |
| `forecast` 月度成本预测 | false | false | true | true |
| `teamMembers` 团队成员数 | 1 | 1 | 1 | 5 |
| `teamSharing` 团队共享 | false | false | false | true |
| `advancedAnalysis` 高级批量分析 | false | false | false | true |
| `historyExport` 历史数据批量导出 | false | false | false | true |
| `apiRequestsPerMonth` API 请求/月 | 0 | 0 | 0 | 10000 |
| `prioritySupport` 优先处理反馈 | false | false | true | true |

## 2. 逐项对照与实现位置

### Free $0

| 功能点 | 处理 | 实现/约束位置 |
| --- | --- | --- |
| 无需信用卡即可使用 | 已有/已修正 | `/pricing` Free 按钮直接进入 `/sign-up`，不创建 Stripe Checkout；`/api/plans` 无 Stripe Price |
| 浏览公开供应商与模型数据库 | 已有 | `/providers`、`/models` 及公开 API，`publicOnly` 过滤 |
| 查看当前已核实价格 | 已有 | 公开价格查询仅返回 published+verified 且有效版本 |
| 基础模型价格比较 | 已有/已约束 | `/compare` 抽屉式矩阵；`POST /api/intelligence/compare` 限制 Free 最多 2 个模型（超出 403 `PLAN_LIMIT_REACHED`） |
| 基础成本计算器 | 已有 | `/calculator`，公开可用 |
| 每月最多保存 2 个计算方案 | 新增/约束 | `saveCalculationAction` 校验 `savedCalculations` 上限；计算器结果区 `SaveScenarioForm` |
| 查看最近 30 天价格变化 | 已约束 | `getPublicHistorySince()` 注入 `/changes`、`/api/intelligence/changes`、`/api/intelligence/prices` 与公共页面；`/changes` 显示 `historyWindowNotice` |
| 显示官方价格来源和核实时间 | 已有 | 价格表展示 `sourceUrl`/`verifiedAt`，模型详情与对比矩阵均有 |

### Base $9/月

| 功能点 | 处理 | 实现/约束位置 |
| --- | --- | --- |
| 包含 Free 全部功能 | 已对齐 | 权益继承 + 价格页面功能列表 |
| 保存最多 20 个方案 | 新增/约束 | `saveCalculationAction` 上限 20 |
| 同时比较最多 5 个模型 | 新增/约束 | compare API 限制 5；`CompareProvider` 从 `/api/billing/entitlements` 拉取 `compareModels` |
| 完整 90 天价格历史 | 已约束 | `historyDays=90` 注入变更/价格查询与公共页面；`/changes` 提示 |
| 最多 5 个价格监控 | 新增/约束 | `/dashboard/monitors` + `createMonitorAction` 上限 5 |
| 每月 10 次 CSV 导出 | 新增/约束 | `/api/export/[kind]` 统计当月 `csv_export_logs`，达到 10 次返回 429 `EXPORT_LIMIT_REACHED` |
| 自定义 Token 用量和缓存命中率 | 已有 | 计算器工作量表单已支持 input/output/cached/cache-write tokens 与 cache hit ratio |
| 个人成本预算方案 | 新增/约束 | `/dashboard/budgets` + `createBudgetAction`，Base/Plus 限 1 个 |

### Plus $29/月（主推）

| 功能点 | 处理 | 实现/约束位置 |
| --- | --- | --- |
| 包含 Base 全部功能 | 已对齐 | 权益表 |
| 无限保存方案 | 新增/约束 | `savedCalculations=null` |
| 同时比较最多 10 个模型 | 已约束 | compare API / CompareProvider |
| 完整价格历史 | 已约束 | `historyDays=null` |
| 最多 50 个价格监控 | 新增/约束 | monitors 页与 action |
| 价格变化邮件提醒 | 新增 | `priceMonitors.emailEnabled` + `dispatchPriceAlerts`（发布/新增已核实价格时触发）+ `price_alert` 邮件模板（英/中） |
| 批量 CSV 导入和导出 | 新增 | `importScenariosAction` / `importMonitorsAction`（`csvImport`）+ `/api/export/[kind]` 无限导出（`csvExportsPerMonth=null`） |
| 多种业务用量场景模拟 | 新增 | `/dashboard/scenarios` 对每行已保存方案计算月度成本（`multiScenario`） |
| 月度成本预测 | 新增 | `POST /api/intelligence/forecast` 返回 12 个月月度/累计成本；计算器提交后展示预测表 |
| 优先处理数据问题反馈 | 新增 | `/dashboard/feedback` + `submitFeedbackAction`，`priority=high` 并标记 `prioritySupport` |

### Pro $79/月

| 功能点 | 处理 | 实现/约束位置 |
| --- | --- | --- |
| 包含 Plus 全部功能 | 已对齐 | 权益表 |
| 最多 5 个团队成员 | 已约束 | `signUp` 接受邀请与 `inviteTeamMember` 校验成员+待处理邀请 < `teamMembers` |
| 共享成本方案和监控列表 | 已增强 | 方案/监控/预算均按团队查询；活动日志与提醒收件人对 `teamSharing` 团队开放 |
| 最多 200 个价格监控 | 已约束 | monitors 页与 action |
| 高级批量分析 | 新增 | `/dashboard/scenarios` 对 `advancedAnalysis` 额外展示日均成本与每千次请求成本 |
| 多项目预算管理 | 新增/约束 | `budgets=null`（不限预算项目） |
| API 访问，每月 10,000 次请求 | 新增 | `/dashboard/api` 管理 Key（一次性明文显示、仅存 sha256）；`app/api/v1/[...path]` 提供 models/providers/prices/changes/calculate/compare；`lib/billing/api-auth.ts` 按月计数与配额（超限 429 `API_QUOTA_EXCEEDED`，响应带 `X-RateLimit-*`） |
| 历史数据批量导出 | 新增 | `GET /api/export/history`（仅 `historyExport`，最多 5000 行） |
| 团队活动记录 | 已增强 | `/dashboard/activity` 对 `teamSharing` 展示团队全部成员记录（新活动类型含图标与文案） |
| 优先邮件支持 | 新增 | 反馈标记 `priority=high` + 页面提示 `prioritySupportIncluded` |

## 3. 本轮修正的既有问题

1. **套餐数据与价格**：原库中 Plus $12、Pro $30 且缺 Free。新增 `lib/db/seed-plans.mjs` 幂等同步 DB（Free $0 / Base $9 / Plus $29 / Pro $79）并创建/更新 Stripe Product/Price（Plus `price_1UskHhDreubUOcI15p9BpVbH`、Pro `price_1UskHkDreubUOcI1Z8gTTQeQ`）；同步更新 `lib/db/seed.ts` 默认套餐与中文翻译（Free=免费版 / Base=基础版 / Plus=进阶版 / Pro=专业版）。
2. **主推标记**：`/pricing` 的 Popular 标记由“索引 === 1”改为按套餐名 `plus` 判断。
3. **Free 展示**：价格整数不显示 `.00`；`$0` 且无 Stripe Price 显示 `freeForever` 与 `Start free` 按钮。
4. **对比上限**：`CompareProvider` 读取套餐权益动态设置 `maxCompare`，超出上限时禁止勾选并裁剪已选项。
5. **历史窗口**：价格查询支持 `since`，公共页面、变更页与公开 API 均按套餐窗口过滤；`/changes` 显示窗口说明。
6. **中文文案**：补全 `lib/locales/en.json` / `zh.json` 的 `features` 分组、导航与套餐相关键；`features.invalidAmount` / `features.invalidCurrency` 已补齐。

## 4. 新增数据库表（迁移 `lib/db/migrations/0012_user_features.sql`）

- `saved_calculations`（团队保存的计算方案）
- `price_monitors` / `price_alert_events`（价格监控与提醒记录）
- `cost_budgets`（成本预算方案）
- `api_keys`（API Key，仅存哈希与前缀）/ `api_usage`（按团队+月份计数）
- `csv_export_logs`（月度导出计数）
- `data_feedback`（数据问题反馈与优先级）
- `activity_logs` 新增动作：`SAVE_CALCULATION`、`CREATE_MONITOR`、`CREATE_BUDGET`、`EXPORT_CSV`、`CREATE_API_KEY`、`REVOKE_API_KEY`、`SUBMIT_FEEDBACK`

## 5. 验证结果

- `tsc --noEmit`：通过
- `next build`：通过（新增路由与页面均编译成功）
- 新增 `lib/billing/phase6-entitlements.check.mjs`：**36 passed, 0 failed**，覆盖匿名/Free/Base/trialing/Plus/Pro 权益、compare 上限、history 窗口提示、导出 401/403/200/429、预测 403/200、API Key 认证/配额/吊销、六个新页面渲染与清理恢复
- `lib/intelligence/ui-workbench.check.mjs`：43 passed
- `lib/intelligence/i18n.check.mjs`：28 passed
- `lib/email/email.check.mjs`：26 passed（10 个默认模板，含 `price_alert`）
- `lib/db/phase1-schema.check.mjs`：22 passed
- `lib/pricing/phase3-calculator.check.mjs`：31 passed
- `lib/intelligence/translation.check.mjs`：30 passed
- `lib/intelligence/i18n-drill.check.mjs`：10 passed（单独运行；ja 缓存时序敏感）
- `lib/auth/s1-public-user.check.mjs`：9 passed
- `lib/collection/phase5-parsers.check.mjs`：73 passed

已知历史遗留（与本轮改动无关）：

- `lib/pricing/phase3-db-api.check.mjs`：P5b/P10 因库中残留 `[SEED TEST]` 数据（50 个供应商、1 条已验证公开 `gpu_second` 价格）
- `lib/intelligence/phase2-api.check.mjs`：P12 同样因 `[SEED TEST]` 供应商数据
- `lib/intelligence/phase4-pages.check.mjs`：5 项历史失败（响应式检查与清理计数）
- `lib/collection/phase5-integration.check.mjs`：需要服务端配置 `COLLECTION_FIXTURE_DIR`

## 6. 说明与待确认

- **价格提醒触发时机**：当前在价格版本“新增且已发布已核实”或“发布变更”时触发；同一版本不会重复触发未见去重键（监控按模型+费率类型+用户匹配）。
- **“优先邮件支持”**：实现为反馈优先级标记（`priority=high`）与页面提示；实际人工/邮件 SLA 需运营侧配合，系统未发送“收到高优先级反馈”的邮件通知。
- **“自定义 Token 用量和缓存命中率”**：计算器工作量表单已有完整字段，Free 也可使用基础字段，未对 Base 做额外字段级锁定。
- **价格历史窗口**：`/changes` 按 `effective_from >= cutoff` 过滤，当前有效版本始终展示；Free 30 天窗口下只看到 30 天内的变更。
- **上线前**：如不需要演示数据，执行 `node lib/db/seed-intelligence-test-data.mjs --clean` 清理 `[SEED TEST]` 数据；并按既有清单轮换 UploadThing/Resend 密钥、校验 Stripe priceId。
