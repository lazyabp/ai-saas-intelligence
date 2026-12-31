# 多语言运维手册（i18n Operations Guide）

面向运营与运维：如何在**不改代码、不做数据库迁移**的前提下新增 / 启停 / 翻译语言，以及翻译 CSV 规范与校验脚本。

## 1. 体系速览

| 层 | 数据位置 | 说明 |
|---|---|---|
| L1 语言注册表 | `locales` 表 | `code / label / native_label / direction / enabled / is_default / fallback_code / sort_order`，内置 `en`（默认）、`zh` |
| L2 界面字典 | `lib/locales/<code>.json` | `en.json` 为基线（845 键）；其它语言文件可只翻译部分键，缺失自动回退英文 |
| L3 内容翻译 | `translations` 表 | `entity_type + entity_id + field + locale + value(jsonb)`；支持 `setting` / `plan` / `email_template`，原表英文列是源文案与兜底 |
| L4 消费端 | 路由 / SEO / 营销页 / 后台 / 邮件 | 全部从启用语言集合推导，无 `en/zh` 硬编码 |

回退规则：**当前语言 → 该语言的 `fallback_code`（若已启用）→ 默认语言 → 英文源文案 / 字典 fallback 参数**。

- 默认语言 URL 无前缀（`/models`），其它语言带前缀（`/zh/models`、`/ja/models`）；`/admin`、`/api` 永不本地化。
- `<html lang dir>`、canonical、`hreflang`、`x-default`、`sitemap.xml` 全部按启用语言生成。
- 后台无语言前缀，界面语言来自 cookie `admin_locale`（无效时回退默认语言），可在后台右上角切换器即时切换。

## 2. 新增一门语言（无需改代码）

以日语 `ja` 为例：

### 2.1 注册并启用语言

进入 `/admin/languages` → **新增语言**，填写：

| 字段 | 示例 | 说明 |
|---|---|---|
| code | `ja` | `^[a-z]{2,3}(-[A-Za-z0-9]{2,8})?$`，不能占用保留路由首段（`admin`、`api`、`models` 等） |
| label | `Japanese` | 后台/列表显示名（英文/管理用） |
| nativeLabel | `日本語` | 切换器与前台显示名 |
| direction | `ltr` | `rtl` 时会写入 `<html dir="rtl">` 并影响后台输入方向 |
| fallbackCode | 留空或选默认语言 | 可选；`null` 时直接回退默认语言 |
| sortOrder | `9` | 切换器/列表排序 |
| enabled | 勾选 | 停用后前台路由、切换器、sitemap、后台语言 tab 全部隐藏，数据保留 |
| isDefault | 不勾选 | 默认语言只能有一门，且不能直接取消默认或停用默认语言 |

保存后：

- 后台设置 / 套餐 / 邮件表单立刻出现 `日本語` tab（`tr.ja.<field>`）；
- `/admin/translations` 出现 `日本語` 列、覆盖率与缺失项；
- 前台 `/ja`、`/ja/...` 路由可访问，UI 未翻译键回退英文，语言切换器出现 `日本語`，sitemap 与页面 `hreflang` 自动出现 `ja` 与 `x-default`；
- 无需发版、无需 DDL。

> 缓存：语言列表进程内缓存 60 秒。通过后台页面/Server Action 保存会立即失效**当前进程**缓存；直接用 SQL 改库或分实例部署时，最多等待一个 TTL（60 秒）生效。

### 2.2 翻译内容（推荐：翻译中心 + CSV）

1. `/admin/translations` → 导出：`Export CSV`（可用 `entityType`/`locale` 过滤，或直接访问 `/admin/translations/export?format=csv&entityType=plan&locale=ja`；也支持 `format=json`）。
2. 交给翻译人员/工具，按下方 [翻译 CSV 规范](#3-翻译-csv--json-规范) 填写并保持 `entity_type` / `entity_id` / `field` 不变。
3. 翻译中心 **导入**：粘贴或选择文件 → **预览**（校验但不写库，显示新增/更新/清空/未变行数及错误行）→ **确认导入**（事务写入，跳过未变行；空值表示删除该翻译行）。
4. 也可在矩阵里点 **Edit** 弹框逐条编辑，或用 **Copy source** 从默认语言复制再修改；留空即回退默认语言。

覆盖度口径（翻译中心顶部卡片）：某语言「内容覆盖率」= 所有可翻译实体字段中已填写字段 / 源文案非空的字段；「UI 覆盖率」= `lib/locales/<code>.json` 中相对 `en.json` 已翻译键占比。

### 2.3 （可选）补充界面字典

- 界面静态文案存放在 `lib/locales/<code>.json`，以 `en.json` 为基线。
- 把 `lib/locales/en.json` 交给翻译工具，产出 `lib/locales/ja.json` 放入同一目录即可被服务端动态加载，**无需改代码或重新登记**。
- 允许部分翻译：缺失键自动回退 `fallback_code` / 默认语言；不要新增 `en.json` 不存在的键（校验脚本会失败）。
- 文件按 `mtime` 做进程内缓存；部署时需随应用一起发布该目录（例如 `next start` 从项目根运行，或在独立部署中把 `lib/locales/*.json` 一并打包）。
- 客户端只接收**当前语言**合并后的 `messages`（由根布局作为 prop 传给 `LocaleProvider`），不会把全部语言字典打进客户端 JS；可使用 `i18n.check.mjs` 的 `CLIENT static chunks embed no UI dictionary values` 项回归验证。

### 2.4 邮件模板与测试发送

- `/admin/emails` 中每个模板按启用的非默认语言显示 tab，编辑主题/正文并保存到 `translations`；测试发送的语言下拉来自启用语言。
- 邮件收件人语言解析：显式参数 → `users.locale`（登录用户偏好）→ 默认语言；Webhook 等无请求上下文场景同样可用。

### 2.5 验证清单

- `/api/locales` 返回新语言且 `isDefault` 唯一；
- `/ja` 与 `/ja/<page>` 返回 200，`<html lang="ja" dir="...">`；
- 页面 `<link rel="canonical" href=".../ja/...">` 与 `hreflang` 覆盖所有启用语言 + `x-default`；
- `/sitemap.xml` 包含 `hreflang="ja"` 与对应 `<loc>`；
- 语言切换器显示 `日本語`；
- 后台表单出现 `日本語` tab，翻译中心出现该语言列；
- 停用后：`/ja/...` 返回 404、切换器与 sitemap 隐藏该语言、后台 tab/列消失。

## 3. 翻译 CSV / JSON 规范

### 3.1 CSV

- UTF-8（可带 BOM，导入时会去除），首行必须是表头：

```csv
entity_type,entity_id,field,locale,value
```

- 列含义：

| 列 | 取值 | 说明 |
|---|---|---|
| `entity_type` | `setting` / `plan` / `email_template` | 可翻译实体类型 |
| `entity_id` | setting 的 key（如 `siteName`）、plan/email_template 的数值主键、模板 code 在后台行中只作显示 | 必须指向已存在的实体 |
| `field` | setting: `value`；plan: `name` / `description` / `features`；email_template: `subject` / `body` | 见 `TRANSLATABLE` 注册表 |
| `locale` | 已启用的语言 code | 未启用或非法 locale 会报错 |
| `value` | 文本 / HTML / 列表 | 详见下方编码规则 |

- 编码规则：
  - 含逗号、双引号、换行的字段必须用双引号包裹，内部双引号写成 `""`（导出已按标准转义）；
  - `features` 列表值导出为 JSON 数组字符串（如 `["功能一","功能二"]`）；导入也接受换行分隔的纯文本（每一非空行一项）；
  - `email_template.body` 为 HTML 字符串；
  - `value` 为空字符串（`""` 或空字段）表示**删除**该条翻译，回退默认语言。
- 校验失败会列出具体行与原因（缺列、实体不存在、字段不可翻译、locale 未启用、超长等），错误行不会写入。
- 同一批次重复行以最后一行为准；未变化的行预览显示 `unchanged`，导入时不写库。

### 3.2 JSON

导入同时接受 JSON 数组（与导出 `format=json` 一致）：

```json
[
  { "entity_type": "setting", "entity_id": "siteName", "field": "value", "locale": "ja", "value": "AI API 価格" },
  { "entity_type": "plan", "entity_id": "1", "field": "features", "locale": "ja", "value": ["機能一", "機能二"] }
]
```

列表字段在 JSON 中可直接用数组。

### 3.3 导出接口

`GET /admin/translations/export?format=csv|json[&entityType=setting|plan|email_template][&locale=<code>]`

- 仅管理员可访问（无会话时 middleware 重定向 `/sign-in`，非管理员返回 403）；
- 响应带 `Content-Disposition: attachment` 与 `cache-control: no-store`，文件名 `translations-YYYY-MM-DD.csv|json`。

## 4. 界面字典规范（`lib/locales`）

- `en.json` 是唯一基线；键按命名空间分组（`nav.*`、`workbench.*`、`adminSettings.*`、`adminI18n.*` 等）。
- 代码里通过 `t('namespace.key')` 或服务端 `getServerT()` 取词；动态模板键（如 `` t(`workbench.${key}`) ``）的静态前缀也纳入治理扫描。
- 其它语言文件：键必须属于 `en.json` 的键集合；缺失允许（回退英文），不得新增未知键。
- 新增界面文案时：先加 `en.json` 与 `zh.json`，其余语言可后续在翻译 CSV/工具中补齐；不要写死可见文案（用字典键）。
- 后台/前台日期数字等格式仍按现有组件约定，不在此文档范围。

## 5. SEO 约定

- 默认语言无前缀；其它语言强制 `/<code>/...` 前缀。`canonical` 指向当前语言 URL。
- 所有公开页面通过 `lib/i18n-seo.ts` 的 `buildLocalizedAlternates(path)` 生成 `alternates`：每个启用语言一条 `hreflang` + `x-default` 指向默认语言 URL。
- `hreflang` 别名：`en → en`、`zh → zh-CN`，其它 code 原样（见 `hreflangFor`）。
- 根 URL 归一化为无尾斜杠（页面 canonical / `hreflang` / sitemap `<loc>` 保持一致）。
- `sitemap.xml` 仅包含启用语言与公开且已核实的供应商/模型，每条 URL 带完整 `alternates.languages`。

## 6. 缓存与失效

| 对象 | 缓存 | 失效 |
|---|---|---|
| `locales` 表 | 进程内 60s；DB 异常时回退内置 `en/zh`（10s） | 后台保存语言时 `invalidateLocaleCache()` 立即失效当前进程；多实例最多延迟 60s |
| 界面字典 | 静态 import（en/zh）+ `lib/locales/<code>.json` 按 mtime 进程内缓存 | 文件更新后下次读取自动生效 |
| 内容翻译 | 每次请求按当前语言查询，单请求内 `cache()` 去重、列表批量 `IN` 查询 | 后台保存 / CSV 导入后 `revalidatePath` 相关页面与 `/admin/translations` |

## 7. 检查脚本

在项目根目录（服务运行且 `.env` 可用）执行：

| 脚本 | 覆盖 |
|---|---|
| `node lib/intelligence/i18n.check.mjs` | 语言注册表、按启用语言的路由渲染、后台 `admin_locale`、用户语言偏好、sitemap/alternates、字典基线（未知键失败/缺失报告）、代码引用键 vs `en.json`（缺失失败、未使用报告）、按启用语言覆盖率、lookup 回退、客户端仅当前语言字典与静态 chunk 无字典值 |
| `node lib/intelligence/translation.check.mjs` | 覆盖度/CSV 纯函数、后台表单 payload 解析、`locales` 增删改与回退链、翻译读写/空值删除、批量读取、后台页面与导入导出 API 鉴权 |
| `node lib/intelligence/ui-workbench.check.mjs` | 每个启用语言 × 全部公开页面（含 `/pricing`）的 200/canonical 精确匹配/`hreflang` 全套 + `x-default`/切换器/布局/数据，非默认语言套餐翻译，字典基线 |
| `node lib/intelligence/i18n-drill.check.mjs` | 新增语言 `ja` 全流程演练（零代码改动：注册启用 → 临时字典文件 → 翻译内容 → 前台/后台/sitemap/hreflang 断言 → 清理并验证停用后隐藏），会等待语言缓存 TTL，约 1–2 分钟 |
| `node lib/email/email.check.mjs` | 邮件模板多语言读取与真实/模拟发送链路（需 Resend 配置） |

构建校验：`node node_modules/typescript/bin/tsc --noEmit`、`node node_modules/next/dist/bin/next build`。

## 8. 已知限制

- 多实例部署时 `locales` 缓存失效为单进程通知，跨实例最多 60 秒延迟；需要即时生效可后续接入 Redis pub/sub 或缩短 TTL。
- 界面字典仍以文件形式版本化，不支持后台在线编辑；如需在线改 UI 文案可后续在 `translations` 中增加 UI 覆盖实体。
- 运营自由文本（如 `ai_price_versions.changeReason`、价格备注）默认保留英文原文，未纳入 `translations`；如需翻译可新增实体类型与字段注册。
- `lib/locales/*.json` 需要随部署产物一起存在；纯 serverless 打包如裁剪了文件系统，需显式包含该目录。
