'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  BarChart3,
  CheckCircle2,
  Download,
  ExternalLink,
  Info,
  RefreshCw,
  TrendingUp,
  X,
} from 'lucide-react';
import { formatDateTimeInZone } from '@/lib/posts/time';
import { isSafeHttpUrl } from '@/lib/inbox/schema';
import {
  INSIGHTS_RANGES,
  summarizeCollectPayload,
  type InsightsPayload,
  type InsightsPlatform,
  type InsightsRange,
  type TrendPoint,
} from '@/lib/insights/schema';

interface AvailableAccount {
  id: string;
  platform: InsightsPlatform;
  account_name: string;
  username: string | null;
  connection_status: string;
}

interface CollectBannerState {
  kind: 'success' | 'error';
  message: string;
  warnings: string[];
}

const RANGE_LABELS: Record<InsightsRange, string> = {
  today: 'Today',
  '7d': '7d',
  '30d': '30d',
  '90d': '90d',
  custom: 'Custom',
};

const PLATFORM_LABELS: Record<InsightsPlatform, string> = {
  youtube: 'YouTube',
  facebook: 'Facebook',
  instagram: 'Instagram',
};

const PLATFORM_BADGE_CLASSES: Record<InsightsPlatform, string> = {
  youtube: 'bg-red-50 text-red-700 border-red-200',
  facebook: 'bg-blue-50 text-blue-700 border-blue-200',
  instagram: 'bg-fuchsia-50 text-fuchsia-700 border-fuchsia-200',
};

const PLATFORM_BAR_CLASSES: Record<InsightsPlatform, string> = {
  youtube: 'bg-red-500',
  facebook: 'bg-blue-600',
  instagram: 'bg-fuchsia-600',
};

function formatMetric(
  val: number | null,
  mode: 'card' | 'cell' = 'card',
  options?: { suffix?: string; signed?: boolean },
): string {
  if (val === null || !Number.isFinite(val)) {
    return mode === 'card' ? 'Unavailable' : '—';
  }
  const suffix = options?.suffix ?? '';
  const sign = options?.signed && val > 0 ? '+' : '';
  if (suffix === '%') {
    return `${sign}${val.toFixed(2)}%`;
  }
  return `${sign}${new Intl.NumberFormat('en-US', { maximumFractionDigits: 1 }).format(val)}${suffix}`;
}

function formatAxisNumber(val: number): string {
  const abs = Math.abs(val);
  if (abs >= 1_000_000) return `${(val / 1_000_000).toFixed(1)}M`;
  if (abs >= 1_000) return `${(val / 1_000).toFixed(1)}K`;
  return String(Math.round(val));
}

function formatDateInputInZone(date: Date, timezone: string): string {
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(date);
  } catch {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: 'UTC',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(date);
  }
}

function defaultDateRangeInputs(timezone: string): { from: string; to: string } {
  const now = new Date();
  const to = formatDateInputInZone(now, timezone);
  const fromDate = new Date(now.getTime() - 30 * 86_400_000);
  const from = formatDateInputInZone(fromDate, timezone);
  return { from, to };
}

interface TrendSeriesConfig {
  key: 'views' | 'engagement' | 'followers';
  label: string;
  color: string;
}

function TrendLineChart({
  title,
  subtitle,
  points,
  series,
  badge,
}: {
  title: string;
  subtitle: string;
  points: TrendPoint[];
  series: TrendSeriesConfig[];
  badge?: string | null;
}) {
  const width = 640;
  const height = 220;
  const padLeft = 52;
  const padRight = 18;
  const padTop = 18;
  const padBottom = 34;
  const plotW = width - padLeft - padRight;
  const plotH = height - padTop - padBottom;

  const numericValues: number[] = [];
  let maxSeriesCount = 0;
  for (const s of series) {
    let count = 0;
    for (const pt of points) {
      const val = pt[s.key];
      if (val !== null && Number.isFinite(val)) {
        numericValues.push(val);
        count += 1;
      }
    }
    if (count > maxSeriesCount) maxSeriesCount = count;
  }

  const hasEnoughData = points.length >= 2 && maxSeriesCount >= 2 && numericValues.length >= 2;

  let minVal = 0;
  let maxVal = 1;
  if (hasEnoughData) {
    const rawMin = Math.min(...numericValues);
    const rawMax = Math.max(...numericValues);
    if (rawMin === rawMax) {
      const pad = Math.max(1, Math.abs(rawMin) * 0.1);
      minVal = rawMin >= 0 ? Math.max(0, rawMin - pad) : rawMin - pad;
      maxVal = rawMax + pad;
    } else {
      minVal = Math.min(0, rawMin);
      maxVal = rawMax;
    }
  }

  const xForIndex = (idx: number) =>
    points.length <= 1 ? padLeft + plotW / 2 : padLeft + (idx / (points.length - 1)) * plotW;

  const yForValue = (val: number) => {
    const ratio = (val - minVal) / (maxVal - minVal || 1);
    return padTop + plotH - ratio * plotH;
  };

  const midVal = (minVal + maxVal) / 2;
  const xLabelIndices =
    points.length <= 3
      ? points.map((_, i) => i)
      : [0, Math.floor((points.length - 1) / 2), points.length - 1];

  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 className="text-base font-semibold text-slate-900">{title}</h2>
          <p className="text-xs text-slate-500">{subtitle}</p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          {badge && (
            <span className="rounded-full bg-emerald-50 px-2.5 py-0.5 text-xs font-medium text-emerald-700">
              {badge}
            </span>
          )}
          <div className="flex items-center gap-3 text-xs text-slate-600">
            {series.map((s) => (
              <span key={s.key} className="inline-flex items-center gap-1.5">
                <span
                  className="inline-block h-2.5 w-2.5 rounded-full"
                  style={{ backgroundColor: s.color }}
                />
                {s.label}
              </span>
            ))}
          </div>
        </div>
      </div>

      {!hasEnoughData ? (
        <div className="mt-4 flex h-48 flex-col items-center justify-center rounded-xl border border-dashed border-slate-200 bg-slate-50/70 px-6 text-center">
          <TrendingUp className="h-7 w-7 text-slate-300" />
          <p className="mt-2 text-sm font-medium text-slate-700">Not enough historical points yet</p>
          <p className="mt-1 max-w-sm text-xs text-slate-500">
            Collect snapshots across at least two days with available data to render this trend line.
          </p>
        </div>
      ) : (
        <div className="mt-4">
          <svg
            viewBox={`0 0 ${width} ${height}`}
            role="img"
            aria-label={title}
            className="h-56 w-full overflow-visible"
          >
            {/* Horizontal gridlines + Y labels */}
            {[maxVal, midVal, minVal].map((tick, idx) => {
              const y = yForValue(tick);
              return (
                <g key={`y-${idx}`}>
                  <line
                    x1={padLeft}
                    y1={y}
                    x2={width - padRight}
                    y2={y}
                    stroke="#e2e8f0"
                    strokeDasharray={idx === 2 ? undefined : '3 3'}
                  />
                  <text
                    x={padLeft - 8}
                    y={y + 4}
                    textAnchor="end"
                    fontSize="10"
                    fill="#64748b"
                  >
                    {formatAxisNumber(tick)}
                  </text>
                </g>
              );
            })}

            {/* X-axis labels */}
            {xLabelIndices.map((idx) => (
              <text
                key={`x-${idx}`}
                x={xForIndex(idx)}
                y={height - 10}
                textAnchor={idx === 0 ? 'start' : idx === points.length - 1 ? 'end' : 'middle'}
                fontSize="10"
                fill="#64748b"
              >
                {points[idx]?.date}
              </text>
            ))}

            {/* Series polylines (split on null gaps so nulls are never plotted as 0) */}
            {series.map((s) => {
              const segments: Array<Array<{ x: number; y: number }>> = [];
              let current: Array<{ x: number; y: number }> = [];

              points.forEach((pt, idx) => {
                const val = pt[s.key];
                if (val !== null && Number.isFinite(val)) {
                  current.push({ x: xForIndex(idx), y: yForValue(val) });
                } else if (current.length > 0) {
                  segments.push(current);
                  current = [];
                }
              });
              if (current.length > 0) segments.push(current);

              return (
                <g key={s.key}>
                  {segments.map((seg, segIdx) =>
                    seg.length >= 2 ? (
                      <polyline
                        key={`${s.key}-seg-${segIdx}`}
                        fill="none"
                        stroke={s.color}
                        strokeWidth="2.5"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        points={seg.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ')}
                      />
                    ) : null,
                  )}
                  {points.map((pt, idx) => {
                    const val = pt[s.key];
                    if (val === null || !Number.isFinite(val)) return null;
                    const cx = xForIndex(idx);
                    const cy = yForValue(val);
                    return (
                      <circle
                        key={`${s.key}-pt-${pt.date}`}
                        cx={cx}
                        cy={cy}
                        r="3.5"
                        fill="#ffffff"
                        stroke={s.color}
                        strokeWidth="2"
                      >
                        <title>
                          {pt.date} · {s.label}: {formatMetric(val, 'cell')}
                        </title>
                      </circle>
                    );
                  })}
                </g>
              );
            })}
          </svg>
        </div>
      )}
    </section>
  );
}

function ComparisonBarRow({
  label,
  sublabel,
  value,
  maxValue,
  barClass,
}: {
  label: string;
  sublabel?: string;
  value: number | null;
  maxValue: number;
  barClass: string;
}) {
  const isAvailable = value !== null && Number.isFinite(value);
  const pct = isAvailable && maxValue > 0 ? Math.max(value > 0 ? 4 : 0, Math.min(100, (value / maxValue) * 100)) : 0;

  return (
    <div className="space-y-1">
      <div className="flex items-baseline justify-between gap-2 text-xs">
        <div className="min-w-0 truncate">
          <span className="font-medium text-slate-800">{label}</span>
          {sublabel && <span className="ml-1.5 text-[11px] text-slate-400">{sublabel}</span>}
        </div>
        <span className={isAvailable ? 'shrink-0 font-semibold text-slate-900' : 'shrink-0 italic text-slate-400'}>
          {formatMetric(value, 'card')}
        </span>
      </div>
      {isAvailable ? (
        <div className="h-2 w-full overflow-hidden rounded-full bg-slate-100">
          <div
            className={`h-full rounded-full transition-all ${barClass}`}
            style={{ width: `${pct}%` }}
          />
        </div>
      ) : (
        <div className="h-2 w-full rounded-full border border-dashed border-slate-200 bg-slate-50" />
      )}
    </div>
  );
}

export function InsightsDashboard({ timezone }: { timezone: string }) {
  const defaults = useMemo(() => defaultDateRangeInputs(timezone), [timezone]);
  const [range, setRange] = useState<InsightsRange>('30d');
  const [customFrom, setCustomFrom] = useState<string>(defaults.from);
  const [customTo, setCustomTo] = useState<string>(defaults.to);
  const [platform, setPlatform] = useState<'all' | InsightsPlatform>('all');
  const [accountId, setAccountId] = useState<string>('');
  const [comparisonMetric, setComparisonMetric] = useState<'views' | 'followers' | 'engagement'>('views');

  const [payload, setPayload] = useState<InsightsPayload | null>(null);
  const [availableAccounts, setAvailableAccounts] = useState<AvailableAccount[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [collecting, setCollecting] = useState(false);
  const [collectBanner, setCollectBanner] = useState<CollectBannerState | null>(null);

  const requestSeq = useRef(0);

  const filteredAccounts = useMemo(
    () =>
      platform === 'all'
        ? availableAccounts
        : availableAccounts.filter((a) => a.platform === platform),
    [availableAccounts, platform],
  );

  const customRangeError = useMemo(() => {
    if (range !== 'custom') return null;
    if (!customFrom || !customTo) return 'Select both start and end dates for a custom range.';
    if (customFrom > customTo) return 'Start date must be on or before end date.';
    const fromMs = Date.parse(`${customFrom}T00:00:00.000Z`);
    const toMs = Date.parse(`${customTo}T00:00:00.000Z`);
    if (Number.isFinite(fromMs) && Number.isFinite(toMs)) {
      const spanDays = Math.floor((toMs - fromMs) / 86_400_000) + 1;
      if (spanDays > 366) {
        return 'Custom date range cannot exceed 366 days.';
      }
    }
    return null;
  }, [range, customFrom, customTo]);

  const queryParams = useMemo(() => {
    const params = new URLSearchParams();
    params.set('range', range);
    if (range === 'custom') {
      if (customFrom) params.set('from', customFrom);
      if (customTo) params.set('to', customTo);
    }
    if (platform !== 'all') params.set('platform', platform);
    if (accountId) params.set('accountId', accountId);
    return params.toString();
  }, [range, customFrom, customTo, platform, accountId]);

  const loadInsights = useCallback(async () => {
    if (customRangeError) {
      requestSeq.current += 1;
      setPayload(null);
      setError(customRangeError);
      setLoading(false);
      return;
    }

    const seq = ++requestSeq.current;
    setLoading(true);
    setError(null);

    try {
      const res = await fetch(`/api/insights?${queryParams}`);
      const body = (await res.json().catch(() => null)) as {
        ok?: boolean;
        data?: InsightsPayload;
        availableAccounts?: AvailableAccount[];
        error?: string;
      } | null;

      if (seq !== requestSeq.current) return;

      if (!res.ok || !body?.data) {
        setPayload(null);
        setError(body?.error ?? 'Failed to load analytics insights.');
        return;
      }

      setPayload(body.data);
      setAvailableAccounts(body.availableAccounts ?? []);
    } catch (err) {
      if (seq !== requestSeq.current) return;
      setPayload(null);
      setError(err instanceof Error ? err.message : 'Unable to load analytics insights.');
    } finally {
      if (seq === requestSeq.current) {
        setLoading(false);
      }
    }
  }, [queryParams, customRangeError]);

  useEffect(() => {
    void loadInsights();
  }, [loadInsights]);

  const handleCollectNow = async () => {
    if (collecting) return;
    setCollecting(true);
    setCollectBanner(null);

    try {
      const reqBody: Record<string, string> = {
        dateRange: range === 'custom' ? '30d' : range,
      };
      if (platform !== 'all') reqBody.platform = platform;
      if (accountId) reqBody.accountId = accountId;

      const res = await fetch('/api/insights/collect', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(reqBody),
      });
      const body = (await res.json().catch(() => null)) as Record<string, unknown> | null;

      if (!res.ok) {
        setCollectBanner({
          kind: 'error',
          message:
            typeof body?.error === 'string' && body.error
              ? body.error
              : 'Analytics collection failed. Check n8n WF09 and VPS connectivity.',
          warnings: [],
        });
      } else {
        const { message, warnings } = summarizeCollectPayload(body);
        setCollectBanner({ kind: 'success', message, warnings });
      }

      await loadInsights();
    } catch (err) {
      setCollectBanner({
        kind: 'error',
        message: err instanceof Error ? err.message : 'Unable to reach analytics collector endpoint.',
        warnings: [],
      });
    } finally {
      setCollecting(false);
    }
  };

  const kpis = payload?.kpis;
  const audienceGrowth = kpis?.audienceGrowth ?? null;
  const hasAnyBreakdown =
    kpis !== undefined &&
    (kpis.likes !== null || kpis.comments !== null || kpis.shares !== null);

  const platformMax = useMemo(() => {
    if (!payload) return 0;
    return Math.max(
      0,
      ...payload.platforms.map((p) => {
        const v = p[comparisonMetric];
        return v !== null && Number.isFinite(v) ? v : 0;
      }),
    );
  }, [payload, comparisonMetric]);

  const accountMax = useMemo(() => {
    if (!payload) return 0;
    return Math.max(
      0,
      ...payload.accounts.map((a) => {
        const v = a[comparisonMetric];
        return v !== null && Number.isFinite(v) ? v : 0;
      }),
    );
  }, [payload, comparisonMetric]);

  const exportHref = `/api/insights/export?${queryParams}`;

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">Insights &amp; Analytics</h1>
          <p className="mt-1 text-sm text-slate-600">
            Historical account snapshots and Leadway-published post performance across YouTube,
            Facebook, and Instagram.
          </p>
          <p className="mt-1 text-xs text-slate-500">
            Last collected:{' '}
            <span className="font-medium text-slate-700">
              {payload?.lastCollectedAt
                ? formatDateTimeInZone(payload.lastCollectedAt, timezone)
                : 'Not collected yet'}
            </span>
            {payload?.windowLabel ? ` · Window: ${payload.windowLabel}` : ''}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {customRangeError ? (
            <button
              type="button"
              disabled
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-medium text-slate-400"
            >
              <Download className="h-3.5 w-3.5" />
              Export CSV
            </button>
          ) : (
            <a
              href={exportHref}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              <Download className="h-3.5 w-3.5" />
              Export CSV
            </a>
          )}
          <button
            type="button"
            onClick={() => void handleCollectNow()}
            disabled={collecting}
            className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3.5 py-2 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-60"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${collecting ? 'animate-spin' : ''}`} />
            {collecting ? 'Collecting…' : 'Collect Now'}
          </button>
        </div>
      </div>

      {/* Collect Feedback Banner */}
      {collectBanner && (
        <div
          className={`flex items-start justify-between gap-3 rounded-xl border px-4 py-3 text-xs ${
            collectBanner.kind === 'error'
              ? 'border-red-200 bg-red-50 text-red-800'
              : 'border-emerald-200 bg-emerald-50 text-emerald-900'
          }`}
        >
          <div className="space-y-1">
            <div className="flex items-center gap-2 font-medium">
              {collectBanner.kind === 'error' ? (
                <AlertTriangle className="h-4 w-4 shrink-0 text-red-600" />
              ) : (
                <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" />
              )}
              <span>{collectBanner.message}</span>
            </div>
            {collectBanner.warnings.length > 0 && (
              <ul className="list-disc space-y-0.5 pl-6 text-[11px] text-amber-900">
                {collectBanner.warnings.map((w, idx) => (
                  <li key={`${w}-${idx}`}>{w}</li>
                ))}
              </ul>
            )}
          </div>
          <button
            type="button"
            onClick={() => setCollectBanner(null)}
            aria-label="Dismiss collection status"
            className="rounded p-1 opacity-70 hover:opacity-100"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Filter Bar */}
      <div className="flex flex-wrap items-center gap-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
        <div className="flex rounded-lg bg-slate-100 p-1 text-xs" role="group" aria-label="Date range">
          {INSIGHTS_RANGES.map((r) => (
            <button
              key={r}
              type="button"
              onClick={() => setRange(r)}
              className={`rounded-md px-2.5 py-1 font-medium transition-colors ${
                range === r ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {RANGE_LABELS[r]}
            </button>
          ))}
        </div>

        {range === 'custom' && (
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <label className="flex items-center gap-1.5 text-slate-600">
              <span>From</span>
              <input
                type="date"
                aria-label="Custom start date"
                value={customFrom}
                onChange={(e) => setCustomFrom(e.target.value)}
                className="rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs text-slate-900"
              />
            </label>
            <label className="flex items-center gap-1.5 text-slate-600">
              <span>To</span>
              <input
                type="date"
                aria-label="Custom end date"
                value={customTo}
                onChange={(e) => setCustomTo(e.target.value)}
                className="rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs text-slate-900"
              />
            </label>
          </div>
        )}

        <div className="flex rounded-lg bg-slate-100 p-1 text-xs" role="group" aria-label="Platform filter">
          {(['all', 'youtube', 'facebook', 'instagram'] as const).map((p) => (
            <button
              key={p}
              type="button"
              onClick={() => {
                setPlatform(p);
                if (
                  accountId &&
                  p !== 'all' &&
                  !availableAccounts.some((a) => a.id === accountId && a.platform === p)
                ) {
                  setAccountId('');
                }
              }}
              className={`rounded-md px-2.5 py-1 font-medium transition-colors ${
                platform === p ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {p === 'all' ? 'All' : PLATFORM_LABELS[p]}
            </button>
          ))}
        </div>

        <select
          aria-label="Filter by account"
          value={accountId}
          onChange={(e) => setAccountId(e.target.value)}
          className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs text-slate-900"
        >
          <option value="">All Accounts</option>
          {filteredAccounts.map((acc) => (
            <option key={acc.id} value={acc.id}>
              {PLATFORM_LABELS[acc.platform]} — {acc.account_name}
            </option>
          ))}
        </select>

        {loading && (
          <span className="ml-auto inline-flex items-center gap-1.5 text-xs text-slate-500">
            <RefreshCw className="h-3.5 w-3.5 animate-spin" />
            Refreshing…
          </span>
        )}
      </div>

      {error && (
        <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-xs text-red-700">
          {error}
        </div>
      )}

      {/* 8 Account-Level KPI Cards */}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {[
          { label: 'Followers / Subscribers', value: kpis?.followers ?? null, signed: false },
          { label: 'Account Views', value: kpis?.accountViews ?? null, signed: false },
          { label: 'Views (Period)', value: kpis?.views ?? null, signed: false },
          { label: 'Reach', value: kpis?.reach ?? null, signed: false },
          { label: 'Impressions', value: kpis?.impressions ?? null, signed: false },
          { label: 'Engagement', value: kpis?.engagement ?? null, signed: false },
        ].map((card) => {
          const isNull = card.value === null;
          return (
            <div
              key={card.label}
              className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm"
            >
              <p className="text-xs font-medium uppercase tracking-wide text-slate-500">
                {card.label}
              </p>
              <p
                className={`mt-2 ${
                  isNull
                    ? 'text-lg font-medium italic text-slate-400'
                    : 'text-2xl font-bold text-slate-900'
                }`}
              >
                {formatMetric(card.value, 'card', { signed: card.signed })}
              </p>
            </div>
          );
        })}

        {/* Card 7: Likes / Comments / Shares Breakdown */}
        <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
          <p className="text-xs font-medium uppercase tracking-wide text-slate-500">
            Likes / Comments / Shares
          </p>
          {!hasAnyBreakdown ? (
            <p className="mt-2 text-lg font-medium italic text-slate-400">Unavailable</p>
          ) : (
            <div className="mt-2.5 grid grid-cols-3 gap-2 text-center">
              <div>
                <p className="text-sm font-bold text-slate-900">
                  {formatMetric(kpis?.likes ?? null, 'cell')}
                </p>
                <p className="text-[11px] text-slate-500">Likes</p>
              </div>
              <div>
                <p className="text-sm font-bold text-slate-900">
                  {formatMetric(kpis?.comments ?? null, 'cell')}
                </p>
                <p className="text-[11px] text-slate-500">Comments</p>
              </div>
              <div>
                <p className="text-sm font-bold text-slate-900">
                  {formatMetric(kpis?.shares ?? null, 'cell')}
                </p>
                <p className="text-[11px] text-slate-500">Shares</p>
              </div>
            </div>
          )}
        </div>

        {/* Card 8: Audience Growth */}
        <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
          <p className="text-xs font-medium uppercase tracking-wide text-slate-500">
            Audience Growth
          </p>
          <p
            className={`mt-2 ${
              audienceGrowth === null
                ? 'text-lg font-medium italic text-slate-400'
                : audienceGrowth > 0
                  ? 'text-2xl font-bold text-emerald-700'
                  : audienceGrowth < 0
                    ? 'text-2xl font-bold text-red-700'
                    : 'text-2xl font-bold text-slate-900'
            }`}
          >
            {formatMetric(audienceGrowth, 'card', { signed: true })}
          </p>
        </div>
      </div>

      {/* Inline SVG Trend Charts */}
      <div className="grid gap-5 lg:grid-cols-2">
        <TrendLineChart
          title="Engagement & Views Trend"
          subtitle="Daily snapshot trajectory across selected accounts"
          points={payload?.trends ?? []}
          series={[
            { key: 'views', label: 'Views', color: '#0f172a' },
            { key: 'engagement', label: 'Engagement', color: '#2563eb' },
          ]}
        />
        <TrendLineChart
          title="Audience Growth & Followers Trend"
          subtitle="Total tracked followers / subscribers over time"
          points={payload?.trends ?? []}
          series={[{ key: 'followers', label: 'Followers', color: '#059669' }]}
          badge={
            audienceGrowth !== null
              ? `Net growth: ${formatMetric(audienceGrowth, 'card', { signed: true })}`
              : null
          }
        />
      </div>

      {/* Platform & Account Comparison Bars */}
      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              Platform &amp; Account Comparison
            </h2>
            <p className="text-xs text-slate-500">
              Compare available metrics across platforms and connected accounts. Missing platform
              metrics remain labeled Unavailable.
            </p>
          </div>
          <div className="flex rounded-lg bg-slate-100 p-1 text-xs">
            {(
              [
                ['views', 'Views'],
                ['followers', 'Followers'],
                ['engagement', 'Engagement'],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setComparisonMetric(key)}
                className={`rounded-md px-2.5 py-1 font-medium transition-colors ${
                  comparisonMetric === key
                    ? 'bg-white text-slate-900 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        {!payload || (payload.platforms.length === 0 && payload.accounts.length === 0) ? (
          <div className="mt-4 flex flex-col items-center justify-center rounded-xl border border-dashed border-slate-200 bg-slate-50/70 py-8 text-center">
            <BarChart3 className="h-7 w-7 text-slate-300" />
            <p className="mt-2 text-sm font-medium text-slate-700">No connected accounts in filter</p>
            <p className="mt-1 text-xs text-slate-500">
              Connect YouTube, Facebook, or Instagram accounts and click Collect Now.
            </p>
          </div>
        ) : (
          <div className="mt-5 grid gap-6 lg:grid-cols-2">
            <div className="space-y-3">
              <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                By Platform
              </h3>
              <div className="space-y-3">
                {payload.platforms.map((p) => (
                  <ComparisonBarRow
                    key={p.platform}
                    label={PLATFORM_LABELS[p.platform]}
                    sublabel={`${p.accountCount} account${p.accountCount === 1 ? '' : 's'}`}
                    value={p[comparisonMetric]}
                    maxValue={platformMax}
                    barClass={PLATFORM_BAR_CLASSES[p.platform]}
                  />
                ))}
              </div>
            </div>

            <div className="space-y-3">
              <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                By Account
              </h3>
              <div className="space-y-3">
                {payload.accounts.map((acc) => (
                  <ComparisonBarRow
                    key={acc.accountId}
                    label={acc.accountName}
                    sublabel={PLATFORM_LABELS[acc.platform]}
                    value={acc[comparisonMetric]}
                    maxValue={accountMax}
                    barClass={PLATFORM_BAR_CLASSES[acc.platform]}
                  />
                ))}
              </div>
            </div>
          </div>
        )}
      </section>

      {/* Best-Performing Leadway Posts Table */}
      <section className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
        <div className="border-b border-slate-100 px-5 py-4">
          <h2 className="text-base font-semibold text-slate-900">
            Best-Performing Leadway Posts
          </h2>
          <p className="text-xs text-slate-500">
            Ranked by views, likes, and publish date for posts published through Leadway.
          </p>
        </div>

        {!payload || payload.topPosts.length === 0 ? (
          <div className="p-8 text-center text-sm text-slate-500">
            No Leadway-published posts found for the selected filter.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[820px] text-left text-xs">
              <thead className="border-b border-slate-100 bg-slate-50/70 text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                <tr>
                  <th className="px-5 py-3">Post Title</th>
                  <th className="px-3 py-3">Platform</th>
                  <th className="px-3 py-3">Published</th>
                  <th className="px-3 py-3 text-right">Views</th>
                  <th className="px-3 py-3 text-right">Likes</th>
                  <th className="px-3 py-3 text-right">Comments</th>
                  <th className="px-3 py-3 text-right">Shares</th>
                  <th className="px-3 py-3 text-right">Reach</th>
                  <th className="px-3 py-3 text-right">Impressions</th>
                  <th className="px-3 py-3 text-right">Eng. Rate</th>
                  <th className="px-4 py-3 text-right">Link</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-slate-700">
                {payload.topPosts.map((post) => (
                  <tr key={post.postPlatformId} className="hover:bg-slate-50/70">
                    <td className="max-w-[240px] px-5 py-3">
                      <p className="truncate font-medium text-slate-900" title={post.title}>
                        {post.title}
                      </p>
                      <p className="truncate text-[11px] text-slate-400">{post.accountName}</p>
                    </td>
                    <td className="px-3 py-3">
                      <span
                        className={`inline-block rounded border px-1.5 py-0.5 text-[10px] font-semibold uppercase ${
                          PLATFORM_BADGE_CLASSES[post.platform]
                        }`}
                      >
                        {PLATFORM_LABELS[post.platform]}
                      </span>
                    </td>
                    <td className="whitespace-nowrap px-3 py-3 text-slate-500">
                      {formatDateTimeInZone(post.publishedAt, timezone)}
                    </td>
                    <td className="px-3 py-3 text-right font-medium text-slate-900">
                      {formatMetric(post.views, 'cell')}
                    </td>
                    <td className="px-3 py-3 text-right">{formatMetric(post.likes, 'cell')}</td>
                    <td className="px-3 py-3 text-right">{formatMetric(post.comments, 'cell')}</td>
                    <td className="px-3 py-3 text-right">{formatMetric(post.shares, 'cell')}</td>
                    <td className="px-3 py-3 text-right">{formatMetric(post.reach, 'cell')}</td>
                    <td className="px-3 py-3 text-right">{formatMetric(post.impressions, 'cell')}</td>
                    <td className="px-3 py-3 text-right font-medium text-slate-900">
                      {formatMetric(post.engagementRate, 'cell', { suffix: '%' })}
                    </td>
                    <td className="px-4 py-3 text-right">
                      {isSafeHttpUrl(post.publishedUrl) ? (
                        <a
                          href={post.publishedUrl as string}
                          target="_blank"
                          rel="noopener noreferrer"
                          aria-label={`Open ${post.title}`}
                          className="inline-flex items-center gap-1 rounded border border-slate-200 px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-100"
                        >
                          Open
                          <ExternalLink className="h-3 w-3" />
                        </a>
                      ) : (
                        <span className="text-slate-300">—</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Official API Scope & Limitations Footer */}
      <footer className="flex items-start gap-2.5 rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 text-xs text-slate-600">
        <Info className="mt-0.5 h-4 w-4 shrink-0 text-slate-500" />
        <p className="leading-relaxed">
          <strong className="font-semibold text-slate-800">Official API Scope &amp; Limitations:</strong>{' '}
          Post-level analytics cover Leadway-published posts only. Meta Graph API v25.0 reports{' '}
          <code className="rounded bg-slate-200/70 px-1 py-0.5 text-[11px]">views</code> in place
          of deprecated <code className="rounded bg-slate-200/70 px-1 py-0.5 text-[11px]">impressions</code>{' '}
          and <code className="rounded bg-slate-200/70 px-1 py-0.5 text-[11px]">plays</code>.
          Instagram accounts with fewer than 100 followers have limited Insights returned by Meta.
          Any unavailable or ungranted metric is displayed as <em>Unavailable</em> or <em>—</em> and
          left blank in CSV exports—never coerced to 0.
        </p>
      </footer>
    </div>
  );
}
