# 多语言架构改造方案（Multilingual Architecture Plan）

> 状态：Phase A–D 已实施；运维手册见 [I18N_OPERATIONS.md](./I18N_OPERATIONS.md)。
> 目标：把语言从"编译期的中英二元常量"升级为"运行时可控的多语言体系"，让新增语言、启停语言、编辑各语言内容不再需要改业务代码或做数据库迁移。

---

## 1. 现状逻辑梳理（基于代码实查）

### 1.1 语言识别与路由链路

```
浏览器 /zh/models
  → middleware.ts:17-23   解析首段是否 isLocale()，非默认语言剥离前缀
  → middleware.ts:41-48   rewrite 到内部 /models，同时注入 x-locale / x-pathname
  → lib/i18n-server.ts:15 getServerLocale() 读 header 得到 locale
  → app/layout.tsx        <html lang>、generateMetadata() 本地化、公告栏
  → components/locale-provider.tsx  客户端 useI18n()，切换语言用 window.location.assign 全文档导航
```

- 默认语言 `en` 无前缀；其他语言强制 `/<code>` 前缀。
- `localizedPath()` 对 `/api`、`/admin` 不做本地化（`lib/i18n.ts:47-63`）。
- 登录后的会员中心沿用 `/<code>/dashboard/...`；管理后台固定无前缀。

### 1.2 静态 UI 文案链路

- 字典文件：`lib/locales/en.json`、`lib/locales/zh.json`。
  - 29 个顶级命名空间、748 个叶子键，每份约 34 KB。
  - `Dict = typeof en`，`zh` 强转成 `Dict`，缺键在编译期不报错、运行时返回原始 key。
- `lib/i18n.ts`：
  - `export type Locale = 'en' | 'zh'`（第 4 行，**编译期字面量联合**）。
  - `LOCALES`、`LOCALE_LABELS`、`DICTS` 静态登记（第 8–12、27 行）。
  - `translate()`（第 65–74 行）只查当前语言字典，**缺失时直接返回 key，没有回退到默认语言**。
  - `CURRENT_LOCALE`（第 20–21 行）由 `NEXT_PUBLIC_APP_LOCALE` 推导；当前 `.env` 为 `zh`。
  - `DICTS` 静态 `import` 两份 JSON，而 `lib/i18n.ts` 被客户端 `locale-provider.tsx` 引用，**所有语言字典都会进入每个页面的客户端 bundle**。
- 管理后台：所有后台页面用同步 `t(key)`（第 77–79 行）取 `CURRENT_LOCALE`，即：
  - 后台只有一种语言，且由 `.env` 决定；`NEXT_PUBLIC_` 变量在构建期内联，**改后台语言要重新构建**；
  - 后台没有语言切换、无法预览另一种语言的内容。

### 1.3 数据库动态内容链路（列式双语）

| 内容 | 存储位置 | 读写代码 |
|---|---|---|
| 站点设置（站名、公告、首页标题/关键词/描述） | `settings` 表 key/value：`siteName` + `siteNameZh`、`homeTitle` + `homeTitleZh` 等 5 对 | `lib/settings.ts:5-55`、`lib/i18n.ts:119-138` |
| 订阅套餐（名称、描述、功能列表） | `plans` 表列：`name_zh`、`description_zh`、`features_zh` | `lib/db/schema.ts:83-95`、`lib/i18n.ts:157-181` |
| 邮件模板（主题、正文 HTML） | `email_templates` 表列：`subject_zh`、`body_zh`（英文列为 `subject_en`/`body_en`） | `lib/db/schema.ts:117-118`、`lib/email/service.ts:125-135`、`lib/email/templates.ts` |

读取逻辑全部是 `locale === 'zh' ? A : B`：

- `localizeSettings()`（`lib/i18n.ts:123`：`const zh = locale === 'zh'`）
- `localizePlan()`（`lib/i18n.ts:162`：`if (locale !== 'zh') return ...`）
- `sendTemplateEmail()`（`lib/email/service.ts:125,133-135`）
- `wrapEmailHtml()` 页脚（`lib/email/templates.ts:152`）
- `app/sitemap.ts:47-66` 硬编码生成 `en`、`zh-CN` 两条 URL 与 `alternates.languages`
- `app/(admin)/admin/email-actions.ts:47` `z.enum(['en', 'zh'])`

另有一处硬编码翻译表：`PLAN_TEXT_ZH`（`lib/i18n.ts:83-97`，把 seed 套餐文案按字符串映射成中文），是列式双语之外的第三套翻译来源，容易与新数据漂移。

### 1.4 后台编辑链路（"不方便"的直接原因）

- `app/(admin)/admin/settings/settings-form.tsx`：5 组 `EN` / `中文` 输入框平铺在同一个表单。
- `app/(admin)/admin/plans/plan-form.tsx`：3 组 `(EN)` / `(中文)` 输入框平铺。
- `components/intelligence/email-admin-forms.tsx`：English 区块 + Chinese 区块硬编码。
- `app/(admin)/admin/actions.ts:22-33,235-244`、`app/(admin)/admin/email-actions.ts:11-23`：Zod schema 为每种语言写死字段名。
- 后台没有"哪些语言缺翻译"的视图、没有覆盖率统计、没有从默认语言复制、没有批量导入/导出。
- 后台界面本身不能切换语言（见 1.2）。

### 1.5 用户与通知链路

- `users` 表没有语言偏好字段。
- `notifyUser(userId, code, variables, locale = 'en')`（`lib/email/service.ts:234-238`）由调用方在请求上下文里手工传 `await getServerLocale()`（`app/(login)/actions.ts:237,311,400,458`、`lib/auth/oauth.ts:322`、`lib/payments/stripe.ts`）。
- Stripe Webhook 触发的通知没有浏览器请求上下文，只能落到默认值。
- 邮件模板的"某语言"判断同样是二元分支。

### 1.6 绕过字典的硬编码文案（多语言下会露出英文）

- `components/ui-workbench/primitives.tsx:380` `'verified price version'`、`:387` `title="Model detail"`、`:489` `` `Model #${p.modelId}` ``
- `components/public/price-table.tsx:156`、`components/ui-workbench/change-infinite-list.tsx:122` 的 `Model #`
- `app/(dashboard)/page.tsx:67,76,97` 的 `Model #` 与 `'verified price version'`

### 1.7 关键结论：根因

1. **语言是编译期常量**（`Locale` 联合类型、静态字典、`NEXT_PUBLIC_APP_LOCALE`），不是运行时数据 → 加语言要改多个文件并重新构建。
2. **翻译被建模成"列"**（`*Zh` / `*_zh`）→ 每加一种语言就要 DDL + schema + Zod + 表单 + 读取分支；语言数与改造成本线性增长。
3. **缺少语言注册表**：启用/停用语言、默认语言、回退链、显示名、排序、文字方向都没有地方配置。
4. **翻译编辑割裂**：UI 字典在 JSON、套餐/设置/邮件在 DB 列、seed 翻译在代码常量；后台表单按语言平铺且后台自身固定单语言。
5. **没有缺失回退与治理**：`translate()` 缺键直接显示 key；`zh.json` 强转类型；`sitemap`、路由、邮件、用户偏好、测试脚本都写死 en/zh。

---

## 2. 目标架构

核心原则：

> **语言是一等运行时数据；内容与语言解耦；翻译是一等记录。**

分四层，各层职责单一：

```
┌─────────────────────────────────────────────────────────────┐
│ L1 语言注册表 (locales 表 + 缓存)                               │
│    code / label / native_label / dir / enabled / is_default  │
│    / sort_order / fallback_code                              │
├─────────────────────────────────────────────────────────────┤
│ L2 界面静态文案 (lib/locales/<code>.json + 回退链)              │
│    en 为基线；其它语言 Partial；按当前语言下发客户端            │
├─────────────────────────────────────────────────────────────┤
│ L3 动态内容翻译 (translations 表，多态 EAV)                     │
│    entity_type + entity_id + field + locale + value(jsonb)   │
│    原实体英文列保留为"源文案"与兜底                              │
├─────────────────────────────────────────────────────────────┤
│ L4 消费端                                                     │
│    路由/SEO/语言切换/后台语言/邮件/用户偏好/后台翻译中心         │
│    全部从 L1 的启用语言列表推导，不写死 en/zh                    │
└─────────────────────────────────────────────────────────────┘
```

### 2.1 L1：语言注册表

**建议存数据库 `locales` 表**，并内置 seed（`en`、`zh`）。这样"启用/停用/新增语言"是后台操作，不用发版、不用迁移、不用改代码；对多实例部署用短 TTL 缓存，后台保存时主动失效本进程缓存。

```sql
CREATE TABLE locales (
  code          varchar(16) PRIMARY KEY,        -- 'en' | 'zh' | 'ja' | 'pt-BR' ...
  label         varchar(64) NOT NULL,           -- 后台/切换器显示的本地名称? 用 native_label 更准确
  native_label  varchar(64) NOT NULL,           -- 中文、日本語、English
  direction     varchar(3)  NOT NULL DEFAULT 'ltr',
  enabled       boolean     NOT NULL DEFAULT true,
  is_default    boolean     NOT NULL DEFAULT false,
  fallback_code varchar(16) REFERENCES locales(code),
  sort_order    integer     NOT NULL DEFAULT 0,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX locales_single_default ON locales (is_default) WHERE is_default;
```

- `code` 约束：`^[a-z]{2,3}(-[A-Za-z0-9]{2,8})?$`，并保留前缀黑名单（`admin`、`api`、`_next`、`models` 等现有路由首段），避免与业务路由冲突。
- 读取 API（`lib/i18n/locales.ts`，server-only）：
  - `getEnabledLocales()`：进程内缓存 60s + 保存时失效，冷启动/异常回退到内置 `['en','zh']`。
  - `getDefaultLocale()`、`isEnabledLocale(code)`、`getFallbackChain(locale)`（`locale → fallback_code → default → 内置 en`）。
  - `Locale` 类型改为 `string`（或 `KnownLocale = keyof typeof MESSAGE_LOADERS` 仅用于字典文件类型约束），不再用字面量联合。
- middleware 仍运行在 Node runtime（`middleware.ts:82`），可调用 `getEnabledLocales()`；`x-locale` 注入启用语言，否则回退默认语言。
- 后台 `/admin/languages`：列表 + 新增 + 启停 + 设默认 + 排序 / 回退语言 / 文字方向；停用不删数据，只是从切换器、sitemap、`localizedPath` 及内容语言页签中隐藏。

### 2.2 L2：界面静态文案

- 目录保持 `lib/locales/<code>.json`（版本化、可 review、可用 TMS/LLM 批量翻译）。
- 类型：`Dict = typeof en`；其它语言用 `DeepPartial<Dict>`，不再强转。
- 新增 `lib/i18n/messages.ts`（server-only 动态加载器），**按需加载当前语言**：
  ```ts
  const LOADERS: Record<string, () => Promise<PartialDict>> = {
    en: () => import('./locales/en.json').then(m => m.default),
    zh: () => import('./locales/zh.json').then(m => m.default)
  };
  export async function loadMessages(locale: string) {
    // locale 不存在 → 返回 {}；加载失败 → 返回 {}
  }
  ```
  - `translateWith(messages, fallbackMessages[], key, fallback)` 回退链：当前语言 → `fallback_code` → 默认语言 → `fallback` 参数 → key；开发环境对缺失键 `console.warn`。
  - 根布局 `app/layout.tsx` 把**当前语言的 messages** 作为 prop 传给 `LocaleProvider`（服务端加载，避免把全部语言打进客户端 bundle）；`useI18n().t` 改为查 provider 内的 messages。
  - 服务端组件继续用 `getServerT()`，实现改为基于 `loadMessages(locale)`（带 React `cache()` 去重）。
- 添加新语言的字典：新建 `lib/locales/ja.json` 并登记到 `LOADERS`；未翻译的键自动回退英文，不再出现裸 key。
- **后台界面语言**：
  - `/admin` 不再固定 `CURRENT_LOCALE`；`getServerLocale()` 对 `/admin` 读取 cookie `admin_locale`（无效则默认语言）并兜底。
  - 管理后台布局包裹 `LocaleProvider` 与 `LocaleSwitcher`（切换写 cookie，不跳 URL），后台提示、按钮、表单标签随语言切换即时生效。
  - 移除对 `NEXT_PUBLIC_APP_LOCALE` 的依赖（保留为首次默认值的兼容兜底），后台现有同步 `t()` 保留为兼容层，逐步替换为 `getServerT()` / `useI18n()`。
- 清理 1.6 的硬编码文案：`Model #` → `t('publicTable.modelFallback', { id })` 或 `formatModelFallback`；`verified price version` → 字典键；`Model detail` → `workbench.modelDetail` 等。

### 2.3 L3：动态内容翻译表

所有需要按语言展示的数据库内容统一进 `translations`，任意新增语言**零 DDL**：

```sql
CREATE TABLE translations (
  id          serial PRIMARY KEY,
  entity_type varchar(64)  NOT NULL,   -- 'setting' | 'plan' | 'email_template' | 未来 'provider' | 'model' | 'price_version'
  entity_id   varchar(128) NOT NULL,   -- 数值主键的字符串形式，或 setting 的 key（'siteName'）
  field       varchar(64)  NOT NULL,   -- 'name' | 'description' | 'features' | 'subject' | 'body' | 'value'
  locale      varchar(16)  NOT NULL REFERENCES locales(code) ON DELETE CASCADE,
  value       jsonb        NOT NULL,   -- 文本用 JSON string，列表用 JSON array，HTML 用 string
  updated_at  timestamptz  NOT NULL DEFAULT now(),
  updated_by  integer      REFERENCES users(id),
  CONSTRAINT translations_unique UNIQUE (entity_type, entity_id, field, locale)
);
CREATE INDEX translations_lookup_idx  ON translations (entity_type, entity_id);
CREATE INDEX translations_locale_idx  ON translations (entity_type, locale);
```

- **英文源文案**继续留在原表的英文列（`plans.name/description/features`、`email_templates.subject_en/body_en`、`settings` 的英文 key）。它们是"源语言/兜底"，Stripe 同步与搜索都继续用它们。
- `settings` 也纳入 `translations`：`entity_type='setting'`、`entity_id=<key>`、`field='value'`。迁移时把现有 `*Zh` 的 settings 行转成 translation 行，然后删除这些 `*Zh` key。
- 实体注册表 `lib/i18n/entities.ts` 声明可翻译实体与字段形状，供读取 helper、后台编辑器、覆盖率统计、CSV 导入导出共用：
  ```ts
  export const TRANSLATABLE = {
    setting:        { fields: { value: 'text' } },
    plan:           { fields: { name: 'text', description: 'text', features: 'list' } },
    email_template: { fields: { subject: 'text', body: 'html' } }
    // 未来：provider: { description: 'text', ... }, model: { notes: 'text' }, price_version: { changeReason: 'text' }
  } as const;
  ```
- 读取 helper（`lib/i18n/translations.ts`，server-only，单请求内用 React `cache()` 去重）：
  ```ts
  // 一次查询批量取，避免 N+1
  loadTranslations({ entityType, entityIds?, fields?, locale }): Promise<Map<`${entityId}.${field}`, unknown>>
  // 单值回退：translation → 默认语言 translation → 英文源值
  translateEntityValue(translations, entityType, entityId, field, locale, sourceValue)
  ```
  批量列表页（未来模型/供应商）用 `entity_type='model' AND entity_id IN (...)` 一次取。
- 现有读取改造：
  - `localizeSettings(settings, locale)` → `getLocalizedSettings(locale)`（内部合并 setting translations；仍返回同一形状，调用方零改动）。
  - `localizePlan(plan, locale)` → 读 `translations('plan', plan.id)`，回退英文列；**删除 `PLAN_TEXT_ZH` 与 `localizePlanText()`**（seed 脚本直接写入翻译行）。
  - `sendTemplateEmail()` → 读 `translations('email_template', template.id, 'subject'|'body')`，回退模板英文列 → 内置默认模板英文；`wrapEmailHtml()` 页脚走字典键 `email.footer`。
  - 内置默认模板（`lib/email/templates.ts`）改为只保留英文；中文等翻译在 seed 时写入 `translations`（保持现有 9 个模板中文文案不丢）。

### 2.4 L4：消费端全部"按启用语言集合推导"

| 消费端 | 现状 | 目标 |
|---|---|---|
| `middleware.ts` | `isLocale()` 查 `LOCALES` 常量 | 查 `getEnabledLocales()`（缓存），注入 `x-locale` |
| `components/locale-switcher.tsx` | 遍历 `LOCALES` + `LOCALE_LABELS` | 遍历服务端传入的启用语言列表（`native_label`） |
| `app/layout.tsx` | `<html lang>`、metadata 本地化 | 增加 `dir`；`generateMetadata` 用本地化设置与回退 |
| 页面 metadata | 部分页面写死英文 `title` / canonical | 统一走字典 + 本地化 canonical + `alternates.languages` |
| `app/sitemap.ts` | 硬编码 en + zh | `enabledLocales × paths`，`alternates.languages` 按语言 code 生成并加 `x-default` |
| `lib/i18n.ts` `localizedPath` | 用 `Locale` 联合 | 接受任意启用语言 code；保留 `/api`、`/admin` 例外 |
| 用户偏好 | 无 | `users.locale`（可空）；登录/注册时写浏览器语言；`LocaleSwitcher` 对已登录用户顺带更新 |
| 邮件通知 | 调用方手工传请求 locale | `resolveRecipientLocale(explicit, user)`: 显式参数 → `user.locale` → 默认语言；Webhook 无请求上下文也能正确取用户偏好 |
| Stripe checkout | 请求 locale 拼 `cancel_url` | 保持，使用 `localizedPath('/pricing', locale)` 即可 |
| 后台 | 固定 `NEXT_PUBLIC_APP_LOCALE` | `admin_locale` cookie + `LocaleProvider` + 切换器 |
| 校验/测试脚本 | `ui-workbench.check.mjs` 写死 10 页 × en/zh | 遍历启用语言；i18n 校验脚本按语言报告缺失 |

### 2.5 后台多语言编辑体验（核心痛点）

1. **统一 `LocaleTabs` 组件**（`components/i18n/locale-tabs.tsx`）：
   - 由启用语言列表驱动；每个 tab 对应一个语言，tab 上显示该语言该实体的完成度（完整/部分/缺失）。
   - 字段与校验不变，只是按语言分组；支持 `direction='rtl'` 的输入方向。
   - 提供"从默认语言复制"按钮；默认语言 tab 是源文案（只读或可编辑源字段）。
   - 保存时一次提交所有语言；Server Action 在一个事务里 upsert `translations` 行（空值删除或保留空串并按"缺失"处理）。
2. **改造三个现有表单**：
   - 设置页：5 个字段按语言 tab 展示（EN 为源，其余语言一个 tab）；提示"留空回退默认语言"。
   - 套餐表单：名称 / 描述 / 功能列表按语言 tab。
   - 邮件模板：主题 / 正文按语言 tab，加 HTML 预览；测试发送的语言下拉来自启用语言。
   - Zod schema 从写死 `*En`/`*Zh` 改为按启用语言动态生成（`z.object({ fields..., translations: z.record(localeCode, ...) })`）。
3. **翻译中心 `/admin/translations`**：
   - 矩阵视图：行 = 实体（setting 项 / 套餐 / 邮件模板 / 未来实体），列 = 启用语言，单元格显示覆盖状态（✓ / 部分 / 缺失）。
   - 筛选：实体类型、语言、仅看缺失。
   - 点行打开 `AdminDialog`（沿用现有弹框模式）：语言 tab + 字段编辑 + 复制源文案。
   - **批量导入/导出**：CSV/JSON 格式 `entity_type,entity_id,field,locale,value`；导入时校验 locale 已启用、按实体预览新增/更新数量、事务 upsert。新增语言时可直接把 CSV 交给翻译人员或翻译工具，导回即完成——这是"扩语言快"的关键。
   - 覆盖率汇总：如"日本語：内容 42%，UI 字典 100%"。
4. **语言管理 `/admin/languages`**：新增/启停/默认/回退/排序/方向；开启某语言后：
   - 所有内容表单自动出现该语言 tab；
   - 翻译中心出现该语言列与缺失列表；
   - 前端切换器、`/ja/...` 路由、sitemap 自动出现该语言（无需发版、无需迁移）。
5. **翻译优先级**：内容读取统一 `当前语言 → 回退语言 → 默认语言 → 英文源文案`；后台展示缺口，但前端永不显示空白。

### 2.6 性能与缓存

- 语言列表：进程内 60s 缓存 + 后台保存后本进程立即失效；冷启动/DB 异常回退内置 `['en','zh']`。多实例最多延迟一个 TTL（可接受，文档注明；后续可加 Redis pub/sub）。
- 字典：服务端按当前语言动态加载（`cache()` 去重），只把当前语言 messages 传给客户端 → 不再随语言数线性膨胀客户端 bundle。
- 翻译读取：单请求内 `cache()` 去重 + 列表批量 `IN` 查询，避免 N+1。
- `translations` 不在每次列表页加载全部语言，只查当前语言（回退时最多再查默认语言一次）。

### 2.7 数据迁移与兼容

1. `0009_locales.sql`：建 `locales` 表，seed `en`（默认）、`zh`；建 `translations` 表与索引；`users` 加 `locale varchar(16)` 可空。
2. `0010_backfill_translations.sql`：
   - `settings` 中 `siteNameZh`、`announcementZh`、`homeTitleZh`、`homeKeywordsZh`、`homeDescriptionZh` → `translations(entity_type='setting', entity_id=<去掉 Zh 的 key>, field='value', locale='zh')`，随后删除这些 key。
   - `plans.name_zh/description_zh/features_zh` → `translations(entity_type='plan', entity_id=plans.id, field='name'|'description'|'features', locale='zh')`（`features_zh` 以 JSON array 存）。
   - `email_templates.subject_zh/body_zh` → `translations(entity_type='email_template', entity_id=<template.id>, field='subject'|'body', locale='zh')`。
3. 代码切换：
   - 新增翻译 helper 与后台编辑器；读取路径切到 `translations`，与旧 `*_zh` 列双读比对一个验证周期（feature flag 或在测试里比对）。
   - 删除 `PLAN_TEXT_ZH` / `localizePlanText()`；seed 数据改为写翻译行；`lib/email/templates.ts` 只保留英文 + seed 翻译。
4. `0011_drop_legacy_locale_columns.sql`：确认数据一致后删除 `plans.name_zh/description_zh/features_zh`、`email_templates.subject_zh/body_zh`。
5. 回滚策略：迁移分步独立提交；`0010` 只新增不删除旧列；读取切换通过代码回滚即可退回旧路径，直到 `0011` 才删列。

### 2.8 SEO 与路由

- `<html lang={locale} dir={direction}>`。
- 每个页面 metadata 的 canonical 用 `localizedPath(pathname, locale)` 生成；`alternates.languages` 列出全部启用语言 + `x-default` 指向默认语言。
- `sitemap.ts` 只包含启用的语言与公开且已核实的供应商/模型；每条 URL 带 `alternates.languages`。
- `/admin`、`/api` 永不带语言前缀；语言 code 校验 + 保留前缀黑名单，避免 `/ja/models` 与未来业务路由冲突。
- 语言切换继续用 `window.location.assign`（保留已修复的 RSC 缓存问题）；切换时同步写 cookie 便于根布局快速取语言与 SEO 首屏，但不把 URL 改成 cookie 驱动。

### 2.9 治理与测试

- 新增 `lib/i18n/i18n.check.mjs`：
  - `en.json` 与实际代码引用的键一致性（缺失/未使用报告）；
  - 每个启用语言相对 `en.json` 的缺失键清单（允许部分翻译，但报告数量）；
  - `translate()` 回退行为断言。
- 新增 `lib/i18n/translation.check.mjs`：
  - 任意新增测试语言（如 `ja`）在 `locales` 表注册后，`loadTranslations` / `getEnabledLocales` / 回退链正常；
  - 保存/读取/删除翻译；覆盖率查询；CSV 导出导入往返一致；
  - 停用语言后路由与 sitemap 隐藏、内容读取回退。
- 更新 `lib/intelligence/ui-workbench.check.mjs`：语言列表不再写死 `['en','zh']`，改为从启用语言读取；页数 × 语言数动态断言；补充 `alternates`/hreflang 断言。
- 更新 `lib/email/email.check.mjs`：模板多语言来自 translations；收件人语言解析（显式 → 用户偏好 → 默认）。
- 手工/自动化验收：在后台新增一门测试语言，不改任何代码，完成：路由可访问、UI 回退英文、内容按填写展示、切换器出现、sitemap 含该语言、邮件按该语言模板发送。

---

## 3. 分阶段实施计划

> 遵循项目约定：每阶段完成后停止等待审核，不自动进入下一阶段。

### Phase A：语言基础设施去二元化（不改内容存储）
- 内容：`locales` 表与缓存、`Locale` 类型去字面量、字典按语言下发与回退链、middleware/切换器/sitemap/metadata/dir、后台语言切换与 `admin_locale` cookie、`users.locale`、邮件收件人语言解析、清理硬编码文案。
- 兼容：现有 `*_zh` 列、`localizeSettings/localizePlan/localizePlanText` 保持行为不变（仅在多语言分支上泛化）。
- 验收：en/zh 现有 38 项检查全过；注册测试语言 `ja` 后 `/ja` 全部页面 200、回退英文、切换器出现、sitemap 含 `ja`；`tsc`、`build` 通过。
- 风险：middleware 读语言缓存的冷启动与多实例失效延迟。

### Phase B：动态内容翻译统一（translations 表 + 迁移回填）
- 内容：建表、回填、helper、`getLocalizedSettings`/`localizePlan`/邮件模板读取切换、seed 改写、删除 `PLAN_TEXT_ZH` 与旧列。
- 验收：现有 en/zh 内容与页面与改造前逐项一致；新增语言无需 DDL 即可读取；旧 `*_zh` 列已安全删除；数据比对通过。
- 风险：回填遗漏、删除旧列前的双读验证。

### Phase C：后台多语言编辑体验
- 内容：后台语言切换、`LocaleTabs`、设置/套餐/邮件表单改造、`/admin/translations` 翻译中心（矩阵、缺失筛选、弹框编辑、复制源文案、CSV 导入导出、覆盖率）、`/admin/languages` 语言管理。
- 验收：后台新增并启用语言 → 表单自动出现该语言 tab → CSV 导入翻译 → 前端页面显示该语言；停用语言后前台/切换器/sitemap 自动隐藏；后台语言可即时切换。
- 风险：大量后台页面现有 `t()` 需迁移到动态语言；表单提交 payload 结构变化需同步测试。

### Phase D：治理、性能与文档
- 内容：i18n/translation 校验脚本、全语言测试矩阵、字典按语言拆分验证、hreflang/x-default 完整化、README/运维文档（新增语言操作手册、翻译 CSV 规范）。
- 验收：CI/检查脚本通过；新增语言全流程演练无代码改动；客户端仅加载当前语言字典。

---

## 4. 需要确认的决策点

1. **语言清单来源**：推荐 DB `locales` 表（后台启停/新增，无需发版）；备选是代码配置文件（发版 + review，但实现更简单）。本方案按 DB 表设计。
2. **界面静态字典**：推荐继续用文件 `lib/locales/<code>.json`（可版本化/可交给翻译工具），未翻译自动回退英文；是否需要后续把 UI 文案也做成后台可编辑覆盖，请确认（默认不做，内容翻译已全部后台化）。
3. **动态内容存储**：推荐通用 `translations` 多态表（含 settings），统一读取/编辑/覆盖率/导入导出；备选是每实体 `translations jsonb` 列。
4. **是否需要翻译审核状态**：如"待翻译/已翻译/已校对"，本方案默认只做覆盖标记与回退；如需要可加 `status` 字段（不进本期）。
5. **运营类自由文本是否纳入翻译**：目前 `ai_price_versions.changeReason`、价格备注等是英文自由文本。是否纳入 `translations`（实体 `price_version` 字段 `changeReason`）请确认；默认先翻译页面标签，源备注保留原文。
6. **默认语言 URL 策略**：保持"默认语言无前缀、其它语言 `/<code>`"，并补 hreflang/x-default；确认无异议。

---

## 5. 参考文件索引

- `lib/i18n.ts`、`lib/i18n-server.ts`、`middleware.ts`
- `components/locale-provider.tsx`、`components/locale-switcher.tsx`
- `lib/settings.ts`、`app/layout.tsx`、`app/sitemap.ts`
- `lib/db/schema.ts`、`lib/db/migrations/0008_multilingual_plans.sql`
- `app/(admin)/admin/actions.ts`、`settings-form.tsx`、`plan-form.tsx`、`email-actions.ts`、`components/intelligence/email-admin-forms.tsx`
- `lib/email/service.ts`、`lib/email/templates.ts`
- `components/ui-workbench/primitives.tsx`、`components/public/price-table.tsx`、`components/ui-workbench/change-infinite-list.tsx`
- `lib/intelligence/ui-workbench.check.mjs`、`lib/email/email.check.mjs`
