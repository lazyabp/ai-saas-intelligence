# Backup and Recovery Procedures

配套文档：[`DEPLOYMENT_RUNBOOK.md`](./DEPLOYMENT_RUNBOOK.md)、[`PRODUCTION_READINESS_CHECKLIST.md`](./PRODUCTION_READINESS_CHECKLIST.md)

> 原则：**PostgreSQL 是唯一真相源**（用户/订阅/价格/审核/作业审计）；Redis 仅承载队列、锁与限流状态，可重建/对账；Worker 凭据原始 token 只保存在 Secret/环境变量中（DB 只存哈希）。
> 所有备份必须加密、限制访问、定期做恢复演练。具体 RPO/RTO 由业务方在上线前确认并写入部署记录（本文档提供推荐基线）。

---

## 1. 备份对象与基线频率

| 对象 | 内容 | 推荐频率 | 保留 | 备注 |
|---|---|---|---|---|
| PostgreSQL | 全库逻辑备份 + （生产推荐）WAL 归档/PITR 或云数据库自动备份 | 每日全量；关键变更（迁移）前手动备份；PITR 持续归档 | 每日 30 天 + 每月 12 个月（按合规调整） | 包含 `collection_jobs`/`collection_job_logs`/`worker_credentials`（哈希）/`notification_deliveries` |
| Redis | AOF + RDB 持久卷；定期 `redis-cli --rdb`/卷快照 | 持续 AOF（everysec）+ RDB 快照；每日快照备份 | 7–30 天 | 队列/锁为派生状态；故障后可按 §3 从 DB 对账 |
| 配置/密钥 | 根 `.env`（web/控制面）与 `worker/.env`（Worker 单独配置）或 Secret Manager 中的生产配置、Worker 密钥、Stripe webhook、OAuth 配置 | 变更时（版本化/加密存储） | 长期（受控） | 两份配置分开备份/恢复；禁止明文进 git/镜像；数据库备份不包含 `AUTH_SECRET`、`STRIPE_*`、`RESEND_*`、`WORKER_API_KEY` 原始值 |
| 容器镜像 | web/worker 不可变 tag/digest | 每次发布 | 至少保留上一稳定版本 | 便于快速回滚 |

---

## 2. PostgreSQL 备份与恢复

### 2.1 备份

```bash
# 日常逻辑备份（自定义格式，便于选择性恢复）
backup_dir=/var/backups/ai-pricing
mkdir -p "$backup_dir"
pg_dump "$POSTGRES_URL" -Fc -Z 6 -f "$backup_dir/db_$(date +%Y%m%d_%H%M%S).dump"

# 校验备份可读（列出目录）
pg_restore --list "$backup_dir/db_YYYYMMDD_HHMMSS.dump" >/dev/null

# 可选：仅结构/特定表备份（例如迁移前只备份关键表）
pg_dump "$POSTGRES_URL" -Fc -t 'public.users' -t 'public.collection_jobs' -t 'public.ai_price_versions' \
  -f "$backup_dir/key_tables_$(date +%Y%m%d_%H%M%S).dump"
```

生产推荐：
- 托管 PostgreSQL：开启自动备份 + PITR，并在独立区域/账户保留副本。
- 自建 PostgreSQL：`pg_dump` 定时任务 + WAL 归档（`archive_mode=on`、`archive_command`）或 `pgBackRest`/`wal-g` 等实现 PITR；备份文件上传至加密对象存储并设置生命周期。
- 备份后记录校验和与大小，告警任务失败；定期对备份做恢复演练（§6）。

### 2.2 恢复（逻辑备份）

恢复到**新数据库**验证后再切换流量/`POSTGRES_URL`，避免直接覆盖线上库：

```bash
# 1) 创建/清空目标数据库（示例）
createdb -h "$PGHOST" -U "$PGUSER" saas_starter_restore

# 2) 恢复（--clean --if-exists 仅用于可丢弃的目标库）
pg_restore --clean --if-exists --no-owner --no-privileges \
  -h "$PGHOST" -U "$PGUSER" -d saas_starter_restore \
  "$backup_dir/db_YYYYMMDD_HHMMSS.dump"

# 3) 验证行数与关键表
psql "$RESTORE_POSTGRES_URL" -c "
  select 'users' t, count(*) from users
  union all select 'ai_suppliers', count(*) from ai_suppliers
  union all select 'ai_price_versions', count(*) from ai_price_versions
  union all select 'collection_jobs', count(*) from collection_jobs
  union all select 'drizzle_migrations', count(*) from drizzle.__drizzle_migrations;
"

# 4) 将 POSTGRES_URL 指向恢复库并重启 web/worker（或更新 Secret 后滚动重启）
# 5) 验证登录、价格页面、/admin/monitoring；再观察作业与通知
```

PITR 恢复由云托管控制台或 `pgBackRest`/`wal-g` 流程执行，目标时间点应选择在故障/误操作之前；恢复后同样检查迁移记录与数据一致性。

### 2.3 迁移前备份（强制）

执行 `pnpm db:migrate` / `docker compose --profile tools run --rm migrate` 前必须完成一次全量备份并确认 `pg_restore --list` 可读；若迁移失败，按 §2.2 恢复或前向修复迁移。

---

## 3. Redis 备份、恢复与队列对账

### 3.1 持久化与备份

- 运行配置：`--appendonly yes --appendfsync everysec --save 60 1000 --maxmemory-policy noeviction`（compose 示例已内置），数据目录挂载持久卷 `redis_data:/data`。
- 备份方式：备份持久卷快照（文件系统/云盘快照），或在低峰执行 `redis-cli -a "$REDIS_PASSWORD" --no-auth-warning BGSAVE` 后备份 `dump.rdb`；AOF 目录（`appendonly.aof`/`appendonlydir`）一并备份以保留最新数据。
- 队列数据可恢复性有限但非关键：Redis 仅承载 BullMQ 队列状态、锁和限流计数；即使完全丢失，PostgreSQL 中 `collection_jobs`/`collection_job_logs` 仍保留作业审计与重试基础，所有业务数据（价格/审核/通知事件与投递）都在 PostgreSQL 中。

### 3.2 恢复与对账（Redis 数据丢失 / 队列故障）

场景：Redis 崩溃且无备份、或 Redis 数据被清空（队列键丢失）。Web 页面不受影响；Worker 会重连注册；可能返回 `QUEUE_UNAVAILABLE` 直到 Redis 恢复。恢复步骤：

1. **恢复 Redis 服务**：启动/替换 Redis（校验认证、持久化、`maxmemory-policy noeviction`）。
   - 若有 AOF/RDB 备份：停止 Redis，替换数据目录文件，启动并检查 `redis-cli INFO persistence`（`aof_enabled:1`、`loading:0`）。旧 BullMQ 作业若已恢复但 DB 状态不一致，按下面步骤核对。
   - 若完全空库：Redis 会自动重建基础队列键；需要重建在途作业（步骤 3–4）。
2. **核对 DB 作业状态**（管理员 / 只读 SQL）：
   ```sql
   select status, count(*) from collection_jobs group by status;
   select id, status, job_type, supplier_id, scheduled_at, bull_job_id,
          started_at, timeout_ms, attempt_count, updated_at
   from collection_jobs
   where status in ('queued', 'active')
   order by id;
   ```
3. **处理 `active` 卡住作业**：调用恢复接口（管理员会话）`POST /api/v1/admin/monitoring/recovery`（或 Worker 内部恢复端点/`failed_job_recovery`/`monitoring_check` 作业），把超时 `active` 作业标记 `dead_letter`（日志 `STALLED_JOB_RECOVERED`），并关闭 stale `running` 采集运行（`COLLECTION_STALE_RUN_MS`）。后续在 `/admin/monitoring` 或 `POST /api/v1/admin/collection-jobs/:id/retry` 重试 `dead_letter` 作业。
4. **处理丢失的 `queued` 作业**：这些行没有 Redis 队列任务。可按顺序处理：
   - 在 `/admin/monitoring` 或 `POST /api/v1/admin/collection-jobs/:id/cancel` 取消该 `queued` 行（写入 `cancelled` 日志；不会从 Redis 误删其他任务）；
   - 再对其执行 Retry（`POST /api/v1/admin/collection-jobs/:id/retry` 或 UI Retry）：服务允许 `cancelled` 重试，会生成新幂等键并重新入队，保留原作业审计与日志；
   - 或对每个供应商重新触发采集（queued 模式会创建新作业），并取消/关闭旧的过早 queued 作业。
5. **调度同步**：触发 `POST /api/v1/admin/schedules/sync`（管理员会话），让 `ai_price_sources` 的计划重新对齐；检查 `/api/v1/admin/schedules` 结果。
6. **验证**：Worker 在 `/admin/monitoring` 为 active、心跳正常；提交一个测试/手动作业确认端到端执行；监控失败/死信与通知投递率恢复。
7. **限流键**：Redis 丢失后 provider 限流计数自动归零并重建，无需人工处理；短时间内注意 provider 速率，避免多个 Worker 同时触发突发请求（可临时提高 `WORKER_PROVIDER_LIMIT` 约束或降低并发）。

### 3.3 保险策略

- 生产始终开启 Redis AOF + 定期快照；
- 不要将 Redis 仅作为内存缓存使用而不做持久化和备份；
- 将 `collection_jobs`/`collection_job_logs` 作为作业审计来源，并在监控告警中覆盖 Worker/队列/失败/卡住指标（§12 `DEPLOYMENT_RUNBOOK.md`）。

---

## 4. 配置、密钥与凭据恢复

- **`AUTH_SECRET`**：备份在受控 Secret Manager；丢失/更换会使现有用户会话全部失效（需重新登录），不影响数据；恢复旧值可恢复旧会话（若未被泄露）。
- **`WORKER_API_KEY` 与 Worker 凭据**：原始 token 仅存于 Worker 配置（`worker/.env` 或 Worker Secret），数据库 `worker_credentials` 存 SHA-256 哈希。若丢失 token，用 `node worker/scripts/issue-credential.mjs --name <name>` 重新签发并更新 Worker Secret；本地可用 `--write-env` 直接写入 `worker/.env`（不会修改根 `.env`）。旧凭据用 `--revoke-id <id>` 吊销；轮换时先签发→更新 Worker Secret/`worker/.env` 并重启 Worker→确认 `last_used_at`→吊销旧凭据。
- **Stripe / Resend / OAuth / UploadThing**：保存在 Secret Manager；丢失后从各服务控制台重新生成并更新 Web 环境变量（根 `.env`，Stripe webhook secret 需与 Dashboard 中 endpoint 一致）。
- **配置文本**：分别保存脱敏后的 Web 配置清单与 Worker 配置清单（不含明文密文）用于审计与灾备重建；严禁将明文根 `.env` 或 `worker/.env` 提交仓库或打入镜像。

---

## 5. 典型恢复场景 Runbook

### 5.1 场景 A：PostgreSQL 数据损坏 / 误操作

1. 停止或隔离受影响 Web/Worker（避免继续写入）。
2. 从最近全量备份 + WAL/PITR 恢复到新实例/新库，并校验迁移表与关键表行数。
3. 切换 `POSTGRES_URL`（Secret）并滚动重启 Web/Worker。
4. 触发调度同步/恢复检查；在 `/admin/monitoring` 检查队列与失败作业；核对价格/审核/通知数据。
5. 记录数据丢失时间窗口（RPO），通知业务方；复盘备份频率/监控。

### 5.2 场景 B：仅 Redis 故障/队列丢失

按 §3.2 执行（不影响公开页面与登录/订阅；期间管理员手动采集可能返回 `503 QUEUE_UNAVAILABLE` 或可临时切 `COLLECTION_EXECUTION_MODE=inline` 应急，恢复后切回 `queued`）。

### 5.3 场景 C：Worker 全部下线

1. 检查 Worker 日志/平台状态（凭据、Redis、`INTERNAL_API_URL`、崩溃循环）。
2. 恢复 Worker 副本（`docker compose up -d --scale worker=N` 或重启服务）；确认注册与心跳出现在 `/admin/monitoring`。
3. 若堆积 queued 作业：按需扩容副本/提高并发（受 `WORKER_PROVIDER_LIMIT` 约束）；对卡住/失败作业执行恢复与重试。
4. Web 页面不受影响（无需等待 Worker）。

### 5.4 场景 D：错误发布回滚

1. 回滚镜像/代码到上一稳定版本（web 与 worker 同步版本）。
2. 若新迁移已应用且旧版本不兼容：优先前向修复部署修复版本；否则按 §2.2 使用发布前备份恢复（接受发布后写入数据的回滚损失，需业务确认）。
3. 检查 `/admin/monitoring`、`/api/internal/workers/health` 与关键业务页面。
4. 若队列因旧/新版本不兼容出现异常：按 §3.2 对账或临时使用 `COLLECTION_EXECUTION_MODE=inline` 止血。

---

## 6. 演练与验证清单

上线前与每季度至少完成一次：

- [ ] 从 `pg_dump` 备份恢复到全新数据库，校验关键表行数与页面可用。
- [ ] （若启用 PITR）恢复到指定时间点并验证。
- [ ] Redis 持久化验证：重启 Redis 后 AOF/RDB 载入成功；模拟清空队列后按 §3.2 完成 DB 对账并成功重入队。
- [ ] Worker 停机演练：`docker compose stop worker` 观察优雅停机与离线心跳；重启后恢复。
- [ ] 凭据轮换演练：签发新 Worker 凭据 → 更新 → 吊销旧凭据，确认旧凭据返回 401/403。
- [ ] 回滚演练：切回上一镜像 + 使用 `COLLECTION_EXECUTION_MODE=inline` 应急。
- [ ] 记录演练结果、耗时（实测 RTO）与发现的问题，更新到生产就绪清单。
