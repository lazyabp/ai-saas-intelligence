import Link from 'next/link';
import {
  Activity,
  ArrowDownRight,
  ArrowRight,
  ArrowUpRight,
  Calculator,
  ExternalLink,
  Layers3,
  ShieldCheck,
  Sparkles,
  Table2,
  TrendingUp
} from 'lucide-react';
import { localizedPath, type Locale } from '@/lib/i18n';
import { CompareToggleButton } from './compare';
import { ProviderLogo } from './provider-logo';

export function Eyebrow({ children }: { children: React.ReactNode }) {
  return <div className="eyebrow"><span className="eyebrow-dot" />{children}</div>;
}

export function PageTitle({
  eyebrow,
  title,
  description,
  action,
  backHref,
  backLabel,
  locale = 'en'
}: {
  eyebrow: string;
  title: string;
  description?: string;
  action?: React.ReactNode;
  backHref?: string;
  backLabel?: string;
  locale?: Locale;
}) {
  return (
    <>
      {(backHref || backLabel) && (
        <div className="breadcrumbs">
          {backHref && backLabel ? <Link href={localizedPath(backHref, locale)}>{backLabel}</Link> : <span>{backLabel}</span>}
          <span>/</span>
          <b>{title}</b>
        </div>
      )}
      <div className="page-title-row">
        <div>
          <Eyebrow>{eyebrow}</Eyebrow>
          <h1>{title}</h1>
          {description && <p>{description}</p>}
        </div>
        {action}
      </div>
    </>
  );
}

export function Note({ text, linkHref, linkLabel, locale = 'en' }: {
  text: string;
  linkHref?: string;
  linkLabel?: string;
  locale?: Locale;
}) {
  return (
    <div className="demo-note">
      <span className="note-icon"><ShieldCheck size={15} /></span>
      <span>{text}</span>
      {linkHref && linkLabel && (
        <Link href={localizedPath(linkHref, locale)}>{linkLabel} <ArrowRight size={13} /></Link>
      )}
    </div>
  );
}

export function Metric({
  label,
  value,
  detail,
  icon: Icon
}: {
  label: string;
  value: string;
  detail: string;
  icon: typeof Layers3;
}) {
  return (
    <div className="metric">
      <div className="metric-top"><span>{label}</span><Icon size={16} /></div>
      <strong>{value}</strong>
      <div className="metric-foot"><span>{detail}</span></div>
    </div>
  );
}

export function SectionHead({
  kicker,
  title,
  description,
  action
}: {
  kicker?: string;
  title: string;
  description?: string;
  action?: React.ReactNode;
}) {
  return (
    <div className="section-head">
      <div>
        {kicker && <span className="section-kicker">{kicker}</span>}
        <h2>{title}</h2>
        {description && <p>{description}</p>}
      </div>
      {action}
    </div>
  );
}

export function TextLink({ href, children, locale = 'en' }: {
  href: string;
  children: React.ReactNode;
  locale?: Locale;
}) {
  return <Link className="text-link" href={localizedPath(href, locale)}>{children} <ArrowRight size={14} /></Link>;
}

export type ProviderCardItem = {
  slug: string;
  name: string;
  initials: string;
  category: string;
  modalities: string[];
  modelCount: number;
  source: string;
  logoUrl?: string | null;
  verified?: boolean;
};

export function ProviderCards({ items, locale = 'en', verifiedLabel, labels }: {
  items: ProviderCardItem[];
  locale?: Locale;
  verifiedLabel?: string;
  labels?: {
    noProvidersTitle?: string;
    noProvidersBody?: string;
    modelCountOne?: string;
    modelCountMany?: string;
  };
}) {
  if (items.length === 0) {
    return <div className="empty-state"><Layers3 size={22} /><strong>{labels?.noProvidersTitle ?? 'No providers found'}</strong><span>{labels?.noProvidersBody ?? 'Adjust the filters and try again.'}</span></div>;
  }
  return (
    <div className="provider-grid">
      {items.map((p, i) => (
        <Link href={localizedPath(`/providers/${p.slug}`, locale)} key={p.slug} className="provider-card">
          <div className="provider-card-top">
            <div className={`initial provider-initial initial-${i % 4}`}>
              {p.initials}
              {p.logoUrl && <ProviderLogo src={p.logoUrl} alt={p.name} />}
            </div>
            <span className="card-arrow"><ArrowUpRight size={15} /></span>
          </div>
          <div className="provider-card-name">
            <h3>{p.name}</h3>
            <span className="provider-category">{p.category}</span>
          </div>
          <p className="provider-modalities">
            {p.modalities.map((m) => <span key={m}>{m}</span>)}
          </p>
          <div className="provider-card-bottom">
            <span>{p.modelCount} {p.modelCount === 1 ? labels?.modelCountOne ?? 'model' : labels?.modelCountMany ?? 'models'}</span>
            <span className="verify"><span className="verify-dot" />{verifiedLabel ?? 'verified'}</span>
          </div>
        </Link>
      ))}
    </div>
  );
}

export type ModelTableItem = {
  slug: string;
  name: string;
  modelId: string;
  providerName: string;
  providerSlug: string;
  input?: string | null;
  output?: string | null;
  currency?: string | null;
  unit?: string | null;
  contextWindow?: number | null;
  status?: string;
  verifiedAt?: string | null;
  sourceUrl?: string | null;
};

export function ModelTable({ items, locale = 'en', compact = false, emptyLabel, compareAction = false, compareLabel, hideSource = false, hideProvider = false, labels }: {
  items: ModelTableItem[];
  locale?: Locale;
  compact?: boolean;
  emptyLabel?: string;
  compareAction?: boolean;
  compareLabel?: string;
  hideSource?: boolean;
  hideProvider?: boolean;
  labels?: {
    model?: string;
    provider?: string;
    input?: string;
    output?: string;
    context?: string;
    verified?: string;
    source?: string;
    compare?: string;
    noMatchingModels?: string;
    adjustSearch?: string;
    officialSourceFor?: string;
  };
}) {
  const l = {
    model: labels?.model ?? 'Model',
    provider: labels?.provider ?? 'Provider',
    input: labels?.input ?? 'Input',
    output: labels?.output ?? 'Output',
    context: labels?.context ?? 'Context',
    verified: labels?.verified ?? 'Verified',
    source: labels?.source ?? 'Source',
    compare: labels?.compare ?? 'Compare',
    noMatchingModels: labels?.noMatchingModels ?? 'No matching models',
    adjustSearch: labels?.adjustSearch ?? 'Try adjusting the search or filters.',
    officialSourceFor: labels?.officialSourceFor ?? 'Official source for {name}'
  };
  return (
    <div className="table-wrap">
      <table className="data-table">
        <thead>
          <tr>
            <th>{l.model}</th>
            {!hideProvider && <th>{l.provider}</th>}
            <th>{l.input}</th>
            <th>{l.output}</th>
            {!compact && <><th>{l.context}</th><th>{l.verified}</th>{!hideSource && <th>{l.source}</th>}</>}
            {compareAction && <th>{compareLabel ?? l.compare}</th>}
          </tr>
        </thead>
        <tbody>
          {items.map((m) => (
            <tr key={m.slug}>
              <td>
                <Link href={localizedPath(`/models/${m.slug}`, locale)} className="model-name">
                  <span className="initial small">{m.providerName.slice(0, 2).toUpperCase()}</span>
                  <span><strong>{m.name}</strong><small className="model-id">{m.modelId}</small></span>
                </Link>
              </td>
              {!hideProvider && (
                <td>
                  <Link href={localizedPath(`/providers/${m.providerSlug}`, locale)} className="text-link">
                    {m.providerName}
                  </Link>
                </td>
              )}
              <td className="mono">
                {m.input ? `${m.currency ?? ''} ${m.input}` : '—'}{m.unit ? <small> / {m.unit}</small> : null}
              </td>
              <td className="mono">
                {m.output ? `${m.currency ?? ''} ${m.output}` : '—'}{m.unit ? <small> / {m.unit}</small> : null}
              </td>
              {!compact && (
                <>
                  <td className="mono">{m.contextWindow ? m.contextWindow.toLocaleString('en-US') : '—'}</td>
                  <td className="mono">{m.verifiedAt ?? '—'}</td>
                  {!hideSource && (
                    <td>
                      {m.sourceUrl ? (
                        <a className="source-link" href={m.sourceUrl} target="_blank" rel="noopener noreferrer" aria-label={l.officialSourceFor.replace('{name}', m.name)}>
                          <ExternalLink size={14} />
                        </a>
                      ) : '—'}
                    </td>
                  )}
                </>
              )}
              {compareAction && (
                <td>
                  <CompareToggleButton item={{
                    slug: m.slug,
                    label: m.name,
                    providerName: m.providerName,
                    modelId: m.modelId
                  }} />
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
      {items.length === 0 && (
        <div className="empty-state"><SearchIcon /><strong>{emptyLabel ?? l.noMatchingModels}</strong><span>{l.adjustSearch}</span></div>
      )}
    </div>
  );
}

function SearchIcon() {
  return <Activity size={22} />;
}

export function Price({ amount, currency, unitQuantity, billingUnit, unitLabel = 'unit' }: {
  amount: string;
  currency: string;
  unitQuantity?: string;
  billingUnit?: string;
  unitLabel?: string;
}) {
  return (
    <span className="price">
      {currency} {amount}
      <small> / {unitQuantity ?? '1'} {billingUnit ?? unitLabel}</small>
    </span>
  );
}

export function PriceChart({
  points,
  inputLabel,
  outputLabel,
  note,
  inputColor = 'var(--blue)',
  outputColor = 'var(--teal)',
  emptyLabels
}: {
  points: { date: string; input: number; output: number }[];
  inputLabel: string;
  outputLabel: string;
  note?: string;
  inputColor?: string;
  outputColor?: string;
  emptyLabels?: { title?: string; body?: string };
}) {
  if (points.length === 0) {
    return <div className="empty-state"><Activity size={22} /><strong>{emptyLabels?.title ?? 'No price history yet'}</strong><span>{emptyLabels?.body ?? 'Published price versions will appear here.'}</span></div>;
  }
  const width = 560;
  const height = 210;
  const padX = 30;
  const padY = 20;
  const max = Math.max(...points.flatMap((p) => [p.input, p.output]), 1);
  const stepX = points.length > 1 ? (width - padX * 2) / (points.length - 1) : 0;
  const x = (i: number) => padX + i * stepX;
  const y = (v: number) => height - padY - (v / max) * (height - padY * 2);
  const path = (key: 'input' | 'output') =>
    points.map((p, i) => `${i === 0 ? 'M' : 'L'} ${x(i).toFixed(1)} ${y(p[key]).toFixed(1)}`).join(' ');

  return (
    <div className="chart-box">
      <div className="chart-legend">
        <span><i className="legend-input" />{inputLabel}</span>
        <span><i className="legend-output" />{outputLabel}</span>
        {note && <small>{note}</small>}
      </div>
      <svg viewBox={`0 0 ${width} ${height}`} width="100%" height={210} role="img" aria-label={`${inputLabel} / ${outputLabel}`}>
        {[0, 0.25, 0.5, 0.75, 1].map((t) => (
          <line key={t} x1={padX} x2={width - padX} y1={y(max * t)} y2={y(max * t)} stroke="var(--line)" strokeDasharray="3 3" />
        ))}
        <path d={path('input')} fill="none" stroke={inputColor} strokeWidth={2} />
        <path d={path('output')} fill="none" stroke={outputColor} strokeWidth={2} />
        {points.map((p, i) => (
          <text key={`${p.date}-${i}`} x={x(i)} y={height - 2} textAnchor="middle" fontSize="10" fill="var(--muted-text)">
            {i === 0 || p.date !== points[i - 1].date ? p.date : ''}
          </text>
        ))}
      </svg>
    </div>
  );
}

export type ChangeRowItem = {
  key: string;
  modelName: string;
  modelSlug?: string;
  providerName: string;
  date: string;
  previous?: string | null;
  current?: string | null;
  delta?: string | null;
  changeType: 'up' | 'down' | 'new';
  sourceUrl?: string | null;
  note?: string;
};

export function ChangeList({
  items,
  compact = false,
  locale = 'en',
  labels
}: {
  items: ChangeRowItem[];
  compact?: boolean;
  locale?: Locale;
  labels: {
    noChangesTitle: string;
    noChangesBody: string;
    verifiedVersion: string;
    newRate: string;
    modelDetail: string;
    officialSource: string;
  };
}) {
  if (items.length === 0) {
    return <div className="empty-state"><Activity size={22} /><strong>{labels.noChangesTitle}</strong><span>{labels.noChangesBody}</span></div>;
  }
  return (
    <div className="change-list">
      {items.slice(0, compact ? 3 : items.length).map((c, i) => (
        <div className="change-row" key={c.key}>
          <div className={`change-icon change-${i % 4}`}>
            <i>{c.changeType === 'down' ? <ArrowDownRight size={16} /> : c.changeType === 'up' ? <TrendingUp size={15} /> : <Sparkles size={15} />}</i>
          </div>
          <div className="change-info">
            <div>
              {c.modelSlug ? (
                <Link href={localizedPath(`/models/${c.modelSlug}`, locale)}><b>{c.modelName}</b></Link>
              ) : <b>{c.modelName}</b>}
              <span className="change-provider">{c.providerName}</span>
            </div>
            <p>{c.date} <span className="subtle">· {c.note ?? labels.verifiedVersion}</span></p>
          </div>
          <div className="change-pricing">
            <span>{c.previous ?? '—'} <ArrowRight size={11} /> {c.current ?? '—'}</span>
            <small>{c.delta ? `Δ ${c.delta}` : labels.newRate}</small>
          </div>
          {c.modelSlug ? (
            <Link className="source-link" href={localizedPath(`/models/${c.modelSlug}`, locale)} title={labels.modelDetail} aria-label={`${labels.modelDetail}: ${c.modelName}`}>
              <ArrowRight size={14} />
            </Link>
          ) : c.sourceUrl ? (
            <a className="source-link" href={c.sourceUrl} target="_blank" rel="noopener noreferrer" aria-label={`${labels.officialSource}: ${c.modelName}`}>
              <ExternalLink size={14} />
            </a>
          ) : <span className="source-link" />}
        </div>
      ))}
    </div>
  );
}

export function TrustStrip({ title, body, href, linkLabel, locale = 'en', icon: Icon = ShieldCheck }: {
  title: string;
  body: string;
  href: string;
  linkLabel: string;
  locale?: Locale;
  icon?: typeof ShieldCheck;
}) {
  return (
    <div className="trust-strip">
      <div className="trust-icon"><Icon size={21} /></div>
      <div><b>{title}</b><p>{body}</p></div>
      <Link href={localizedPath(href, locale)}>{linkLabel} <ArrowRight size={14} /></Link>
    </div>
  );
}

export function CalculatorTeaser({ title, body, href, label, kicker, foot, locale = 'en' }: {
  title: string;
  body: string;
  href: string;
  label: string;
  kicker: string;
  foot: string;
  locale?: Locale;
}) {
  return (
    <div className="panel calculator-teaser">
      <div className="teaser-icon"><Calculator size={18} /></div>
      <span className="section-kicker">{kicker}</span>
      <h3>{title}</h3>
      <p>{body}</p>
      <Link className="btn-primary" href={localizedPath(href, locale)}>{label} <ArrowRight size={14} /></Link>
      <div className="teaser-foot"><ShieldCheck size={14} />{foot}</div>
    </div>
  );
}

export function CountPill({ icon: Icon, children }: { icon: typeof Layers3; children: React.ReactNode }) {
  return <span className="count-pill"><Icon size={14} />{children}</span>;
}

export function InfoHero({ title, body, tag }: { title: string; body: string; tag: string }) {
  return (
    <div className="info-hero">
      <div className="info-icon"><ShieldCheck size={22} /></div>
      <div><h2>{title}</h2><p>{body}</p></div>
      <span className="demo-tag"><span />{tag}</span>
    </div>
  );
}

export function WorkbenchPriceTable({ rows, locale = 'en', labels, hideSource = false, sourceToModelDetail = false, modelDetailLabel = 'Model detail' }: {
  rows: import('@/components/public/price-table').PriceTableRow[];
  locale?: Locale;
  hideSource?: boolean;
  sourceToModelDetail?: boolean;
  modelDetailLabel?: string;
  labels: {
    model: string;
    rateType: string;
    rate: string;
    conditions: string;
    noConditions: string;
    source: string;
    verified: string;
    empty: string;
  };
}) {
  return (
    <div className="table-wrap">
      <table className="data-table">
        <thead>
          <tr>
            <th>{labels.model}</th>
            <th>{labels.rateType}</th>
            <th>{labels.rate}</th>
            <th>{labels.conditions}</th>
            <th>{labels.verified}</th>
            <th>{modelDetailLabel}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((p) => (
            <tr key={p.priceVersionId}>
              <td>
                {p.modelSlug ? (
                  <Link href={localizedPath(`/models/${p.modelSlug}`, locale)} className="model-name">
                    <span><strong>{p.modelName ?? p.modelSlug}</strong><small className="model-id">{p.supplierName ?? ''}</small></span>
                  </Link>
                ) : <strong>{p.modelName ?? `${labels.model} #${p.modelId}`}</strong>}
              </td>
              <td className="mono">{p.rateType}</td>
              <td className="mono">
                {p.currency} {p.amount}
                <small> / {p.unitQuantity} {p.billingUnit}</small>
              </td>
              <td>
                {p.conditions.length === 0 ? (
                  <span className="rate-condition">{labels.noConditions}</span>
                ) : (
                  <div className="tag-row">
                    {p.conditions.map((c, idx) => (
                      <span className="tag" key={`${c.key}-${idx}`} title={`${c.comparison} · ${c.group}`}>
                        {c.key}={Array.isArray(c.value) ? c.value.join(', ') : String(c.value)}
                      </span>
                    ))}
                  </div>
                )}
              </td>
              <td className="mono">{p.verifiedAt.slice(0, 10)}</td>
              <td>
                <Link className="source-link" href={localizedPath(`/models/${p.modelSlug}`, locale)} title={modelDetailLabel} aria-label={`${modelDetailLabel}: ${p.modelName ?? p.modelSlug}`}>
                  <ArrowRight size={14} />
                </Link>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {rows.length === 0 && (
        <div className="empty-state"><Table2 size={22} /><strong>{labels.empty}</strong></div>
      )}
    </div>
  );
}

export function WorkbenchPagination({
  basePath,
  query,
  page,
  totalPages,
  prevLabel,
  nextLabel,
  pageLabel = 'Page'
}: {
  basePath: string;
  query: Record<string, string>;
  page: number;
  totalPages: number;
  prevLabel: string;
  nextLabel: string;
  pageLabel?: string;
}) {
  if (totalPages <= 1) return null;
  const href = (p: number) => {
    const params = new URLSearchParams(query);
    params.set('page', String(p));
    return `${basePath}?${params.toString()}`;
  };
  return (
    <div className="table-footer">
      <span>{pageLabel} {page} / {totalPages}</span>
      <div className="pagination">
        {page > 1 ? <Link href={href(page - 1)}>{prevLabel}</Link> : <button disabled>{prevLabel}</button>}
        <span>{page}</span>
        {page < totalPages ? <Link href={href(page + 1)}>{nextLabel}</Link> : <button disabled>{nextLabel}</button>}
      </div>
    </div>
  );
}

export function MethodList({ items }: { items: { num: string; title: string; body: string }[] }) {
  return (
    <div className="method-list">
      {items.map((item) => (
        <article className="method-row" key={item.num}>
          <span className="method-num">{item.num}</span>
          <div><h3>{item.title}</h3><p>{item.body}</p></div>
          <ArrowRight size={16} />
        </article>
      ))}
    </div>
  );
}
