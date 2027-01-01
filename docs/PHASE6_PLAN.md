# Phase 6：套餐权益审计、修正与用户功能实现

本文档记录当前三套餐（Free / Plus / Pro）与项目实际实现、服务端约束的逐项对照，以及本轮修正与新增内容。

## 1. 套餐与权益模型

权益定义集中在 `lib/billing/entitlements.ts`（`PLAN_ENTITLEMENTS`），套餐归属由 `lib/billing/server.ts` 的 `getPlanContextForTeam` / `getCurrentPlanContext` 按 `teams.plan_id + subscription_status(active|trialing)` 计算，未订阅或匿名一律按 Free 处理。

| 权益键 | Free $0 | Plus $19 | Pro $59 |
| --- | --- | --- | --- |
| `savedCalculations` 保存方案 | 2 | 50 | 无限 |
| `compareModels` 同时对比模型数 | 3 | 10 | 20 |
| `historyDays` 价格历史窗口 | 30 | 无限 | 无限 |
| `priceMonitors` 价格监控 | 0 | 10 | 100 |
| `csvExportsPerMonth` CSV 导出/月 | 0 | 10 | 100 |
| `csvImport` 批量 CSV 导入 | false | false | true |
| `priceAlerts` 价格变化邮件提醒 | false | true | true |
| `budgets` 预算方案数 | 0 | 0 | 无限（多项目） |
| `multiScenario` 多场景模拟 | false | true | true |
| `forecast` 月度成本预测 | false | true | true |
| `teamMembers` 团队成员数 | 1 | 1 | 5 |
| `teamSharing` 团队共享 | false | false | true |
| `advancedAnalysis` 高级成本分析 | false | false | true |
| `historyExport` 历史数据批量导出 | false | false | true |
| `apiRequestsPerMonth` API 请求/月 | 0 | 0 | 10000 |
| `prioritySupport` 优先邮件支持 | false | false | true |

旧 Base 套餐已下线：`lib/db/seed-plans.mjs` 幂等同步三套餐（Free $0 / Plus $19 / Pro $59），创建新的 Stripe Price 并停用旧价格，将原 Base 订阅团队迁移到 Plus，删除 Base 套餐及其翻译并归档其 Stripe 对象。

## 2. 逐项对照与实现位置

### Free $0（免费体验 · 永久免费）

| 功能点 | 处理 | 实现/约束位置 |
| --- | --- | --- |
| 浏览全部公开供应商和模型目录 | 已有 | `/providers`、`/models` 及公开 API，`publicOnly` 过滤 |
| 查看已核实的当前价格 | 已有 | 公开价格查询仅返回 published+verified 且有效版本 |
| 基础模型价格比较（最多 3 个） | 已约束 | `/compare` 抽屉式矩阵；`POST /api/intelligence/compare` 与 `CompareProvider` 限制 Free 最多 3 个模型（超出 403 `PLAN_LIMIT_REACHED`） |
| 基础成本计算器 | 已有 | `/calculator`，公开可用 |
| 保存 2 个成本计算方案 | 已约束 | `saveCalculationAction` 校验 `savedCalculations` 上限；计算器 `SaveScenarioForm` |
| 查看最近 30 天价格变化 | 已约束 | `getPublicHistorySince()` 注入 `/changes`、`/api/intelligence/changes`、`/api/intelligence/prices` 与公共页面；`/changes` 显示 30 天窗口说明 |
| 查看官方价格来源 | 已有 | 价格表展示 `sourceUrl`，模型详情与对比矩阵均有 |
| 查看公开价格变化记录 | 已有 | `/changes` 公开可访问（30 天窗口） |

### Plus $19/月（推荐套餐）

| 功能点 | 处理 | 实现/约束位置 |
| --- | --- | --- |
| 包含 Free 全部功能 | 已对齐 | 权益表 + 价格页面功能列表 |
| 保存最多 50 个成本计算方案 | 已约束 | `saveCalculationAction` 上限 50 |
| 同时比较最多 10 个模型 | 已约束 | compare API 与 `CompareProvider` 限制 10 |
| 查看完整价格历史 | 已约束 | `historyDays=null`，无窗口过滤与提示 |
| 最多 10 个模型价格监控 | 已约束 | `/dashboard/monitors` + `createMonitorAction` 上限 10 |
| 已核实价格变化的邮件提醒 | 已实现 | 仅 published+verified 价格发布/新增时 `dispatchPriceAlerts` 触发；`price_alert` 双语模板 |
| 每月 10 次 CSV 导出 | 已约束 | `/api/export/[kind]` 统计当月 `csv_export_logs`，达到 10 次返回 429 `EXPORT_LIMIT_REACHED` |
| 自定义 Token 用量和缓存命中率 | 已有 | 计算器支持 input/output/cached/cache-write tokens 与 cache hit ratio |
| 多场景成本模拟 | 已实现 | `/dashboard/scenarios` 对已保存方案逐行计算月度成本 |
| 月度成本预测 | 已实现 | `POST /api/intelligence/forecast` 返回 12 个月预测；计算器结果区展示 |
| 监控列表管理 | 已实现 | 监控列表支持启停、邮件开关（Plus+ 启用）、删除 |

### Pro $59/月（团队版）

| 功能点 | 处理 | 实现/约束位置 |
| --- | --- | --- |
| 包含 Plus 全部功能 | 已对齐 | 权益表 |
| 保存无限成本计算方案 | 已约束 | `savedCalculations=null` |
| 同时比较最多 20 个模型 | 已约束 | `compareRequestSchema` 上限提升到 20，API 与 UI 限制 20 |
| 最多 100 个模型价格监控 | 已约束 | monitors 页与 action |
| 及时邮件提醒（以核实完成为准） | 已实现 | 仅已发布且已核实的价格触发提醒 |
| 每月 100 次 CSV 导出 | 已约束 | 导出额度 100/月（超限 429） |
| 批量 CSV 导入和导出 | 已实现 | `csvImport=true` 仅 Pro：方案/监控页显示导入表单；`importScenariosAction` / `importMonitorsAction` |
| 多项目成本预算管理 | 已实现 | `budgets=null`，`/dashboard/budgets` + `createBudgetAction` |
| 高级成本预测和分析 | 已实现 | 预测接口 + 场景页对 `advancedAnalysis` 展示日均成本与每千次请求成本 |
| 最多 5 个团队成员 | 已约束 | `signUp` 接受邀请与 `inviteTeamMember` 校验成员+待处理邀请 < 5 |
| 团队共享监控列表 | 已实现 | 监控/方案/预算按团队共享；提醒邮件抄送团队 owner（`teamSharing`） |
| 数据 API，每月 10,000 次请求 | 已实现 | `/dashboard/api` 管理 Key（仅存 sha256）；`app/api/v1/[...path]` 提供 models/providers/prices/changes/calculate/compare；`lib/billing/api-auth.ts` 配额计数与 429 `API_QUOTA_EXCEEDED`、`X-RateLimit-*` |
| 团队活动记录 | 已实现 | `/dashboard/activity` 对 `teamSharing` 展示团队全部成员记录 |
| 优先邮件支持 | 已实现 | 反馈 `priority=high` 并标记 `prioritySupport`；页面提示优先支持 |

## 3. 本轮修正的既有问题

1. **套餐数据与价格**：`lib/db/seed-plans.mjs` 同步 Free $0 / Plus $19 / Pro $59，创建新 Stripe Price（Plus `price_1UsuhfDreubUOcI18kdP49PC`、Pro `price_1UsuhhDreubUOcI1HQa481ER`）并停用旧价格；迁移 Base 团队到 Plus 并移除 Base 套餐与翻译；`lib/db/seed.ts` 默认套餐与中文翻译同步为三套餐，Free 不再创建 Stripe 价格与试用。
2. **主推标记**：`/pricing` 的 Popular 标记按套餐名 `plus` 判断。
3. **Free 展示**：价格整数不显示小数；`$0` 且无 Stripe Price 显示 `freeForever` 与 `Start free` 按钮。
4. **对比上限**：`CompareProvider` 读取套餐权益动态设置 `maxCompare`（默认 3），`compareRequestSchema` 上限提升至 20。
5. **历史窗口**：价格查询支持 `since`，公共页面、变更页与公开 API 均按套餐窗口过滤；仅 Free 显示 30 天窗口说明。
6. **中文文案**：补全 `features` 分组、导航与套餐相关键；CSV 导入/优先支持等文案更新为 Pro 套餐说明。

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
- `next build`：通过
- `lib/billing/phase6-entitlements.check.mjs`：**38 passed, 0 failed**，覆盖匿名/Free/Plus（active + trialing）/Pro 权益与限制、compare 3/10/20 上限、history 窗口、CSV 导出 401/403/200/429（10 与 100 额度）、预测 403/200、批量导入表单仅 Pro、Pro API Key 认证/配额/吊销、页面渲染与清理恢复，并断言仅剩 3 个套餐
- `lib/intelligence/i18n.check.mjs`：28 passed
- `lib/intelligence/ui-workbench.check.mjs`：43 passed
- `lib/intelligence/translation.check.mjs`：30 passed
- `lib/email/email.check.mjs`：26 passed（10 个默认模板，含 `price_alert`）
- `lib/pricing/phase3-calculator.check.mjs`：31 passed
- `lib/db/phase1-schema.check.mjs`：22 passed
- `/api/plans?locale=en|zh` 返回 3 个套餐且中英文名称、描述、功能列表正确；`/pricing`、`/zh/pricing` 渲染 3 张套餐卡片（$19 / $59），无 Base。

已知历史遗留（与本轮改动无关）：

- `lib/pricing/phase3-db-api.check.mjs`：P5b/P10 与 `lib/intelligence/phase2-api.check.mjs` 的 P12 因库中残留 `[SEED TEST]` 供应商/价格数据
- `lib/intelligence/phase4-pages.check.mjs`：5 项历史失败（响应式检查与清理计数）
- `lib/collection/phase5-integration.check.mjs`：需要服务端配置 `COLLECTION_FIXTURE_DIR`

## 6. 说明与待确认

- **价格提醒触发时机**：在价格版本“新增且已发布已核实”或“发布变更”时触发；未做跨版本重复提醒去重。
- **“优先邮件支持”**：实现为反馈优先级标记（`priority=high`）与页面提示；实际人工/邮件 SLA 需运营侧配合，系统未发送“收到高优先级反馈”的邮件通知。
- **“自定义 Token 用量和缓存命中率”**：计算器工作量表单已有完整字段，Free 也可使用基础字段，未对 Plus 做额外字段级锁定。
- **价格历史窗口**：`/changes` 按 `effective_from >= cutoff` 过滤，当前有效版本始终展示；Free 30 天窗口下只看到 30 天内的变更。
- **Pro 的“高级成本预测和分析”**：复用 12 个月预测接口与场景页高级列（日均成本、每千次请求成本）。
- **上线前**：如不需要演示数据，执行 `node lib/db/seed-intelligence-test-data.mjs --clean` 清理 `[SEED TEST]` 数据；并按既有清单轮换 UploadThing/Resend 密钥、校验 Stripe priceId。
