export type EmailTemplateTranslation = {
  subject?: string;
  body?: string;
};

// 内置邮件模板的多语言默认文案（seed 时写入 translations 表）。
// 英文源文案在 lib/email/templates.ts；新增语言只需在此追加 locale key 并在 seed 时落库。
export const EMAIL_TEMPLATE_TRANSLATIONS: Record<
  string,
  Record<string, EmailTemplateTranslation>
> = {
  welcome: {
    zh: {
      subject: '欢迎加入 {{appName}}',
      body: '<p>你好 {{userName}}，</p><p>你的 {{appName}} 账号（{{userEmail}}）已创建成功。现在可以浏览已核实的 AI API 定价、对比模型并估算成本。</p><p><a href="{{dashboardUrl}}">进入会员中心</a> · <a href="{{pricingUrl}}">查看套餐</a></p>'
    }
  },
  team_invitation: {
    zh: {
      subject: '{{inviterName}} 邀请你加入 {{appName}} 的 {{teamName}}',
      body: '<p>你好，</p><p><strong>{{inviterName}}</strong> 邀请你以 <strong>{{role}}</strong> 身份加入 {{appName}} 的 <strong>{{teamName}}</strong> 团队。</p><p><a href="{{inviteUrl}}">接受邀请并创建账号</a></p><p>已有账号？请使用受邀邮箱<a href="{{signInUrl}}">登录</a>。</p>'
    }
  },
  password_changed: {
    zh: {
      subject: '你的 {{appName}} 密码已修改',
      body: '<p>你好 {{userName}}，</p><p>你的 {{appName}} 账号密码已成功修改。如果这不是你本人操作，请立即重置密码并联系支持人员。</p><p><a href="{{loginUrl}}">登录</a> · <a href="{{dashboardUrl}}">账号设置</a></p>'
    }
  },
  account_updated: {
    zh: {
      subject: '你的 {{appName}} 账号资料已更新',
      body: '<p>你好 {{userName}}，</p><p>你的账号资料已更新为 <strong>{{userEmail}}</strong>。如果这不是你本人操作，请立即联系支持人员。</p><p><a href="{{dashboardUrl}}">查看账号设置</a></p>'
    }
  },
  account_deleted: {
    zh: {
      subject: '你的 {{appName}} 账号已注销',
      body: '<p>你好 {{userName}}，</p><p>你的 {{appName}} 账号已注销并退出登录。感谢曾经使用我们的服务。</p>'
    }
  },
  team_member_removed: {
    zh: {
      subject: '你已被移出 {{appName}} 的 {{teamName}}',
      body: '<p>你好 {{userName}}，</p><p>团队所有者已将你从 {{appName}} 的 <strong>{{teamName}}</strong> 中移除。你可以在会员中心创建或加入其他团队。</p><p><a href="{{dashboardUrl}}">进入会员中心</a></p>'
    }
  },
  subscription_activated: {
    zh: {
      subject: '{{appName}} 订阅已生效：{{planName}}',
      body: '<p>你好 {{userName}}，</p><p>感谢订阅！<strong>{{teamName}}</strong> 现已在 {{appName}} 使用 <strong>{{planName}}</strong> 套餐。</p><p><a href="{{dashboardUrl}}">管理订阅</a> · <a href="{{pricingUrl}}">查看套餐</a></p>'
    }
  },
  subscription_canceled: {
    zh: {
      subject: '你的 {{appName}} 订阅已取消',
      body: '<p>你好 {{userName}}，</p><p><strong>{{teamName}}</strong> 的 <strong>{{planName}}</strong> 订阅已取消，当前不再生效。</p><p><a href="{{pricingUrl}}">查看可用套餐</a></p>'
    }
  },
  subscription_past_due: {
    zh: {
      subject: '需要处理：{{teamName}} 的付款异常',
      body: '<p>你好 {{userName}}，</p><p>我们未能为 <strong>{{teamName}}</strong> 完成订阅续费。请及时更新付款信息，以免影响服务使用。</p><p><a href="{{dashboardUrl}}">管理付款方式</a></p>'
    }
  },
  price_alert: {
    zh: {
      subject: '价格变动提醒：{{modelName}}（{{rateType}}）在 {{appName}} 发生变化',
      body: '<p>你好 {{userName}}，</p><p>你监控的价格发生变化：</p><ul><li><strong>{{modelName}}</strong>（{{providerName}}，{{modelSlug}}）</li><li>计费项：<strong>{{rateType}}</strong></li><li>旧价格：{{oldAmount}}</li><li>新价格：<strong>{{newAmount}} / {{unit}}</strong></li><li>生效日期：{{effectiveFrom}}</li></ul><p><a href="{{sourceUrl}}">官方来源</a> · <a href="{{alertsUrl}}">查看全部提醒</a></p>'
    }
  }
};
