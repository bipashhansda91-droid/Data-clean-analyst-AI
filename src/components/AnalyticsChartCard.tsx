import React from 'react';
import { BarChart3 } from 'lucide-react';
import { formatMetricNumber, type ChartSeriesResult } from '../utils/dataAnalytics';

interface AnalyticsChartCardProps {
  series: ChartSeriesResult;
  compact?: boolean;
}

const CHART_PALETTE = [
  '#2563eb',
  '#7c3aed',
  '#0ea5e9',
  '#10b981',
  '#f59e0b',
  '#ec4899',
  '#6366f1',
  '#14b8a6',
];

function truncateLabel(text: string, maxLen = 12): string {
  if (text.length <= maxLen) return text;
  return `${text.slice(0, maxLen - 1)}…`;
}

export function AnalyticsChartCard({ series, compact = false }: AnalyticsChartCardProps) {
  const { points, chartType, title, yLabel, secondaryYLabel } = series;

  if (!points || points.length === 0) {
    return (
      <div className="p-6 rounded-xl bg-slate-50 border border-slate-200 text-center text-xs text-slate-500">
        <BarChart3 className="w-6 h-6 text-slate-400 mx-auto mb-1.5" />
        <p>No chartable values found for the selected columns.</p>
      </div>
    );
  }

  const maxPrimary = Math.max(
    1,
    ...points.map((p) => Math.max(Math.abs(p.value), Math.abs(p.secondaryValue ?? 0)))
  );

  // PIE CHART RENDERER
  if (chartType === 'pie') {
    const positivePoints = points.filter((p) => p.value > 0);
    const total = positivePoints.reduce((acc, p) => acc + p.value, 0) || 1;
    let cumulativeAngle = -Math.PI / 2;
    const cx = 90;
    const cy = 90;
    const r = 72;

    const slices = positivePoints.map((pt, idx) => {
      const angle = (pt.value / total) * Math.PI * 2;
      const startAngle = cumulativeAngle;
      const endAngle = cumulativeAngle + angle;
      cumulativeAngle = endAngle;

      const x1 = cx + r * Math.cos(startAngle);
      const y1 = cy + r * Math.sin(startAngle);
      const x2 = cx + r * Math.cos(endAngle);
      const y2 = cy + r * Math.sin(endAngle);
      const largeArc = angle > Math.PI ? 1 : 0;

      // Full-circle fallback if single slice
      const path =
        positivePoints.length === 1
          ? `M ${cx} ${cy - r} A ${r} ${r} 0 1 1 ${cx - 0.01} ${cy - r} Z`
          : `M ${cx} ${cy} L ${x1} ${y1} A ${r} ${r} 0 ${largeArc} 1 ${x2} ${y2} Z`;

      return {
        ...pt,
        path,
        color: CHART_PALETTE[idx % CHART_PALETTE.length],
      };
    });

    return (
      <div className="rounded-xl bg-white border border-indigo-100 p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h4 className="text-xs sm:text-sm font-bold text-slate-900">{title}</h4>
          <span className="text-[11px] font-mono text-slate-500">
            Total: {formatMetricNumber(total)}
          </span>
        </div>
        <div className={`grid grid-cols-1 ${compact ? 'sm:grid-cols-2' : 'md:grid-cols-12'} gap-4 items-center`}>
          <div className={compact ? 'flex justify-center' : 'md:col-span-5 flex justify-center'}>
            <svg
              viewBox="0 0 180 180"
              className={compact ? 'w-36 h-36' : 'w-44 h-44'}
              role="img"
              aria-label={title}
            >
              {slices.map((s) => (
                <path key={s.label} d={s.path} fill={s.color} stroke="#ffffff" strokeWidth="1.5">
                  <title>{`${s.label}: ${formatMetricNumber(s.value)} (${s.sharePercent}%)`}</title>
                </path>
              ))}
              <circle cx={cx} cy={cy} r="32" fill="#ffffff" />
              <text
                x={cx}
                y={cy - 2}
                textAnchor="middle"
                fontSize="11"
                fontWeight="700"
                fill="#0f172a"
              >
                {slices.length}
              </text>
              <text x={cx} y={cy + 11} textAnchor="middle" fontSize="8.5" fill="#64748b">
                groups
              </text>
            </svg>
          </div>
          <div className={compact ? 'space-y-1.5' : 'md:col-span-7 space-y-1.5'}>
            {slices.map((s) => (
              <div key={s.label} className="flex items-center justify-between gap-2 text-xs">
                <span className="inline-flex items-center gap-2 min-w-0">
                  <span
                    className="w-2.5 h-2.5 rounded-full shrink-0"
                    style={{ backgroundColor: s.color }}
                  />
                  <span className="text-slate-700 truncate" title={s.label}>
                    {s.label}
                  </span>
                </span>
                <span className="font-mono tabular-nums text-slate-900 font-semibold shrink-0">
                  {formatMetricNumber(s.value)}{' '}
                  <span className="text-slate-400 font-normal">({s.sharePercent}%)</span>
                </span>
              </div>
            ))}
          </div>
        </div>
      </div>
    );
  }

  // LINE & AREA CHART RENDERER
  if (chartType === 'line' || chartType === 'area') {
    const isArea = chartType === 'area';
    const svgW = 460;
    const svgH = compact ? 165 : 210;
    const padL = 42;
    const padR = 18;
    const padT = 18;
    const padB = 34;
    const plotW = svgW - padL - padR;
    const plotH = svgH - padT - padB;

    const coords = points.map((pt, i) => {
      const x =
        points.length === 1
          ? padL + plotW / 2
          : padL + (i / (points.length - 1)) * plotW;
      const y = padT + plotH - (Math.max(0, pt.value) / maxPrimary) * plotH;
      return { ...pt, x, y };
    });

    const polylinePts = coords.map((c) => `${c.x},${c.y}`).join(' ');
    const areaPts = `${coords[0].x},${padT + plotH} ${polylinePts} ${coords[coords.length - 1].x},${padT + plotH}`;
    const strokeHex = isArea ? '#0284c7' : '#2563eb';
    const gradId = isArea ? 'analystAreaFill' : 'analystLineFill';

    return (
      <div className="rounded-xl bg-white border border-indigo-100 p-4 space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h4 className="text-xs sm:text-sm font-bold text-slate-900">{title}</h4>
          <span className="text-[11px] font-mono text-indigo-700">{yLabel}</span>
        </div>
        <svg viewBox={`0 0 ${svgW} ${svgH}`} className="w-full h-auto" role="img" aria-label={title}>
          <defs>
            <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={isArea ? '#0ea5e9' : '#3b82f6'} stopOpacity={isArea ? '0.45' : '0.18'} />
              <stop offset="100%" stopColor={isArea ? '#2563eb' : '#3b82f6'} stopOpacity="0.02" />
            </linearGradient>
          </defs>
          {[0, 0.25, 0.5, 0.75, 1].map((t) => {
            const y = padT + plotH * (1 - t);
            return (
              <g key={t}>
                <line x1={padL} y1={y} x2={svgW - padR} y2={y} stroke="#e2e8f0" strokeDasharray="3 3" />
                <text x={padL - 6} y={y + 3} textAnchor="end" fontSize="9" fill="#64748b">
                  {formatMetricNumber(Math.round(maxPrimary * t))}
                </text>
              </g>
            );
          })}
          {coords.length > 1 && (
            <>
              <polygon points={areaPts} fill={`url(#${gradId})`} />
              <polyline
                fill="none"
                stroke={strokeHex}
                strokeWidth="2.5"
                strokeLinejoin="round"
                strokeLinecap="round"
                points={polylinePts}
              />
            </>
          )}
          {coords.map((c) => (
            <g key={`${c.label}-${c.x}`}>
              <circle cx={c.x} cy={c.y} r="4" fill="#ffffff" stroke={strokeHex} strokeWidth="2.2">
                <title>{`${c.label}: ${formatMetricNumber(c.value)}`}</title>
              </circle>
              <text
                x={c.x}
                y={svgH - 10}
                textAnchor="middle"
                fontSize="9"
                fill="#64748b"
              >
                {truncateLabel(c.label, points.length > 7 ? 7 : 11)}
              </text>
            </g>
          ))}
        </svg>
      </div>
    );
  }

  // BAR & COMPARISON CHART RENDERER
  const svgW = 460;
  const svgH = compact ? 175 : 220;
  const padL = 44;
  const padR = 16;
  const padT = 18;
  const padB = 38;
  const plotW = svgW - padL - padR;
  const plotH = svgH - padT - padB;
  const slotW = plotW / points.length;
  const isComparison = chartType === 'comparison' && Boolean(secondaryYLabel);

  return (
    <div className="rounded-xl bg-white border border-indigo-100 p-4 space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h4 className="text-xs sm:text-sm font-bold text-slate-900">{title}</h4>
        <div className="flex items-center gap-3 text-[11px] font-medium text-slate-600">
          <span className="inline-flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-xs bg-blue-600" />
            <span>{yLabel}</span>
          </span>
          {isComparison && secondaryYLabel && (
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-xs bg-violet-600" />
              <span>{secondaryYLabel}</span>
            </span>
          )}
        </div>
      </div>
      <svg viewBox={`0 0 ${svgW} ${svgH}`} className="w-full h-auto" role="img" aria-label={title}>
        {[0, 0.25, 0.5, 0.75, 1].map((t) => {
          const y = padT + plotH * (1 - t);
          return (
            <g key={t}>
              <line x1={padL} y1={y} x2={svgW - padR} y2={y} stroke="#e2e8f0" strokeDasharray="3 3" />
              <text x={padL - 6} y={y + 3} textAnchor="end" fontSize="9" fill="#64748b">
                {formatMetricNumber(Math.round(maxPrimary * t))}
              </text>
            </g>
          );
        })}

        {points.map((pt, i) => {
          const centerX = padL + i * slotW + slotW / 2;
          const barH1 = Math.max(2, (Math.max(0, pt.value) / maxPrimary) * plotH);
          const barY1 = padT + plotH - barH1;

          if (isComparison) {
            const singleW = Math.min(20, Math.max(7, slotW * 0.34));
            const val2 = Math.max(0, pt.secondaryValue ?? 0);
            const barH2 = Math.max(2, (val2 / maxPrimary) * plotH);
            const barY2 = padT + plotH - barH2;
            return (
              <g key={`${pt.label}-${i}`}>
                <rect
                  x={centerX - singleW - 1.5}
                  y={barY1}
                  width={singleW}
                  height={barH1}
                  rx="3"
                  fill="#2563eb"
                >
                  <title>{`${pt.label} · ${yLabel}: ${formatMetricNumber(pt.value)}`}</title>
                </rect>
                <rect
                  x={centerX + 1.5}
                  y={barY2}
                  width={singleW}
                  height={barH2}
                  rx="3"
                  fill="#7c3aed"
                >
                  <title>{`${pt.label} · ${secondaryYLabel}: ${formatMetricNumber(val2)}`}</title>
                </rect>
                <text x={centerX} y={svgH - 12} textAnchor="middle" fontSize="9" fill="#64748b">
                  {truncateLabel(pt.label, points.length > 7 ? 7 : 10)}
                </text>
              </g>
            );
          }

          const barW = Math.min(34, Math.max(10, slotW * 0.56));
          return (
            <g key={`${pt.label}-${i}`}>
              <rect
                x={centerX - barW / 2}
                y={barY1}
                width={barW}
                height={barH1}
                rx="4"
                fill={CHART_PALETTE[i % CHART_PALETTE.length]}
              >
                <title>{`${pt.label}: ${formatMetricNumber(pt.value)} (${pt.sharePercent}%)`}</title>
              </rect>
              <text
                x={centerX}
                y={Math.max(padT + 9, barY1 - 4)}
                textAnchor="middle"
                fontSize="8.5"
                fontWeight="600"
                fill="#334155"
              >
                {formatMetricNumber(pt.value)}
              </text>
              <text x={centerX} y={svgH - 12} textAnchor="middle" fontSize="9" fill="#64748b">
                {truncateLabel(pt.label, points.length > 7 ? 7 : 10)}
              </text>
            </g>
          );
        })}
      </svg>
    </div>
  );
}
