import type { jsPDF } from 'jspdf';
import {
  formatMetricNumber,
  type ChartSeriesResult,
  type ColumnProfile,
  type DataQualityScoreBreakdown,
} from './dataAnalytics';

export interface RenderedChartImage {
  dataUrl: string;
  widthPx: number;
  heightPx: number;
}

const BLUE_PALETTE = [
  '#1D4ED8', // Cobalt Blue
  '#0EA5E9', // Sky Blue
  '#4F46E5', // Deep Indigo
  '#0284C7', // Ocean Blue
  '#2563EB', // Royal Blue
  '#0D9488', // Teal Accent
  '#6366F1', // Periwinkle Indigo
  '#38BDF8', // Light Cyan Blue
];

function createHiDpiCanvas(
  widthPx: number,
  heightPx: number
): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } | null {
  if (typeof document === 'undefined') return null;
  try {
    const canvas = document.createElement('canvas');
    canvas.width = widthPx;
    canvas.height = heightPx;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.imageSmoothingEnabled = true;
    return { canvas, ctx };
  } catch {
    return null;
  }
}

function finalizeCanvasImage(
  canvas: HTMLCanvasElement,
  widthPx: number,
  heightPx: number
): RenderedChartImage | null {
  try {
    const dataUrl = canvas.toDataURL('image/png', 1.0);
    if (!dataUrl || !dataUrl.startsWith('data:image/png;base64,') || dataUrl.length < 100) {
      return null;
    }
    return { dataUrl, widthPx, heightPx };
  } catch {
    return null;
  }
}

function sanitizePdfVectorText(text: string): string {
  return String(text ?? '')
    .replace(/₹/g, 'Rs.')
    .replace(/€/g, 'EUR ')
    .replace(/£/g, 'GBP ')
    .replace(/[—–]/g, '-')
    .replace(/…/g, '...')
    .replace(/[·•]/g, '|')
    .replace(/[^\x20-\x7E]/g, '');
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
  ctx.lineTo(x + radius, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

function truncateText(text: string, maxLen: number): string {
  const clean = String(text ?? '').trim();
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, Math.max(1, maxLen - 1))}…`;
}

function drawCardFrame(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  title: string,
  subtitle: string
) {
  // Crisp white card with subtle cool-blue border
  ctx.fillStyle = '#FFFFFF';
  drawRoundedRect(ctx, 2, 2, w - 4, h - 4, 18);
  ctx.fill();
  ctx.strokeStyle = '#DBEAFE';
  ctx.lineWidth = 2;
  ctx.stroke();

  // Top subtle blue header strip
  ctx.fillStyle = '#F0F6FF';
  ctx.save();
  drawRoundedRect(ctx, 3, 3, w - 6, 68, 16);
  ctx.clip();
  ctx.fillRect(3, 3, w - 6, 68);
  ctx.restore();

  // Bottom border of header strip
  ctx.strokeStyle = '#DBEAFE';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(3, 71);
  ctx.lineTo(w - 3, 71);
  ctx.stroke();

  // Title & subtitle
  ctx.fillStyle = '#0F2B5B';
  ctx.font = 'bold 22px "Segoe UI", Arial, Helvetica, sans-serif';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(truncateText(title, 62), 26, 30);

  ctx.fillStyle = '#475569';
  ctx.font = '500 14px "Segoe UI", Arial, Helvetica, sans-serif';
  ctx.fillText(truncateText(subtitle, 85), 26, 54);
}

function drawLegendItems(
  ctx: CanvasRenderingContext2D,
  items: Array<{ label: string; color: string }>,
  rightX: number,
  centerY: number
) {
  ctx.font = '600 14px "Segoe UI", Arial, Helvetica, sans-serif';
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';

  // Measure total width to right-align cleanly
  const widths = items.map((it) => 16 + 8 + ctx.measureText(truncateText(it.label, 24)).width + 18);
  const totalW = widths.reduce((a, b) => a + b, 0);
  let x = Math.max(26, rightX - totalW);

  items.forEach((it, idx) => {
    ctx.fillStyle = it.color;
    drawRoundedRect(ctx, x, centerY - 6, 13, 13, 3);
    ctx.fill();
    ctx.fillStyle = '#1E293B';
    ctx.fillText(truncateText(it.label, 24), x + 20, centerY + 1);
    x += widths[idx];
  });
}

function drawGridAndYAxis(
  ctx: CanvasRenderingContext2D,
  padL: number,
  padT: number,
  plotW: number,
  plotH: number,
  minVal: number,
  maxVal: number,
  suffix = ''
) {
  const ticks = 4;
  const span = Math.max(1e-6, maxVal - minVal);
  ctx.font = '500 13px "Segoe UI", Arial, Helvetica, sans-serif';
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';

  for (let i = 0; i <= ticks; i++) {
    const t = i / ticks;
    const val = minVal + span * t;
    const y = padT + plotH * (1 - t);
    const isZeroLine = Math.abs(val) < span * 0.01;
    ctx.strokeStyle = i === 0 || isZeroLine ? '#CBD5E1' : '#E2E8F0';
    ctx.lineWidth = i === 0 || isZeroLine ? 1.5 : 1;
    ctx.setLineDash(i === 0 || isZeroLine ? [] : [5, 5]);
    ctx.beginPath();
    ctx.moveTo(padL, y);
    ctx.lineTo(padL + plotW, y);
    ctx.stroke();

    ctx.fillStyle = '#64748B';
    ctx.fillText(`${formatMetricNumber(Math.round(val * 10) / 10)}${suffix}`, padL - 12, y);
  }
  ctx.setLineDash([]);
}

/**
 * 1. High-DPI Bar Chart PNG (supports both positive and negative values cleanly)
 */
export function renderBarChartImage(
  series: ChartSeriesResult,
  widthPx = 1120,
  heightPx = 500
): RenderedChartImage | null {
  if (!series.points || series.points.length === 0) return null;
  const setup = createHiDpiCanvas(widthPx, heightPx);
  if (!setup) return null;
  const { canvas, ctx } = setup;

  const points = series.points.slice(0, 12);
  const rawMin = Math.min(0, ...points.map((p) => p.value));
  const rawMax = Math.max(0, ...points.map((p) => p.value));
  const minVal = rawMin < 0 ? rawMin * 1.15 : 0;
  const maxVal = rawMax > 0 ? rawMax * 1.15 : rawMin < 0 ? 0 : 1;
  const span = Math.max(1e-6, maxVal - minVal);

  drawCardFrame(
    ctx,
    widthPx,
    heightPx,
    series.title,
    `${series.yLabel} grouped by ${series.xLabel} · Total: ${formatMetricNumber(series.totalValue)}`
  );
  drawLegendItems(ctx, [{ label: series.yLabel, color: '#1D4ED8' }], widthPx - 18, 38);

  const padL = 94;
  const padR = 34;
  const padT = 104;
  const padB = 78;
  const plotW = widthPx - padL - padR;
  const plotH = heightPx - padT - padB;

  drawGridAndYAxis(ctx, padL, padT, plotW, plotH, minVal, maxVal);

  const zeroY = padT + plotH - ((0 - minVal) / span) * plotH;
  if (minVal < 0) {
    ctx.strokeStyle = '#94A3B8';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(padL, zeroY);
    ctx.lineTo(padL + plotW, zeroY);
    ctx.stroke();
  }

  const slotW = plotW / points.length;
  const barW = Math.min(62, Math.max(18, slotW * 0.56));

  points.forEach((pt, idx) => {
    const cx = padL + idx * slotW + slotW / 2;
    const valY = padT + plotH - ((pt.value - minVal) / span) * plotH;
    const isNeg = pt.value < 0;
    const y = isNeg ? zeroY : valY;
    const h = Math.max(4, Math.abs(zeroY - valY));
    const x = cx - barW / 2;

    const grad = ctx.createLinearGradient(0, y, 0, y + h);
    if (isNeg) {
      grad.addColorStop(0, '#F87171');
      grad.addColorStop(1, '#DC2626');
    } else {
      const baseColor = BLUE_PALETTE[idx % BLUE_PALETTE.length];
      grad.addColorStop(0, baseColor);
      grad.addColorStop(1, '#60A5FA');
    }

    ctx.fillStyle = grad;
    drawRoundedRect(ctx, x, y, barW, h, 7);
    ctx.fill();

    // Value label above positive bar / below negative bar
    ctx.fillStyle = isNeg ? '#991B1B' : '#0F172A';
    ctx.font = 'bold 13px "Segoe UI", Arial, Helvetica, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = isNeg ? 'top' : 'bottom';
    ctx.fillText(formatMetricNumber(pt.value), cx, isNeg ? y + h + 6 : y - 7);

    // X-axis label
    ctx.fillStyle = '#334155';
    ctx.font = '500 13px "Segoe UI", Arial, Helvetica, sans-serif';
    ctx.textBaseline = 'top';
    const maxChars = points.length > 8 ? 9 : 13;
    ctx.fillText(truncateText(pt.label, maxChars), cx, padT + plotH + 12);
  });

  // X-axis title
  ctx.fillStyle = '#64748B';
  ctx.font = '600 13px "Segoe UI", Arial, Helvetica, sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText(series.xLabel, padL + plotW / 2, heightPx - 24);

  return finalizeCanvasImage(canvas, widthPx, heightPx);
}

/**
 * 2. High-DPI Pie / Donut Chart PNG with Right-Side Legend & Share Breakdown
 */
export function renderPieChartImage(
  series: ChartSeriesResult,
  widthPx = 1120,
  heightPx = 480
): RenderedChartImage | null {
  if (!series.points || series.points.length === 0) return null;
  const setup = createHiDpiCanvas(widthPx, heightPx);
  if (!setup) return null;
  const { canvas, ctx } = setup;

  const points = series.points.slice(0, 8);
  const total = points.reduce((acc, p) => acc + Math.max(0, p.value), 0) || 1;

  drawCardFrame(
    ctx,
    widthPx,
    heightPx,
    series.title,
    `Proportional distribution of ${series.yLabel} across ${points.length} ${series.xLabel} segments`
  );

  const cx = Math.round(widthPx * 0.27);
  const cy = Math.round(heightPx * 0.57);
  const outerR = Math.min(155, Math.round(heightPx * 0.33));
  const innerR = Math.round(outerR * 0.56);

  let startAngle = -Math.PI / 2;
  points.forEach((pt, idx) => {
    const val = Math.max(0, pt.value);
    const sliceAngle = (val / total) * Math.PI * 2;
    const endAngle = startAngle + sliceAngle;
    const color = BLUE_PALETTE[idx % BLUE_PALETTE.length];

    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.arc(cx, cy, outerR, startAngle, endAngle);
    ctx.closePath();
    ctx.fillStyle = color;
    ctx.fill();
    ctx.strokeStyle = '#FFFFFF';
    ctx.lineWidth = 3;
    ctx.stroke();

    // Percentage callout inside larger slices
    const pct = Math.round((val / total) * 1000) / 10;
    if (pct >= 7) {
      const midAngle = startAngle + sliceAngle / 2;
      const labelR = innerR + (outerR - innerR) * 0.52;
      const lx = cx + Math.cos(midAngle) * labelR;
      const ly = cy + Math.sin(midAngle) * labelR;
      ctx.fillStyle = '#FFFFFF';
      ctx.font = 'bold 13px "Segoe UI", Arial, Helvetica, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(`${Math.round(pct)}%`, lx, ly);
    }

    startAngle = endAngle;
  });

  // Donut inner cutout
  ctx.beginPath();
  ctx.arc(cx, cy, innerR, 0, Math.PI * 2);
  ctx.fillStyle = '#FFFFFF';
  ctx.fill();

  // Center total label
  ctx.fillStyle = '#0F2B5B';
  ctx.font = 'bold 26px "Segoe UI", Arial, Helvetica, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(formatMetricNumber(total), cx, cy - 8);
  ctx.fillStyle = '#64748B';
  ctx.font = '600 13px "Segoe UI", Arial, Helvetica, sans-serif';
  ctx.fillText(truncateText(series.yLabel, 18), cx, cy + 18);

  // Structured Right-Hand Legend Table
  const legX = Math.round(widthPx * 0.5);
  const legW = widthPx - legX - 34;
  let legY = 104;

  // Legend Header
  ctx.fillStyle = '#F8FAFC';
  drawRoundedRect(ctx, legX, legY, legW, 34, 8);
  ctx.fill();
  ctx.fillStyle = '#475569';
  ctx.font = 'bold 13px "Segoe UI", Arial, Helvetica, sans-serif';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText('Segment', legX + 14, legY + 17);
  ctx.textAlign = 'right';
  ctx.fillText('Value', legX + legW - 96, legY + 17);
  ctx.fillText('Share', legX + legW - 14, legY + 17);

  legY += 42;
  const rowH = Math.min(40, Math.floor((heightPx - legY - 22) / Math.max(1, points.length)));

  points.forEach((pt, idx) => {
    const color = BLUE_PALETTE[idx % BLUE_PALETTE.length];
    const pct = Math.round((Math.max(0, pt.value) / total) * 1000) / 10;

    if (idx % 2 === 1) {
      ctx.fillStyle = '#F8FAFC';
      drawRoundedRect(ctx, legX, legY, legW, rowH - 2, 6);
      ctx.fill();
    }

    ctx.fillStyle = color;
    drawRoundedRect(ctx, legX + 12, legY + rowH / 2 - 7, 14, 14, 4);
    ctx.fill();

    ctx.fillStyle = '#0F172A';
    ctx.font = '600 14px "Segoe UI", Arial, Helvetica, sans-serif';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(truncateText(pt.label, 24), legX + 36, legY + rowH / 2);

    ctx.fillStyle = '#1E293B';
    ctx.font = '600 14px "Segoe UI", Arial, Helvetica, sans-serif';
    ctx.textAlign = 'right';
    ctx.fillText(formatMetricNumber(pt.value), legX + legW - 96, legY + rowH / 2);

    ctx.fillStyle = '#1D4ED8';
    ctx.font = 'bold 14px "Segoe UI", Arial, Helvetica, sans-serif';
    ctx.fillText(`${pct}%`, legX + legW - 14, legY + rowH / 2);

    legY += rowH;
  });

  return finalizeCanvasImage(canvas, widthPx, heightPx);
}

/**
 * 3. High-DPI Line Chart OR Area Chart PNG
 */
export function renderLineOrAreaChartImage(
  series: ChartSeriesResult,
  mode: 'line' | 'area',
  widthPx = 1120,
  heightPx = 480
): RenderedChartImage | null {
  if (!series.points || series.points.length === 0) return null;
  const setup = createHiDpiCanvas(widthPx, heightPx);
  if (!setup) return null;
  const { canvas, ctx } = setup;

  const points = series.points.slice(0, 14);
  const rawMin = Math.min(0, ...points.map((p) => p.value));
  const rawMax = Math.max(0, ...points.map((p) => p.value));
  const minVal = rawMin < 0 ? rawMin * 1.18 : 0;
  const maxVal = rawMax > 0 ? rawMax * 1.18 : rawMin < 0 ? 0 : 1;
  const span = Math.max(1e-6, maxVal - minVal);

  drawCardFrame(
    ctx,
    widthPx,
    heightPx,
    series.title,
    `${mode === 'area' ? 'Filled Area Progression' : 'Trend Line'} · ${series.yLabel} by ${series.xLabel}`
  );
  drawLegendItems(
    ctx,
    [{ label: series.yLabel, color: mode === 'area' ? '#0EA5E9' : '#1D4ED8' }],
    widthPx - 18,
    38
  );

  const padL = 94;
  const padR = 44;
  const padT = 104;
  const padB = 76;
  const plotW = widthPx - padL - padR;
  const plotH = heightPx - padT - padB;

  drawGridAndYAxis(ctx, padL, padT, plotW, plotH, minVal, maxVal);
  const zeroY = padT + plotH - ((0 - minVal) / span) * plotH;

  const coords = points.map((pt, idx) => {
    const x =
      points.length === 1
        ? padL + plotW / 2
        : padL + (idx / (points.length - 1)) * plotW;
    const y = padT + plotH - ((pt.value - minVal) / span) * plotH;
    return { ...pt, x, y };
  });

  // Area fill (rich blue gradient for area chart, ultra-light tint for line chart)
  if (coords.length > 1) {
    ctx.beginPath();
    ctx.moveTo(coords[0].x, zeroY);
    coords.forEach((c) => ctx.lineTo(c.x, c.y));
    ctx.lineTo(coords[coords.length - 1].x, zeroY);
    ctx.closePath();

    const grad = ctx.createLinearGradient(0, padT, 0, padT + plotH);
    if (mode === 'area') {
      grad.addColorStop(0, 'rgba(14, 165, 233, 0.42)');
      grad.addColorStop(0.6, 'rgba(37, 99, 235, 0.16)');
      grad.addColorStop(1, 'rgba(37, 99, 235, 0.02)');
    } else {
      grad.addColorStop(0, 'rgba(29, 78, 216, 0.12)');
      grad.addColorStop(1, 'rgba(29, 78, 216, 0.0)');
    }
    ctx.fillStyle = grad;
    ctx.fill();

    // Crisp stroke path
    ctx.beginPath();
    coords.forEach((c, idx) => {
      if (idx === 0) ctx.moveTo(c.x, c.y);
      else ctx.lineTo(c.x, c.y);
    });
    ctx.strokeStyle = mode === 'area' ? '#0284C7' : '#1D4ED8';
    ctx.lineWidth = 3.5;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.stroke();
  }

  // Data nodes + value labels + x labels
  coords.forEach((c) => {
    ctx.beginPath();
    ctx.arc(c.x, c.y, 6.5, 0, Math.PI * 2);
    ctx.fillStyle = '#FFFFFF';
    ctx.fill();
    ctx.strokeStyle = mode === 'area' ? '#0284C7' : '#1D4ED8';
    ctx.lineWidth = 3;
    ctx.stroke();

    ctx.fillStyle = '#0F172A';
    ctx.font = 'bold 13px "Segoe UI", Arial, Helvetica, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'bottom';
    ctx.fillText(formatMetricNumber(c.value), c.x, c.y - 11);

    ctx.fillStyle = '#334155';
    ctx.font = '500 12.5px "Segoe UI", Arial, Helvetica, sans-serif';
    ctx.textBaseline = 'top';
    ctx.fillText(truncateText(c.label, points.length > 8 ? 8 : 12), c.x, padT + plotH + 12);
  });

  ctx.fillStyle = '#64748B';
  ctx.font = '600 13px "Segoe UI", Arial, Helvetica, sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText(series.xLabel, padL + plotW / 2, heightPx - 22);

  return finalizeCanvasImage(canvas, widthPx, heightPx);
}

/**
 * 4. High-DPI Grouped Comparison Chart PNG (Before vs After Cleaning OR Dual Metric Comparison)
 */
export function renderComparisonChartImage(
  series: ChartSeriesResult,
  options?: {
    primaryColor?: string;
    secondaryColor?: string;
    valueSuffix?: string;
    maxAxisOverride?: number;
    widthPx?: number;
    heightPx?: number;
  }
): RenderedChartImage | null {
  if (!series.points || series.points.length === 0) return null;
  const widthPx = options?.widthPx ?? 1120;
  const heightPx = options?.heightPx ?? 480;
  const setup = createHiDpiCanvas(widthPx, heightPx);
  if (!setup) return null;
  const { canvas, ctx } = setup;

  const points = series.points.slice(0, 10);
  const primaryColor = options?.primaryColor ?? '#94A3B8';
  const secondaryColor = options?.secondaryColor ?? '#1D4ED8';
  const suffix = options?.valueSuffix ?? '';

  const rawMin = Math.min(
    0,
    ...points.map((p) => Math.min(p.value, p.secondaryValue ?? 0))
  );
  const rawMax = Math.max(
    0,
    ...points.map((p) => Math.max(p.value, p.secondaryValue ?? 0))
  );
  const minVal = rawMin < 0 ? rawMin * 1.18 : 0;
  const maxVal = options?.maxAxisOverride ?? (rawMax > 0 ? rawMax * 1.18 : 1);
  const span = Math.max(1e-6, maxVal - minVal);

  drawCardFrame(
    ctx,
    widthPx,
    heightPx,
    series.title,
    `Side-by-side comparison across ${points.length} ${series.xLabel} dimensions`
  );
  drawLegendItems(
    ctx,
    [
      { label: series.yLabel, color: primaryColor },
      { label: series.secondaryYLabel || 'After', color: secondaryColor },
    ],
    widthPx - 18,
    38
  );

  const padL = 90;
  const padR = 34;
  const padT = 104;
  const padB = 76;
  const plotW = widthPx - padL - padR;
  const plotH = heightPx - padT - padB;

  drawGridAndYAxis(ctx, padL, padT, plotW, plotH, minVal, maxVal, suffix);
  const zeroY = padT + plotH - ((0 - minVal) / span) * plotH;

  const slotW = plotW / points.length;
  const barW = Math.min(44, Math.max(14, slotW * 0.28));
  const pairGap = 8;

  points.forEach((pt, idx) => {
    const cx = padL + idx * slotW + slotW / 2;
    const v1 = pt.value;
    const v2 = pt.secondaryValue ?? 0;

    const valY1 = padT + plotH - ((v1 - minVal) / span) * plotH;
    const valY2 = padT + plotH - ((v2 - minVal) / span) * plotH;
    const h1 = Math.max(3, Math.abs(zeroY - valY1));
    const h2 = Math.max(3, Math.abs(zeroY - valY2));

    const x1 = cx - barW - pairGap / 2;
    const x2 = cx + pairGap / 2;
    const y1 = v1 < 0 ? zeroY : valY1;
    const y2 = v2 < 0 ? zeroY : valY2;

    // Primary bar
    ctx.fillStyle = primaryColor;
    drawRoundedRect(ctx, x1, y1, barW, h1, 6);
    ctx.fill();

    // Secondary bar
    ctx.fillStyle = secondaryColor;
    drawRoundedRect(ctx, x2, y2, barW, h2, 6);
    ctx.fill();

    // Value labels
    ctx.font = 'bold 12px "Segoe UI", Arial, Helvetica, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillStyle = '#475569';
    ctx.textBaseline = v1 < 0 ? 'top' : 'bottom';
    ctx.fillText(`${formatMetricNumber(v1)}${suffix}`, x1 + barW / 2, v1 < 0 ? y1 + h1 + 5 : y1 - 6);
    ctx.fillStyle = '#0F2B5B';
    ctx.textBaseline = v2 < 0 ? 'top' : 'bottom';
    ctx.fillText(`${formatMetricNumber(v2)}${suffix}`, x2 + barW / 2, v2 < 0 ? y2 + h2 + 5 : y2 - 6);

    // X label
    ctx.fillStyle = '#334155';
    ctx.font = '600 13px "Segoe UI", Arial, Helvetica, sans-serif';
    ctx.textBaseline = 'top';
    ctx.fillText(truncateText(pt.label, 14), cx, padT + plotH + 14);
  });

  ctx.fillStyle = '#64748B';
  ctx.font = '600 13px "Segoe UI", Arial, Helvetica, sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText(series.xLabel, padL + plotW / 2, heightPx - 22);

  return finalizeCanvasImage(canvas, widthPx, heightPx);
}

/**
 * 5. High-DPI Data Quality Score Radial Gauge + 5-Factor Breakdown PNG
 */
export function renderQualityGaugeImage(
  quality: DataQualityScoreBreakdown,
  baselineScore?: number | null,
  widthPx = 1120,
  heightPx = 390
): RenderedChartImage | null {
  const setup = createHiDpiCanvas(widthPx, heightPx);
  if (!setup) return null;
  const { canvas, ctx } = setup;

  const deltaText =
    typeof baselineScore === 'number' && baselineScore !== quality.score
      ? ` (${quality.score - baselineScore > 0 ? '+' : ''}${quality.score - baselineScore} pts vs original)`
      : '';

  drawCardFrame(
    ctx,
    widthPx,
    heightPx,
    'Data Quality Score & Readiness Assessment',
    `Composite score computed from actual dataset rows: ${quality.score}/100 · ${quality.grade}${deltaText}`
  );

  // Left radial ring gauge
  const cx = 210;
  const cy = 232;
  const radius = 104;
  const strokeW = 24;

  // Track ring
  ctx.beginPath();
  ctx.arc(cx, cy, radius, 0, Math.PI * 2);
  ctx.strokeStyle = '#E2E8F0';
  ctx.lineWidth = strokeW;
  ctx.stroke();

  // Score arc
  const scoreColor =
    quality.score >= 85 ? '#1D4ED8' : quality.score >= 65 ? '#0EA5E9' : '#F59E0B';
  const endAngle = -Math.PI / 2 + (Math.max(0, Math.min(100, quality.score)) / 100) * Math.PI * 2;
  ctx.beginPath();
  ctx.arc(cx, cy, radius, -Math.PI / 2, endAngle);
  ctx.strokeStyle = scoreColor;
  ctx.lineWidth = strokeW;
  ctx.lineCap = 'round';
  ctx.stroke();

  // Center score typography
  ctx.fillStyle = '#0F2B5B';
  ctx.font = 'bold 46px "Segoe UI", Arial, Helvetica, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(`${quality.score}`, cx, cy - 12);

  ctx.fillStyle = '#64748B';
  ctx.font = '600 15px "Segoe UI", Arial, Helvetica, sans-serif';
  ctx.fillText('out of 100', cx, cy + 20);

  ctx.fillStyle = scoreColor;
  ctx.font = 'bold 15px "Segoe UI", Arial, Helvetica, sans-serif';
  ctx.fillText(quality.grade.toUpperCase(), cx, cy + 44);

  // Right-side 5 horizontal quality bars
  const bars = [
    { label: 'Completeness (Populated Cells)', value: quality.completenessScore, color: '#1D4ED8' },
    { label: 'Uniqueness (Duplicate-Free Rows)', value: quality.uniquenessScore, color: '#2563EB' },
    { label: 'Validity (Type & Format Integrity)', value: quality.validityScore, color: '#0EA5E9' },
    { label: 'Consistency (Whitespace & Casing)', value: quality.consistencyScore, color: '#4F46E5' },
    {
      label: `AI Analytical Confidence (${quality.aiConfidenceLabel})`,
      value: quality.aiConfidencePercent,
      color: '#10B981',
    },
  ];

  const barX = 400;
  const barW = widthPx - barX - 96;
  let curY = 104;
  const stepY = 54;

  bars.forEach((b) => {
    ctx.fillStyle = '#1E293B';
    ctx.font = '600 14.5px "Segoe UI", Arial, Helvetica, sans-serif';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'bottom';
    ctx.fillText(b.label, barX, curY + 14);

    ctx.fillStyle = '#0F2B5B';
    ctx.font = 'bold 15px "Segoe UI", Arial, Helvetica, sans-serif';
    ctx.textAlign = 'right';
    ctx.fillText(`${b.value}%`, barX + barW + 64, curY + 14);

    // Track
    ctx.fillStyle = '#EFF6FF';
    drawRoundedRect(ctx, barX, curY + 21, barW, 14, 7);
    ctx.fill();

    // Fill
    const fillW = Math.max(10, (Math.max(0, Math.min(100, b.value)) / 100) * barW);
    ctx.fillStyle = b.color;
    drawRoundedRect(ctx, barX, curY + 21, fillW, 14, 7);
    ctx.fill();

    curY += stepY;
  });

  return finalizeCanvasImage(canvas, widthPx, heightPx);
}

/**
 * 6. High-DPI Statistical Analysis Visualization PNG
 * - For numeric datasets: Visual Min–Max distribution range bars with Median diamond & Average circle per numeric column.
 * - For categorical/text-only datasets: Populated % vs Missing % column health bar chart across columns.
 */
export function renderStatisticalChartImage(
  profiles: ColumnProfile[],
  widthPx = 1120,
  heightPx = 470
): RenderedChartImage | null {
  if (!profiles || profiles.length === 0) return null;
  const setup = createHiDpiCanvas(widthPx, heightPx);
  if (!setup) return null;
  const { canvas, ctx } = setup;

  const numericCols = profiles
    .filter(
      (p) =>
        (p.detectedType === 'number' || p.detectedType === 'currency') &&
        p.min !== null &&
        p.max !== null &&
        p.average !== null &&
        p.median !== null
    )
    .slice(0, 7);

  if (numericCols.length > 0) {
    drawCardFrame(
      ctx,
      widthPx,
      heightPx,
      'Statistical Analysis — Distribution Range (Min · Median · Mean · Max)',
      `Exact spread and central tendency computed across ${numericCols.length} numeric column${numericCols.length === 1 ? '' : 's'}`
    );
    drawLegendItems(
      ctx,
      [
        { label: 'Min–Max Range', color: '#93C5FD' },
        { label: 'Average (Mean)', color: '#1D4ED8' },
        { label: 'Median', color: '#0D9488' },
      ],
      widthPx - 18,
      38
    );

    const padL = 190;
    const padR = 135;
    const padT = 108;
    const padB = 42;
    const plotW = widthPx - padL - padR;
    const plotH = heightPx - padT - padB;
    const rowH = plotH / numericCols.length;

    numericCols.forEach((col, idx) => {
      const cy = padT + idx * rowH + rowH / 2;
      const minV = col.min!;
      const maxV = col.max!;
      const avgV = col.average!;
      const medV = col.median!;
      const span = Math.max(1e-6, maxV - minV);

      // Subtle alternating row band
      if (idx % 2 === 0) {
        ctx.fillStyle = '#F8FAFC';
        drawRoundedRect(ctx, 20, padT + idx * rowH + 4, widthPx - 40, rowH - 8, 8);
        ctx.fill();
      }

      // Column label on left
      ctx.fillStyle = '#0F172A';
      ctx.font = 'bold 14px "Segoe UI", Arial, Helvetica, sans-serif';
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      ctx.fillText(truncateText(col.name, 18), padL - 20, cy - 8);
      ctx.fillStyle = '#64748B';
      ctx.font = '500 11.5px "Segoe UI", Arial, Helvetica, sans-serif';
      ctx.fillText(
        `Min: ${formatMetricNumber(minV)} · Max: ${formatMetricNumber(maxV)}`,
        padL - 20,
        cy + 11
      );

      // Range bar track (normalized 0..1 per column for clear cross-scale comparison)
      const barY = cy - 7;
      ctx.fillStyle = '#DBEAFE';
      drawRoundedRect(ctx, padL, barY, plotW, 14, 7);
      ctx.fill();

      // Min & Max endpoint caps
      ctx.fillStyle = '#2563EB';
      ctx.fillRect(padL, cy - 11, 3, 22);
      ctx.fillRect(padL + plotW - 3, cy - 11, 3, 22);

      // Median diamond
      const medRatio = maxV === minV ? 0.5 : (medV - minV) / span;
      const medX = padL + medRatio * plotW;
      ctx.save();
      ctx.translate(medX, cy);
      ctx.rotate(Math.PI / 4);
      ctx.fillStyle = '#0D9488';
      ctx.fillRect(-7, -7, 14, 14);
      ctx.strokeStyle = '#FFFFFF';
      ctx.lineWidth = 2;
      ctx.strokeRect(-7, -7, 14, 14);
      ctx.restore();

      // Mean circle
      const avgRatio = maxV === minV ? 0.5 : (avgV - minV) / span;
      const avgX = padL + avgRatio * plotW;
      ctx.beginPath();
      ctx.arc(avgX, cy, 8, 0, Math.PI * 2);
      ctx.fillStyle = '#1D4ED8';
      ctx.fill();
      ctx.strokeStyle = '#FFFFFF';
      ctx.lineWidth = 2.5;
      ctx.stroke();

      // Right-hand exact summary readout
      ctx.fillStyle = '#0F2B5B';
      ctx.font = 'bold 12.5px "Segoe UI", Arial, Helvetica, sans-serif';
      ctx.textAlign = 'left';
      ctx.fillText(`Avg: ${formatMetricNumber(avgV)}`, padL + plotW + 16, cy - 8);
      ctx.fillStyle = '#0D9488';
      ctx.font = '600 12px "Segoe UI", Arial, Helvetica, sans-serif';
      ctx.fillText(`Med: ${formatMetricNumber(medV)}`, padL + plotW + 16, cy + 10);
    });

    return finalizeCanvasImage(canvas, widthPx, heightPx);
  }

  // Fallback for text/categorical-only datasets: Column Completeness & Uniqueness Statistical Chart
  const cols = profiles.slice(0, 8);
  const compSeries: ChartSeriesResult = {
    chartType: 'comparison',
    title: 'Statistical Column Profile — Completeness % vs. Uniqueness %',
    xLabel: 'Column',
    yLabel: 'Populated (%)',
    secondaryYLabel: 'Unique Ratio (%)',
    totalValue: cols.length,
    points: cols.map((c) => {
      const totalRows = Math.max(1, c.nonEmptyCount + c.missingCount);
      const popPct = Math.round((c.nonEmptyCount / totalRows) * 100);
      const uniqPct = Math.round((c.uniqueCount / Math.max(1, c.nonEmptyCount)) * 100);
      return {
        label: c.name,
        value: popPct,
        secondaryValue: Math.min(100, uniqPct),
        count: totalRows,
        sharePercent: 0,
      };
    }),
  };

  return renderComparisonChartImage(compSeries, {
    primaryColor: '#1D4ED8',
    secondaryColor: '#0EA5E9',
    valueSuffix: '%',
    maxAxisOverride: 115,
    widthPx,
    heightPx,
  });
}

/**
 * Native jsPDF Vector Chart Fallback (used when HTML5 Canvas is unavailable, e.g., headless Node/Vitest).
 * Guarantees embedded real charts with titles, axes, legends, pie segments, and values in EVERY environment.
 */
export function drawVectorChartFallback(
  doc: jsPDF,
  title: string,
  points: Array<{ label: string; value: number; secondaryValue?: number }>,
  rect: { x: number; y: number; w: number; h: number },
  options?: {
    kind?: 'bar' | 'line' | 'area' | 'pie' | 'comparison';
    primaryLabel?: string;
    secondaryLabel?: string;
  }
) {
  const { x, y, w, h } = rect;
  const kind = options?.kind || 'bar';

  // Card frame
  doc.setFillColor(255, 255, 255);
  doc.setDrawColor(219, 234, 254);
  doc.setLineWidth(0.8);
  doc.roundedRect(x, y, w, h, 6, 6, 'FD');

  // Header strip
  doc.setFillColor(240, 246, 255);
  doc.roundedRect(x, y, w, 24, 6, 6, 'F');
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9.5);
  doc.setTextColor(15, 43, 91);
  doc.text(sanitizePdfVectorText(truncateText(title, 65)), x + 10, y + 15);

  const slice = points.slice(0, 8);
  if (slice.length === 0) return;

  const VECTOR_RGB: Array<[number, number, number]> = [
    [29, 78, 216],
    [14, 165, 233],
    [79, 70, 229],
    [2, 132, 199],
    [37, 99, 235],
    [13, 148, 136],
    [99, 102, 241],
    [56, 189, 248],
  ];

  // Pie / Proportional Share fallback: 100% stacked visual bar + color-coded share legend table
  if (kind === 'pie') {
    const total = slice.reduce((acc, p) => acc + Math.max(0, p.value), 0) || 1;
    const barX = x + 16;
    const barY = y + 38;
    const barW = w - 32;
    const barH = 22;
    let curX = barX;

    slice.forEach((p, idx) => {
      const share = Math.max(0, p.value) / total;
      const segW = Math.max(2, share * barW);
      const [r, g, b] = VECTOR_RGB[idx % VECTOR_RGB.length];
      doc.setFillColor(r, g, b);
      doc.rect(curX, barY, Math.min(segW, barX + barW - curX), barH, 'F');
      curX += segW;
    });

    // Structured legend rows underneath
    let ly = barY + barH + 18;
    const rowStep = Math.min(18, Math.max(12, (h - 86) / Math.max(1, slice.length)));
    slice.forEach((p, idx) => {
      const [r, g, b] = VECTOR_RGB[idx % VECTOR_RGB.length];
      const pct = Math.round((Math.max(0, p.value) / total) * 1000) / 10;
      doc.setFillColor(r, g, b);
      doc.roundedRect(barX, ly - 7, 8, 8, 2, 2, 'F');
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(8);
      doc.setTextColor(15, 23, 42);
      doc.text(sanitizePdfVectorText(truncateText(p.label, 28)), barX + 14, ly);

      doc.setFont('helvetica', 'normal');
      doc.setTextColor(71, 85, 105);
      doc.text(formatMetricNumber(p.value), x + w - 62, ly, { align: 'right' });

      doc.setFont('helvetica', 'bold');
      doc.setTextColor(29, 78, 216);
      doc.text(`${pct}%`, x + w - 16, ly, { align: 'right' });
      ly += rowStep;
    });
    return;
  }

  const plotX = x + 42;
  const plotY = y + 38;
  const plotW = w - 58;
  const plotH = h - 64;
  const rawMin = Math.min(0, ...slice.map((p) => Math.min(p.value, p.secondaryValue ?? 0)));
  const rawMax = Math.max(1, ...slice.map((p) => Math.max(p.value, p.secondaryValue ?? 0)));
  const span = Math.max(1e-6, rawMax - rawMin);
  const zeroY = plotY + plotH - ((0 - rawMin) / span) * plotH;

  // Baseline axis + subtle top gridline
  doc.setDrawColor(226, 232, 240);
  doc.setLineWidth(0.5);
  doc.line(plotX, plotY, plotX + plotW, plotY);
  doc.setDrawColor(203, 213, 225);
  doc.setLineWidth(0.7);
  doc.line(plotX, zeroY, plotX + plotW, zeroY);

  if (kind === 'line' || kind === 'area') {
    const coords = slice.map((p, i) => ({
      px: slice.length === 1 ? plotX + plotW / 2 : plotX + (i / (slice.length - 1)) * plotW,
      py: plotY + plotH - ((p.value - rawMin) / span) * plotH,
      label: p.label,
      value: p.value,
    }));

    if (kind === 'area' && coords.length > 1) {
      doc.setFillColor(219, 234, 254);
      for (let i = 1; i < coords.length; i++) {
        const x1 = coords[i - 1].px;
        const y1 = coords[i - 1].py;
        const x2 = coords[i].px;
        const y2 = coords[i].py;
        const topY = Math.min(y1, y2);
        doc.rect(x1, topY, x2 - x1, Math.max(1, zeroY - topY), 'F');
      }
    }

    doc.setDrawColor(kind === 'area' ? 2 : 29, kind === 'area' ? 132 : 78, kind === 'area' ? 199 : 216);
    doc.setLineWidth(1.6);
    for (let i = 1; i < coords.length; i++) {
      doc.line(coords[i - 1].px, coords[i - 1].py, coords[i].px, coords[i].py);
    }
    coords.forEach((c) => {
      doc.setFillColor(29, 78, 216);
      doc.circle(c.px, c.py, 2.5, 'F');
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(6.8);
      doc.setTextColor(15, 23, 42);
      doc.text(formatMetricNumber(c.value), c.px, c.py - 5, { align: 'center' });
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(7);
      doc.setTextColor(51, 65, 85);
      doc.text(sanitizePdfVectorText(truncateText(c.label, 9)), c.px, plotY + plotH + 11, {
        align: 'center',
      });
    });
  } else {
    const slotW = plotW / slice.length;
    const isComp = kind === 'comparison' && slice.some((p) => p.secondaryValue !== undefined);
    const barW = Math.min(isComp ? 16 : 26, slotW * (isComp ? 0.34 : 0.55));
    slice.forEach((p, idx) => {
      const cx = plotX + idx * slotW + slotW / 2;
      const valY1 = plotY + plotH - ((p.value - rawMin) / span) * plotH;
      const bh = Math.max(2, Math.abs(zeroY - valY1));
      const by1 = p.value < 0 ? zeroY : valY1;
      doc.setFillColor(isComp ? 148 : 29, isComp ? 163 : 78, isComp ? 184 : 216);
      const bx = isComp ? cx - barW - 1.5 : cx - barW / 2;
      doc.rect(bx, by1, barW, bh, 'F');

      doc.setFont('helvetica', 'bold');
      doc.setFontSize(6.5);
      doc.setTextColor(15, 23, 42);
      doc.text(formatMetricNumber(p.value), bx + barW / 2, p.value < 0 ? by1 + bh + 7 : by1 - 3, {
        align: 'center',
      });

      if (isComp && p.secondaryValue !== undefined) {
        const valY2 = plotY + plotH - ((p.secondaryValue - rawMin) / span) * plotH;
        const bh2 = Math.max(2, Math.abs(zeroY - valY2));
        const by2 = p.secondaryValue < 0 ? zeroY : valY2;
        doc.setFillColor(29, 78, 216);
        doc.rect(cx + 1.5, by2, barW, bh2, 'F');
        doc.text(
          formatMetricNumber(p.secondaryValue),
          cx + 1.5 + barW / 2,
          p.secondaryValue < 0 ? by2 + bh2 + 7 : by2 - 3,
          { align: 'center' }
        );
      }
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(7);
      doc.setTextColor(51, 65, 85);
      doc.text(sanitizePdfVectorText(truncateText(p.label, 10)), cx, plotY + plotH + 11, {
        align: 'center',
      });
    });
  }
}
