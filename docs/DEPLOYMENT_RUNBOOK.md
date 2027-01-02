# Production Deployment Runbook

适用版本：Phase 7 交付物（Web + 独立 Worker + Redis + PostgreSQL 架构）  
配套文档：[`BACKUP_RECOVERY.md`](./BACKUP_RECOVERY.md)、[`PRODUCTION_READINESS_CHECKLIST.md`](./PRODUCTION_READINESS_CHECKLIST.md)、[`MIGRATION_PLAN.md`](./MIGRATION_PLAN.md)  
相关文件：`Dockerfile`、`worker/Dockerfile`、`docker-compose.example.yml`、`.dockerignore`、`.env.example`、`worker/.env.example`

> 本文档是部署操作手册与配置参考。**不要在未获批准的情况下修改生产基础设施**；按阶段审批后执行。
> 所有密钥均为占位符，请通过 Secret Manager / 运行时环境变量注入，禁止写入镜像或提交到仓库。

---

## 1. 拓扑与进程职责

```
Browser / Admin / API clients
              │ HTTPS (reverse proxy)
              ▼
┌───────────────────────────────────────────────┐
│ web (Next.js + control plane)                 │
│  - UI / auth / Stripe / dashboards / review   │
│  - /api/v1/*      (user/admin session auth)   │
│  - /api/internal/workers/* (worker bearer)    │
│  - /api/stripe/webhook, /api/oauth/*          │
│  - job create/status/retry/cancel, alerts     │
│  - migrations + credential tooling (one-off)  │
└──────────┬───────────────────────┬────────────┘
           │ enqueue/consume       │ read/write
           ▼                       ▼
     ┌───────────┐          ┌────────────┐
     │ Redis 7   │          │ PostgreSQL │
     │ BullMQ    │          │            │
     └─────┬─────┘          └─────▲──────┘
           │ jobs                 │ results (HTTP API)
     ┌─────┴──────────────┐       │
     │ worker-1 .. worker-N│──────┘
     │ (no public ports)   │
     └─────┬──────────────┘
           ▼
   Provider official pricing pages (allowlisted fetcher)
```

- **Web** 不执行长耗时采集或解析；只做控制面与 UI。公开页面与 dashboard 只依赖 PostgreSQL，不依赖 Redis/Worker 可用性。
- **Worker** 是独立 Node.js 进程（无 HTTP 端口），通过 `WORKER_API_KEY` 访问 web 的 `/api/internal/workers/*` 领取任务/上报结果；只拿到 worker 作用域环境变量，不接收 Stripe/Resend/OAuth/数据库等 web 密钥。
- **Redis** 提供 BullMQ 队列与 provider 全局限流；**PostgreSQL** 是业务与作业审计数据（`collection_jobs` / `collection_job_logs`）的唯一真相源。

---

## 2. 镜像构建

本地环境若未安装 Docker，可在 CI 或部署机上执行以下命令构建；当前开发机验证情况见 `docs/PHASE7_DEPLOYMENT_REPORT.md`。

```bash
# 仓库根目录执行
docker build -f Dockerfile -t ai-pricing-web:latest .
docker build -f worker/Dockerfile -t ai-pricing-worker:latest .
```

约定：
- 基础镜像 `node:22-bookworm-slim`，使用 Corepack 激活 `pnpm@12.29.0`（与 `pnpm-lock.yaml` lockfileVersion 9.0 一致），`pnpm install --frozen-lockfile`。
- 构建上下文由 `.dockerignore` 裁剪：不包含根 `.env`、`worker/.env`（保留 `.env.example` 与 `worker/.env.example`）、`.git`、`node_modules`、`.next`、`worker/dist`、`fixtures`、`docs`、`*.check.mjs` 与日志。
- **Web 镜像**：多阶段构建（deps → builder → runtime）；runtime 以非 root 用户 `node` 运行 `next start -p 3000`；包含 `drizzle.config.ts`、`lib/db`（含 `migrations/`）与 `worker/scripts/issue-credential.mjs`，便于在容器内执行迁移与 Worker 凭据签发。
  - builder 阶段使用占位 `POSTGRES_URL` 仅用于满足 `lib/db/drizzle.ts` 的模块加载校验；`next build` 不连接数据库，runtime 阶段必须注入真实 `POSTGRES_URL`。
  - runtime 将 `/app/.next/cache` 归属 `node`，避免 `revalidatePath` / 缓存写入权限错误。
  - 内置 `HEALTHCHECK`：每 30s 请求 `http://127.0.0.1:3000/`，状态码 < 500 视为健康。
- **Worker 镜像**：多阶段构建，builder 执行 `tsc -p worker/tsconfig.json`，runtime 仅保留 `node_modules`、`worker/dist`、`package.json`，入口 `node worker/dist/worker/src/index.js`，非 root 用户 `node`，`STOPSIGNAL SIGTERM` 触发现有优雅停机（排空最多 `WORKER_SHUTDOWN_TIMEOUT`）。
- 镜像中不含任何密钥；`.env` 不进入构建上下文。

---

## 3. 环境配置参考

### 3.0 两份独立配置文件（不要混用）

Web 与 Worker **各自使用独立的配置文件**，避免主站密钥与 Worker 配置混淆：

| 进程 | 本地配置文件 | 示例模板 | 内容范围 |
|---|---|---|---|
| Web / 控制面（Next.js） | 仓库根 `.env` | `.env.example` | 数据库、AUTH_SECRET、Stripe、Resend、OAuth、UploadThing、`REDIS_URL`、采集/通知开关、web 侧监控阈值等 |
| Worker（BullMQ 消费进程） | `worker/.env` | `worker/.env.example` | 仅 `REDIS_URL`、`INTERNAL_API_URL`、`WORKER_API_KEY` 与 `WORKER_*` 调优 |

- Worker 代码（`worker/src/config.ts`）**只读取 `worker/.env`**（或进程环境变量），不会读取根 `.env`；即使有人在 `worker/.env` 中误加 `POSTGRES_URL`/`AUTH_SECRET`/Stripe 等键也会被白名单忽略。
- 根 `.env` 中不再包含 `WORKER_API_KEY`、`WORKER_ID`、`WORKER_CONCURRENCY` 等 Worker 专属键（`WORKER_OFFLINE_THRESHOLD_MS`/`WORKER_RESULT_CLOCK_SKEW_MS` 虽以 `WORKER_` 开头，但由 **Web 控制面**读取，仍属于根 `.env`）。
- Docker Compose 中 `web` 使用 `.env`，`worker` 通过 `env_file: worker/.env`；`docker compose` 仅用根 `.env` 做变量插值（`POSTGRES_URL`、`AUTH_SECRET`、`REDIS_PASSWORD` 等）。systemd 同理使用两份独立环境文件。

### 3.1 Web（Next.js + 控制面）

| 变量 | 必填 | 生产建议 | 说明 |
|---|---|---|---|
| `NODE_ENV` | 是 | `production` | 生产运行时固定 `production` |
| `BASE_URL` | 是 | `https://your-domain.example` | 站点对外地址（邮件链接、OAuth 回调、重定向） |
| `POSTGRES_URL` | 是 | `postgresql://user:pass@db-host:5432/db?sslmode=require` | PostgreSQL 连接串；建议启用 TLS |
| `AUTH_SECRET` | 是 | `openssl rand -base64 32` 生成 | JWT 签名密钥；轮换会使现有会话失效 |
| `STRIPE_SECRET_KEY` | 是（付费功能） | `sk_live_...` | Stripe 服务端密钥；仅 web 使用 |
| `STRIPE_WEBHOOK_SECRET` | 是（付费功能） | `whsec_...` | Stripe webhook 验签密钥；仅 web 使用 |
| `RESEND_API_KEY` | 邮件通知必填 | `re_...` | 仅 web 使用；不注入 Worker |
| `RESEND_FROM_EMAIL` | 邮件通知必填 | 已验证域名发件地址 | 如 `noreply@your-domain.example` |
| `RESEND_API_BASE_URL` | 否 | 留空 | 仅本地/预发 mock 用；生产必须留空（默认 `https://api.resend.com`） |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | 视 OAuth 开启 | 生产 OAuth 应用凭据 | 回调 `https://your-domain.example/api/oauth/google/callback` |
| `GITHUB_CLIENT_ID` / `GITHUB_CLIENT_SECRET` | 视 OAuth 开启 | 生产 OAuth 应用凭据 | 回调 `https://your-domain.example/api/oauth/github/callback` |
| `OAUTH_PROXY` | 否 | **必须留空** | 仅本地开发代理用；生产留空直连 |
| `NEXT_PUBLIC_APP_LOCALE` | 否 | `en` 或 `zh` | 前端默认语言（URL 无前缀语言） |
| `UPLOADTHING_TOKEN` | 视功能开启 | UploadThing v7 token | 服务端专用 |
| `REDIS_URL` | 是 | `rediss://:PASSWORD@redis-host:6379/0` | 队列/限流（web 侧）；生产使用 TLS 或私有网络 + 密码。Worker 在 `worker/.env` 中单独配置 |
| `COLLECTION_EXECUTION_MODE` | 是 | `queued`（生产默认） | `inline` 为回滚开关（在 web 请求内同步采集，不推荐生产长期使用） |
| `COLLECTION_SCHEDULER_ENABLED` | 建议 | `1` | 开启调度同步与 source 变更钩子；不设置内置定时器（见 §8） |
| `COLLECTION_STALE_RUN_MS` | 否 | 默认 `300000` | 超过该时间的 `running` 采集运行可被恢复任务关闭 |
| `NOTIFICATION_DELIVERY_MODE` | 否 | `inline` 或 `queued` | `queued` 仅落库，由处理端点/重试流程发送；`inline` 发布时即时尝试发送 |
| `WORKER_OFFLINE_THRESHOLD_MS` | 否 | 默认 `30000` | **Web 控制面**判定 Worker 心跳超时的阈值（≥1000），非 Worker 进程配置 |
| `WORKER_RESULT_CLOCK_SKEW_MS` | 否 | 默认值即可 | **Web 控制面**校验 Worker 结果时间戳的容差，非 Worker 进程配置 |
| `COLLECTION_FIXTURE_DIR` | 否 | **生产必须留空** | 仅测试/演练用本地 fixture；不可接受 HTTP 输入 |
| `REDIS_PASSWORD` / `POSTGRES_PASSWORD` 等 | compose 变量 | 强随机值 | 仅 `docker-compose.example.yml` 变量插值使用，应用实际读取 `REDIS_URL`/`POSTGRES_URL` |
| `WEB_PORT` | 否 | 建议 `127.0.0.1:3000` | compose 映射到宿主机的端口；前面放 TLS 反向代理 |

### 3.2 Worker

Worker 仅读取下列变量。本地运行/裸机部署时从 **`worker/.env`**（由 `worker/.env.example` 复制）加载，且只接受白名单键；生产容器/systemd 建议直接注入环境变量（Compose 通过 `env_file: worker/.env` 加载并覆盖网络地址）。**Worker 不会读取网站根 `.env`。**

| 变量 | 必填 | 默认 | 说明 |
|---|---|---|---|
| `REDIS_URL` | 是 | — | 必须以 `redis://` 或 `rediss://` 开头 |
| `INTERNAL_API_URL` | 是（默认 `http://localhost:3000`） | — | Worker 访问 web 控制面的内部地址；compose 中为 `http://web:3000` |
| `WORKER_API_KEY` | 是（≥8 字符） | — | 与 `worker_credentials` 中 SHA-256 哈希匹配的原始 token |
| `WORKER_ID` | 否 | 自动生成 | **多副本部署时不要设置固定值**；每个容器/进程应使用独立 ID（不设置时按 hostname+pid+random 自动生成） |
| `WORKER_CONCURRENCY` | 否 | `2`（1–32） | 单 Worker 并发作业上限 |
| `WORKER_PROVIDER_LIMIT` | 否 | `1`（1–32） | 同 provider 并发作业上限（Redis 共享限流） |
| `WORKER_POLL_INTERVAL` | 否 | `5000` ms | 内部轮询间隔（200–600000） |
| `WORKER_SHUTDOWN_TIMEOUT` | 否 | `30000` ms | 优雅停机等待活动作业的最长时间（1000–300000） |
| `WORKER_JOB_TIMEOUT_MS` | 否 | `60000` ms | 单作业超时（1000–600000） |
| `COLLECTION_FIXTURE_DIR` | 否 | 空 | 仅测试环境；生产禁止设置 |

> 说明：Worker 当前通过 HTTP 与控制面交互，**不直接连接 PostgreSQL**；`worker/.env.example` 不包含数据库/Stripe/Resend/OAuth/`AUTH_SECRET` 等 web 密钥，Worker 会忽略白名单外变量（`WORKER_DB_POOL_MAX` 仅为旧配置兼容保留，当前 Worker 不读取）。Worker 不应收到 `AUTH_SECRET`、`STRIPE_*`、`RESEND_*`、OAuth 凭据、`POSTGRES_URL` 等 web 密钥。

### 3.3 密钥管理建议

- 根 `.env` 权限收紧（`chmod 600`），由部署平台/Secret Manager 注入；禁止提交到 git（`.gitignore` 已忽略 `.env`，包含 `worker/.env`；`.dockerignore` 排除 `.env`、`worker/.env` 及其 `*.local`）。
- 为 Worker 使用独立的 `worker/.env`（或 Secret Manager 注入的环境变量），只包含 §3.2 变量；不要为了省事把 Worker 变量写进根 `.env`。
- 定期轮换 `AUTH_SECRET`（会注销全部会话）、`WORKER_API_KEY`（见 §5）、数据库与 Redis 密码、Stripe/Resend/OAuth 密钥。
- 禁止在日志或监控面板中输出密钥；Worker 结构化日志会自动对 `token/secret/password/authorization/api_key/redis_url/connection` 等字段脱敏。

---

## 4. 数据库迁移

### 4.1 原则

- 所有迁移为**增量、可前向修复**（`lib/db/migrations/0000..0014+`，当前已应用 0014）；不使用 `db:push`。
- 迁移前必须完成数据库备份（见 `BACKUP_RECOVERY.md`）。
- 生产回滚策略：备份恢复或前向修复迁移；**不执行破坏性回滚脚本**。
- 迁移与 Web 启动解耦：不要在每个 Web 副本启动时自动跑迁移，使用一次性任务执行。

### 4.2 执行步骤

```bash
# 1) 备份 PostgreSQL（示例）
pg_dump "$POSTGRES_URL" -Fc -f backup_$(date +%Y%m%d_%H%M%S).dump

# 2A) 裸机 / 本地
POSTGRES_URL="postgresql://user:pass@host:5432/db" pnpm db:migrate

# 2B) Docker Compose（web 镜像包含 drizzle-kit 与 migrations）
docker compose --profile tools run --rm migrate

# 3) 验证已应用迁移（表由 drizzle-kit 维护）
#    psql "$POSTGRES_URL" -c "select count(*) from drizzle.__drizzle_migrations;"
#    确认最新迁移（如 0014_notifications）已计入且无失败残留。

# 4) 迁移完成后再滚动更新 web / worker
docker compose up -d --build web worker
```

首次部署（仅开发/试点环境）如需默认套餐与演示数据可执行 `pnpm db:seed`；**生产环境禁止直接使用 seed 默认账号 `test@test.com / admin123`**，如必须 seed 请立即修改密码并提升管理员账号前先核对 `platform_role`。

### 4.3 发布顺序

1. 备份 DB 与 Redis 快照。
2. 运行迁移（一次性 `migrate` 任务）。
3. 更新 Worker 镜像并滚动重启（新 worker 注册后可继续领取旧任务；新增 job type 完全兼容）。
4. 更新 Web 镜像（或先 web 后 worker；schema 为增量时两者兼容，但建议先让 worker 具备最新处理器）。
5. 验证 `/admin/monitoring` 与核心页面 200。

---

## 5. Worker 凭据签发与轮换

Worker 使用 `worker_credentials` 表中的哈希凭据 + `WORKER_API_KEY` 原始 token（Bearer），与用户 session 与客户 API Key 完全分离。凭据默认 scopes：`worker:register, worker:heartbeat, worker:jobs, worker:results, worker:failures, worker:health`。

```bash
# 本地/单机：签发并写入 worker/.env（不会写入网站根 .env）
node worker/scripts/issue-credential.mjs --name prod-worker-1 --write-env
# 生产（不落盘到临时容器）：签发新凭据并打印原始 token（只显示一次，写入 Secret/worker/.env）
node worker/scripts/issue-credential.mjs --name prod-worker-1
# 列出/吊销
node worker/scripts/issue-credential.mjs --list
node worker/scripts/issue-credential.mjs --revoke-id <id>

# 在 Web 容器内执行（使用镜像中的 node_modules 与 lib）：
docker compose run --rm --no-deps web node worker/scripts/issue-credential.mjs --name prod-worker-1
```

说明：
- 签发脚本运行在 web/控制面一侧，需要 `POSTGRES_URL`（从仓库根 `.env` 读取）；`--write-env` 只会把 `WORKER_API_KEY` 写入 **`worker/.env`**（不存在时自动创建），不会改动根 `.env`。容器内 `/app` 非持久且默认只读权限，生产请使用无 `--write-env` 模式并手动写入 Worker Secret / `worker/.env`。
- 轮换流程：签发新凭据 → 更新 Worker 密钥（滚动重启 Worker）→ 确认新凭据 `last_used_at` 更新且 Worker 注册/心跳正常 → 吊销旧凭据 ID。
- 吊销/过期/缺 scope 均返回 401/403；`WORKER_API_KEY` 至少 8 字符，建议 32+ 随机字节。

---

## 6. Redis 部署

- **版本**：推荐 Redis 7.x（BullMQ 最低要求 6.2；当前开发环境 6.0.16 可运行但会打印版本告警，生产禁止沿用）。
- **认证与网络**：必须启用密码（`requirepass` 或 ACL 用户）并仅监听内网/容器网络；**不要将 6379 暴露到公网**。compose 示例未映射 Redis 端口。跨网络/托管实例使用 `rediss://` TLS（或在受信私有网络内通过 stunnel/云托管 TLS）。
- **持久化**：`appendonly yes`、`appendfsync everysec`、RDB 快照（示例 `save 60 1000`）；挂载持久卷（compose `redis_data:/data`）。队列失败/完成策略：`removeOnComplete {count:1000, age:86400}`、`removeOnFail: false`（失败作业在 Redis 保留供排查，同时 DB `collection_jobs` 为长期审计）。
- **内存策略**：`maxmemory-policy noeviction`，并配置足够内存；淘汰队列键会破坏 BullMQ 锁/状态。按队列深度与保留策略评估内存并监控。
- **健康检查**：`redis-cli -a "$REDIS_PASSWORD" --no-auth-warning ping` 返回 `PONG`。
- **托管替代**：云 Redis（带认证 + TLS + 持久化）同样可用；将 `REDIS_URL` 指向托管实例（`rediss://...`），无需 bundled redis 服务。
- **队列丢失影响**：Redis 故障不会打断网站读路径（页面仍从 PostgreSQL 读取）；作业创建返回明确 `503 QUEUE_UNAVAILABLE` 而非假成功。Redis 数据丢失后的恢复与对账见 `BACKUP_RECOVERY.md` §3。

---

## 7. Docker Compose 部署（示例）

`docker-compose.example.yml` 包含：`web`、`worker`（默认 2 副本）、`redis`（持久化 + 健康检查）、一次性 `migrate`（`tools` profile）、可选本地 `postgres`（`local-db` profile）；不发布 Redis/Worker 端口。`web` 读取根 `.env`，`worker` 通过 `env_file: worker/.env` 读取独立的 Worker 配置（不继承 web 密钥）。

```bash
cp .env.example .env
# 编辑 .env：POSTGRES_URL、AUTH_SECRET、REDIS_PASSWORD、BASE_URL、STRIPE_*、RESEND_* 等；
# 生产设置 COLLECTION_EXECUTION_MODE=queued。此文件只放 web/控制面配置。

cp worker/.env.example worker/.env
# 编辑 worker/.env：WORKER_API_KEY（由 issue-credential.mjs 签发）、WORKER_* 调优；
# 不要写入任何 web 密钥。compose 会用 bundled redis 与 web 服务地址覆盖 REDIS_URL 和
# INTERNAL_API_URL，因此该文件也可直接用于非容器运行。

# 签发 Worker 凭据并写入 worker/.env（或分开签发后手动填入）
node worker/scripts/issue-credential.mjs --name prod-worker --write-env

# 可选：仅单机验证时启动本地 PostgreSQL（真实生产请使用托管/独立数据库）
docker compose --profile local-db up -d postgres
# 此时 .env 的 POSTGRES_URL 示例：
# postgresql://saas:<POSTGRES_PASSWORD>@postgres:5432/saas_starter

# 注入数据库结构（一次性）
docker compose --profile tools run --rm migrate

# 启动 web + redis + workers
docker compose up -d --build

# 查看状态与日志
docker compose ps
docker compose logs -f --tail=100 web worker redis

# 健康检查（宿主机映射端口）
curl -fsS http://127.0.0.1:3000/ >/dev/null && echo web-ok
```

生产注意：
- Compose 专用变量（仅 `docker-compose.example.yml` 使用，`.env.example` 已列出注释占位）：`REDIS_PASSWORD`（必填，用于 bundled Redis 与 `REDIS_URL`）、`POSTGRES_USER`（默认 `saas`）、`POSTGRES_PASSWORD`（启用 `local-db` profile 时必填）、`POSTGRES_DB`（默认 `saas_starter`）、`POSTGRES_PORT`（默认 `5432`，只绑定 `127.0.0.1`）、`WEB_PORT`（默认 `3000`）。`web` 的 `env_file: .env` 只读取 web/控制面配置；`worker` 的 `env_file: worker/.env` 只读取 Worker 配置，`environment:` 仅把 `REDIS_URL` 指向 bundled Redis、把 `INTERNAL_API_URL` 指向 `http://web:3000`（并设置 `NODE_ENV=production`），其余 `WORKER_*` 来自 `worker/.env`。
- 需要 Docker Compose v2.24+（`env_file` 的 `path`/`required` 长语法）；旧版本请将 `env_file` 简化为 `- worker/.env`。`worker/.env` 必须存在（`required: true`）；若缺少 `WORKER_API_KEY`，Worker 启动时会配置校验失败并快速退出。
- 反向代理终结 TLS 后转发到 `127.0.0.1:${WEB_PORT}`（建议只绑定本机回环）；`BASE_URL` 使用 `https://` 域名。
- `docker-compose.example.yml` 的 `${VAR:?提示}` 语法会在 `.env` 缺少关键密钥时直接失败（避免用占位默认密钥启动）。
- 本地 `postgres` profile 仅用于验证，不提供备份/高可用；生产使用 `pg_dump`/PITR 与托管数据库。

---

## 8. 调度、恢复与通知运维

### 8.1 定时采集同步（无内置常驻 cron）

当前实现**没有**进程内计时器：`COLLECTION_SCHEDULER_ENABLED=1` 使能调度逻辑与 source 变更钩子，但定时同步需由外部触发以下管理员接口（需要管理员登录会话 Cookie）：

- `POST /api/v1/admin/schedules/sync`（可选 body `{ "sourceId": <id>, "reason": "cron" }`）
- `GET /api/v1/admin/schedules` 查看每个 source 的资格/下一次计划
- source 创建/更新/删除以及部分采集完成事件会通过钩子自动同步对应 source

推荐生产做法：外部调度器（Kubernetes CronJob / 系统 cron / 自动化任务）按 `fetch_interval_seconds` 的粒度定期触发 `POST /api/v1/admin/schedules/sync`（使用受控管理员会话），或由运维平台通过管理员 UI 手动触发；日志中确认同步结果 `{ synced, created, updated, cancelled, errors }`。`syncAllSchedules` 对无资格 source 会 skip 并记录原因。

### 8.2 失败/卡住作业恢复

- 管理员 UI `/admin/monitoring` 查看 Worker 心跳、队列计数、失败/死信/卡住作业，并执行 Retry/Cancel；详情页 `/admin/monitoring/jobs/:id` 查看 attempts 与日志。
- 恢复接口：`POST /api/v1/admin/monitoring/recovery`（管理员会话）或 Worker 内部 `POST /api/internal/workers/recovery`（Bearer Worker 凭据）用于关闭超时 `active` 作业（转 `dead_letter` 并记录 `STALLED_JOB_RECOVERED` 日志）、关闭超过 `COLLECTION_STALE_RUN_MS` 的 stale `running` 采集运行；`monitoring_check`/`failed_job_recovery` Worker 处理器也会调用恢复。
- 定期触发建议：外部 cron 定时调用恢复接口（或调度 `failed_job_recovery`/`monitoring_check` 作业）。

### 8.3 通知邮件投递

- `NOTIFICATION_DELIVERY_MODE=inline`：价格发布时立即尝试发送并记录结果（失败保留 `failed` 行）。
- `NOTIFICATION_DELIVERY_MODE=queued`：仅落库 `notification_deliveries`，需调用管理员端点 `POST /api/v1/admin/notifications/process`（`{ includeFailed, limit, eventIds?, deliveryIds? }`）发送/重试（最多 3 次尝试）；建议结合外部 cron 定时处理 queued/failed 投递，通过 `GET /api/v1/admin/notifications/deliveries` 与监控页 `notificationDeliveryRate` 观察。
- Resend 发送失败会在 `last_error`/`email_logs` 中记录；`RESEND_API_BASE_URL` 仅测试 mock 用，生产留空。

### 8.4 运行模式

- `COLLECTION_EXECUTION_MODE=queued`：生产推荐；管理员手动触发只创建作业并入队，不占用 web 请求。
- `COLLECTION_EXECUTION_MODE=inline`：回滚开关，当 Redis/Worker 故障或需要临时退回同步采集时使用（受 API-Driver 规则限制，不应长期作为生产主模式）。

---

## 9. Worker 扩缩容与容量规划

### 9.1 水平扩容

- Worker 无状态、无 HTTP 端口；增加副本即可扩容：`docker compose up -d --scale worker=3`（覆盖 `deploy.replicas`）。
- **Worker 身份**：不要为多副本设置固定 `WORKER_ID`；不设置时每个进程自动生成唯一 ID（hostname+pid+随机）。如需固定命名，每个副本单独配置唯一 `WORKER_ID`（如 `worker-1`、`worker-2`）。
- Worker 关闭时收到 `SIGTERM`：进入 `draining` → 停止领取新任务 → 等待活动作业最多 `WORKER_SHUTDOWN_TIMEOUT` → 发送 `offline` 心跳 → 退出。`docker compose stop worker` / 滚动重启会触发。
- 缩容冗余：先 `docker compose up -d --scale worker=N-1`，观察 `/admin/monitoring` 中无卡住/错误后移除；不要直接 SIGKILL（可能导致作业锁到期后由 BullMQ stalled 机制/恢复流程处理）。

### 9.2 并发与限流约束（禁止无界并发）

- `WORKER_CONCURRENCY`：单 Worker 同时处理作业上限（1–32，默认 2）。
- `WORKER_PROVIDER_LIMIT`：同一 provider 的并发上限（Redis 共享限流，默认 1）。即使横向扩容多个 Worker，同一 provider 仍受该上限约束，避免触发 provider 速率限制。
- 建议基线：`worker 数量 × WORKER_CONCURRENCY ≥ 队列高峰并发`，同时保持 `WORKER_PROVIDER_LIMIT` 不超过 provider 可接受速率；provider 官方页面采集是低频任务（默认 24h 级），通常 2 副本 × 并发 2 已足够。
- 数据库连接预算：Web 每个 Next 进程连接池 `max: 3`（`lib/db/drizzle.ts`，带 10s 空闲回收）；Worker 不直连 DB。若未来启用 Worker 直连 DB，使用 `WORKER_DB_POOL_MAX` 并计入 `max_connections` 预算；为迁移脚本、管理查询与监控预留余量。
- Redis 连接：每个 Worker 至少 1 条 BullMQ 连接 + 限流/阻塞连接；按副本数评估 Redis `maxclients`。

---

## 10. 裸机 / systemd 替代方案（不使用 Docker）

要求：Node.js ≥ 22（当前验证 v22.22.1）、pnpm（Corepack）、PostgreSQL、Redis 7、反向代理（Nginx/Caddy 等）。

```bash
# 构建
pnpm install --frozen-lockfile
pnpm build
pnpm worker:build

# 部署目录准备（示例）：/opt/ai-pricing/{app,releases,...}
# 迁移与启停由运维流程控制；web 与 worker 使用不同的 EnvironmentFile，保持密钥边界
```

systemd 单元示例（按实际路径/用户调整；建议使用独立系统用户并限制目录权限）：

`/etc/systemd/system/ai-pricing-web.service`
```ini
[Unit]
Description=AI Pricing Web (Next.js + control plane)
After=network.target postgresql.service redis.service

[Service]
Type=simple
User=app
WorkingDirectory=/opt/ai-pricing/current
EnvironmentFile=/etc/ai-pricing/web.env
ExecStart=/usr/bin/node node_modules/next/dist/bin/next start -p 3000
Restart=always
RestartSec=3
KillSignal=SIGTERM
TimeoutStopSec=30
StandardOutput=journal
StandardError=journal

[Install]
WantedBy=multi-user.target
```

`/etc/systemd/system/ai-pricing-worker.service`（多实例用模板单元 `ai-pricing-worker@.service`，不要共用固定 `WORKER_ID`）
```ini
[Unit]
Description=AI Pricing Worker
After=network.target redis.service
Wants=ai-pricing-web.service

[Service]
Type=simple
User=worker
WorkingDirectory=/opt/ai-pricing/current
EnvironmentFile=/etc/ai-pricing/worker.env
ExecStart=/usr/bin/node worker/dist/worker/src/index.js
Restart=always
RestartSec=5
KillSignal=SIGTERM
# 必须不小于 WORKER_SHUTDOWN_TIMEOUT（默认 30000）
TimeoutStopSec=40
Environment=NODE_ENV=production
StandardOutput=journal
StandardError=journal

[Install]
WantedBy=multi-user.target
```

- `web.env`：仅 web 变量（`POSTGRES_URL`、`AUTH_SECRET`、`REDIS_URL`、`BASE_URL`、Stripe/Resend/OAuth、`COLLECTION_EXECUTION_MODE=queued` 等）；不含 Worker 专属变量（web 通过数据库 `worker_credentials` 哈希校验 Worker，不需要原始 `WORKER_API_KEY`）。
- `worker.env`：直接使用与 `worker/.env` 相同的键集合（`REDIS_URL`、`INTERNAL_API_URL`、`WORKER_API_KEY` 与 `WORKER_*` 调优），或把 `/etc/ai-pricing/worker.env` 作为 `worker/.env` 部署；两者不要包含任何 web 密钥。`EnvironmentFile` 注入的进程环境变量优先于 `worker/.env`。
- 日志：worker 输出单行 JSON（`ts/level/workerId/msg/...`）到 stdout，由 journald 收集并轮转；web 输出 Next 日志到 stdout/journald。也可选 PM2/supervisord，但要确保优雅停机信号与日志轮转生效。
- 发布：放入新 release 目录 → 运行迁移 → 重启 worker（`systemctl restart ai-pricing-worker@1 ...`）→ 重启 web；保留上一版本用于快速回滚。

---

## 11. 反向代理、TLS 与网络暴露

- 仅暴露反向代理的 80/443；web 内部监听 3000。必须对公网提供：
  - 公开页面与 API：`/`、`/models`、`/providers`、`/pricing`、`/api/v1/*`（用户 API）、`/api/stripe/webhook`、`/api/oauth/*/callback`、`/sign-in`、`/sign-up`、`/dashboard`。
  - 管理后台：`/admin/*`（受 session + `platform_role=admin` 保护；建议额外加 IP 白名单/VPN）。
- **禁止公网暴露 `/api/internal/workers/*`**：在反向代理/防火墙层拒绝外部访问，仅允许 Worker 所在私有网络到达。应用层同时要求 Bearer Worker 凭据（scope 校验、吊销/过期检查）；凭据不通过查询参数传递。
- 管理 API：`/api/v1/admin/*` 要求管理员 session（无匿名访问）；不要绕过认证直接暴露。
- TLS：在代理层终结 TLS（min TLS 1.2，现代 cipher）；设置 `BASE_URL=https://your-domain.example`；正确传递 `X-Forwarded-Proto`/`X-Forwarded-Host`（Next 反向代理标准头），并确保 Cookie `Secure` 生效（`lib/auth` 会话 cookie 已设置 `secure`、`httpOnly`、`sameSite=lax`）。
- Redis/PostgreSQL 只开放给应用内网；PostgreSQL 建议 `sslmode=require`，Redis 使用密码 + TLS（`rediss://`）或仅私有网络。
- Web 镜像/容器不需要对外暴露除 3000 之外的端口；Worker 不发布任何端口。

---

## 12. 监控与告警

### 12.1 可用信号来源

| 来源 | 用途 | 认证 |
|---|---|---|
| `/admin/monitoring`（管理员 UI，含 15s 可选自动刷新） | Worker 表（含心跳年龄/活跃作业）、队列概览、健康指标、成功率（provider/parser/validation/notification）、作业/失败作业、供应商历史、定时采集概览 | 管理员 session |
| `GET /api/v1/admin/monitoring/overview` | 机器可读聚合指标：`workers`（summary）、`queue`、`jobs`、`runs`、`notifications`、`rates` | 管理员 session |
| `GET /api/v1/admin/monitoring/workers` / `providers` / `failed-jobs` | Worker 明细、供应商采集历史、失败/死信作业 | 管理员 session |
| `GET /api/internal/workers/health` | Worker 侧健康检查（worker 汇总、queue、schedules summary） | Bearer Worker 凭据（scope `worker:health`） |
| `GET /` 或反向代理探针 | Web 存活/5xx 探测（Docker `HEALTHCHECK` 同款） | 无 |
| Web 标准输出 / Worker JSON 日志 | 错误、队列不可用、迁移/调度/恢复事件 | 运行平台日志采集 |

`GET /api/internal/workers/health` 示例：
```bash
curl -sS -H "Authorization: Bearer $WORKER_API_KEY" http://web-internal:3000/api/internal/workers/health
```

### 12.2 建议告警项与阈值（初始基线，按流量调整）

| 信号 | 建议触发条件 | 说明 |
|---|---|---|
| Web 可用性 | 外部探针 `GET /` 非 2xx/3xx 连续 2 次，或 5xx 比例突增 | 页面依赖 PostgreSQL，不依赖 Redis |
| Worker 数量 | `workers.active < 1`（生产）或 `workers.offline > 0` 持续 > 5 分钟 | 确保至少一个活跃 Worker 消费队列 |
| Worker 心跳年龄 | 最大 `heartbeatAgeMs > 2 × WORKER_OFFLINE_THRESHOLD_MS`（如 60s） | 超过阈值会被判 offline |
| 队列可用性 | `queue.available === false` 或 `queue.error === "QUEUE_UNAVAILABLE"` | Redis 不可达；写入返回 503，不崩溃但不接单 |
| 队列积压 | `jobs.queued` 或 Redis `prioritized+waiting+delayed` 持续增长，或最早 queued 作业等待 > 15 分钟 | 可能需要扩容 Worker 或排查卡住任务 |
| 失败/死信 | `jobs.failed`、`jobs.deadLetter` 短时间上升，或 `failedJobs` 持续新增 | 在 `/admin/monitoring` 检查错误码并重试/取消 |
| 卡住作业 | `jobs.stalled > 0` | `active` 超过 `timeoutMs` 未完成；触发恢复流程 |
| 执行耗时/重试 | `avgExecutionMs` 明显升高或 `retries` 快速增长 | provider 响应变慢/解析失败/超时 |
| Provider 成功率 | `rates.providerSuccessRate` 低于预期（如 < 0.9 视基线） | 可能 provider 页面变更或网络问题 |
| 解析/校验失败率 | `parserFailureRate` / `validationFailureRate` 升高 | 需要人工审核候选与 parser 适配 |
| 通知送达率 | `notificationDeliveryRate` 下降或持续 `notifications.failed > 0` | 检查 Resend 状态与 `process` 重试；queued 模式确认处理任务在运行 |
| 备份 | 每日备份任务失败或备份体积异常 | 见 `BACKUP_RECOVERY.md` |

### 12.3 告警接入建议

- 外部 uptime/合成监控：探测 `https://your-domain.example/` 与关键页面；管理端点使用内网探针 + 管理员会话/服务账号避免公网暴露管理接口。
- 指标抓取：可由轻量定时脚本登录管理员账号（专用只读管理账号，最小权限）或内网抓取上述 JSON 并推送至现有监控系统（Prometheus/Grafana、云监控、企业告警平台）；当前仓库未内置 Prometheus 指标端点或告警守护进程，需要运维侧定时采集与阈值判断。
- 日志：采集容器 stdout/journald（Worker JSON 字段：`ts, level, workerId, msg` + 脱敏字段）；对 `level=error`、`QUEUE_UNAVAILABLE`、`enqueue_failed`、`result_rejected`、迁移失败、备份失败建立告警。
- 定期检查：管理员每日/每周查看 `/admin/monitoring` 与失败作业、恢复与调度同步结果。

---

## 13. 发布、回滚与故障排查

### 13.1 发布步骤

1. 备份 PostgreSQL（必须）与 Redis 快照（建议）。
2. 构建并推送新镜像（带不可变 tag/digest）。
3. 运行迁移（`migrate` one-off）。
4. 滚动更新 Worker → 观察 Worker 注册与心跳正常、无大量失败。
5. 滚动更新 Web → 验证 `/`、`/sign-in`、`/admin/monitoring` 200、Stripe webhook 正常。
6. 触发一次测试/手动作业验证队列端到端（可用 fixture 的环境只在测试环境执行）。

### 13.2 回滚

- **应用回滚**：重新部署上一版本 Web/Worker 镜像；迁移为增量且不删除旧列/旧表时通常兼容；若新迁移不被旧代码兼容，使用备份恢复或前向修复。
- **队列降级开关**：设置 `COLLECTION_EXECUTION_MODE=inline` 并重启 Web，可临时绕过 Worker/Redis 故障恢复管理员手动采集（页面浏览始终不受 Redis 影响）。
- **Worker 问题**：先缩容/停止问题 Worker，保留其他副本；必要时在 `/admin/monitoring` 取消排队作业、重试失败作业；Redis 队列异常时按 `BACKUP_RECOVERY.md` 恢复并核对 `collection_jobs`。
- **凭据泄露**：吊销 Worker 凭据（`--revoke-id`）并重新签发；轮换 `WORKER_API_KEY`、数据库/Redis 密码、Stripe/Resend/OAuth/AUTH_SECRET；重启相关进程。

### 13.3 常见问题排查

| 现象 | 排查 |
|---|---|
| 页面正常但队列创建返回 503 `QUEUE_UNAVAILABLE` | 检查 `REDIS_URL`、Redis 认证/网络/TLS、Redis 健康检查；查看 Web 日志 `[jobs/queue]` |
| Worker 启动即退出 | 查看日志中配置校验错误（检查 `worker/.env` 或注入环境中的 `REDIS_URL`/`WORKER_API_KEY` 是否齐全、URL 格式是否正确）；检查 `INTERNAL_API_URL` 可达性。若误把 Worker 配置写入根 `.env`，Worker 不会读取，请迁移到 `worker/.env` |
| Worker 未出现在监控页 | 检查 `WORKER_API_KEY` 是否有效/未吊销/有 scope；web 是否可访问 `/api/internal/workers/register`；查看 Worker 注册失败日志 |
| 迁移失败 | 检查 `POSTGRES_URL`、网络/TLS、迁移顺序与已有表冲突；从备份核实；不要强制 `db:push` |
| Docker 构建失败且无 Docker 环境 | 需在安装 Docker 的 CI/部署机执行（见报告记录的本地环境限制） |
| 页面 404/404 流式行为 | Next PPR 会让部分 `notFound()` 通过流式错误回退呈现（客户端仍显示 404）；见 Phase 6 报告已知限制 |
| 管理员页面重定向异常 | 确认 `BASE_URL` 与反向代理 `X-Forwarded-Proto` 为 `https`；Cookie `Secure` 需 https |
| Worker 心跳频繁掉线 | 检查 `WORKER_OFFLINE_THRESHOLD_MS` 与网络抖动/容器暂停；确认心跳请求未被代理拦截 |

---

## 14. 相关文档

- [备份与恢复](./BACKUP_RECOVERY.md)
- [生产就绪检查清单](./PRODUCTION_READINESS_CHECKLIST.md)
- [迁移计划](./MIGRATION_PLAN.md)
- [Phase 6 管理后台监控](./PHASE6_ADMIN_DASHBOARD_REPORT.md)
- [Worker 架构提案](./WORKER_ARCHITECTURE_PROPOSAL.md)
