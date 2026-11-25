import React, { useMemo, useRef, useState } from 'react';
import { Download, Maximize2, Minimize2 } from 'lucide-react';
import type { SupportFlowchart as SupportFlowchartData, SupportFlowchartNode } from '../types';
import { triggerCrossPlatformDownload } from '../services/exportService';

interface SupportFlowchartProps {
  flowchart: SupportFlowchartData;
}

interface PositionedNode {
  node: SupportFlowchartNode;
  x: number;
  y: number;
  width: number;
  height: number;
  lines: string[];
}

function wrapLabel(label: string, maxCharsPerLine = 22): string[] {
  const words = label.trim().split(/\s+/);
  const lines: string[] = [];
  let current = '';

  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word;
    if (candidate.length <= maxCharsPerLine) {
      current = candidate;
    } else {
      if (current) lines.push(current);
      current = word.length > maxCharsPerLine ? `${word.slice(0, maxCharsPerLine - 1)}…` : word;
    }
    if (lines.length === 3) break;
  }
  if (current && lines.length < 3) {
    lines.push(current);
  }
  return lines.length > 0 ? lines : [label.slice(0, maxCharsPerLine)];
}

function getNodeColors(kind: SupportFlowchartNode['kind']): {
  fill: string;
  stroke: string;
  text: string;
  badge: string;
} {
  switch (kind) {
    case 'start':
      return { fill: '#EFF6FF', stroke: '#2563EB', text: '#1E3A8A', badge: 'START' };
    case 'decision':
      return { fill: '#FFFBEB', stroke: '#D97706', text: '#78350F', badge: 'CHECK' };
    case 'error':
      return { fill: '#FEF2F2', stroke: '#DC2626', text: '#7F1D1D', badge: 'ISSUE' };
    case 'success':
      return { fill: '#ECFDF5', stroke: '#059669', text: '#064E3B', badge: 'FIXED' };
    default:
      return { fill: '#FFFFFF', stroke: '#475569', text: '#0F172A', badge: 'STEP' };
  }
}

export function SupportFlowchart({ flowchart }: SupportFlowchartProps) {
  const [expanded, setExpanded] = useState(false);
  const svgRef = useRef<SVGSVGElement>(null);

  const layout = useMemo(() => {
    const nodes = flowchart.nodes;
    const edges = flowchart.edges;

    // Build adjacency and in-degree maps for layered topological placement
    const outMap = new Map<string, string[]>();
    const inDegree = new Map<string, number>();
    nodes.forEach((n) => {
      outMap.set(n.id, []);
      inDegree.set(n.id, 0);
    });
    edges.forEach((e) => {
      if (outMap.has(e.from) && inDegree.has(e.to)) {
        outMap.get(e.from)!.push(e.to);
        inDegree.set(e.to, (inDegree.get(e.to) || 0) + 1);
      }
    });

    // Assign layers via BFS starting from zero in-degree roots (or first node if cyclic)
    const layerOf = new Map<string, number>();
    const queue: string[] = [];
    nodes.forEach((n) => {
      if ((inDegree.get(n.id) || 0) === 0) {
        layerOf.set(n.id, 0);
        queue.push(n.id);
      }
    });
    if (queue.length === 0 && nodes.length > 0) {
      layerOf.set(nodes[0].id, 0);
      queue.push(nodes[0].id);
    }

    while (queue.length > 0) {
      const curr = queue.shift()!;
      const currLayer = layerOf.get(curr) || 0;
      for (const next of outMap.get(curr) || []) {
        const existing = layerOf.get(next);
        if (existing === undefined) {
          layerOf.set(next, currLayer + 1);
          queue.push(next);
        }
      }
    }

    // Ensure disconnected nodes also get placed cleanly
    let maxLayer = 0;
    layerOf.forEach((l) => {
      if (l > maxLayer) maxLayer = l;
    });
    nodes.forEach((n) => {
      if (!layerOf.has(n.id)) {
        maxLayer += 1;
        layerOf.set(n.id, maxLayer);
      }
    });

    // Group nodes by layer
    const layers = new Map<number, SupportFlowchartNode[]>();
    nodes.forEach((n) => {
      const l = layerOf.get(n.id) || 0;
      if (!layers.has(l)) layers.set(l, []);
      layers.get(l)!.push(n);
    });

    const nodeW = 200;
    const hGap = 36;
    const vGap = 54;
    const padX = 28;
    const padY = 24;

    const sortedLayerKeys = Array.from(layers.keys()).sort((a, b) => a - b);
    const maxCols = Math.max(1, ...sortedLayerKeys.map((k) => layers.get(k)!.length));
    const totalWidth = Math.max(320, maxCols * nodeW + (maxCols - 1) * hGap + padX * 2);

    const positioned = new Map<string, PositionedNode>();
    let cursorY = padY;

    for (const layerKey of sortedLayerKeys) {
      const rowNodes = layers.get(layerKey)!;
      const wrappedRows = rowNodes.map((n) => ({
        node: n,
        lines: wrapLabel(n.label, 22),
      }));
      const rowHeight = Math.max(
        56,
        ...wrappedRows.map((r) => 28 + r.lines.length * 16)
      );

      const rowSpanW = rowNodes.length * nodeW + (rowNodes.length - 1) * hGap;
      const startX = (totalWidth - rowSpanW) / 2;

      wrappedRows.forEach((item, idx) => {
        const x = startX + idx * (nodeW + hGap);
        positioned.set(item.node.id, {
          node: item.node,
          x,
          y: cursorY,
          width: nodeW,
          height: rowHeight,
          lines: item.lines,
        });
      });

      cursorY += rowHeight + vGap;
    }

    const totalHeight = Math.max(160, cursorY - vGap + padY);
    return { positioned, totalWidth, totalHeight };
  }, [flowchart]);

  const handleDownloadSvg = () => {
    const svgEl = svgRef.current;
    if (!svgEl) return;
    const serializer = new XMLSerializer();
    const rawSvg = serializer.serializeToString(svgEl);
    const blob = new Blob([rawSvg], { type: 'image/svg+xml;charset=utf-8' });
    const safeName =
      (flowchart.title || 'solution-flowchart')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '') || 'solution-flowchart';
    triggerCrossPlatformDownload(blob, `${safeName}.svg`);
  };

  const renderSvg = (fullModal: boolean) => (
    <svg
      ref={fullModal ? undefined : svgRef}
      xmlns="http://www.w3.org/2000/svg"
      viewBox={`0 0 ${layout.totalWidth} ${layout.totalHeight}`}
      className="w-full h-auto block select-none"
      style={{ maxHeight: fullModal ? '72vh' : '420px' }}
      role="img"
      aria-label={flowchart.title}
    >
      <defs>
        <marker
          id={fullModal ? 'arrow-modal' : 'arrow-inline'}
          viewBox="0 0 10 10"
          refX="8"
          refY="5"
          markerWidth="6"
          markerHeight="6"
          orient="auto-start-reverse"
        >
          <path d="M 0 1 L 10 5 L 0 9 z" fill="#64748B" />
        </marker>
      </defs>

      {/* Clean background for SVG export readability */}
      <rect
        x="0"
        y="0"
        width={layout.totalWidth}
        height={layout.totalHeight}
        fill="#F8FAFC"
        rx="8"
      />

      {/* Connector Edges */}
      {flowchart.edges.map((edge, idx) => {
        const src = layout.positioned.get(edge.from);
        const dst = layout.positioned.get(edge.to);
        if (!src || !dst) return null;

        const x1 = src.x + src.width / 2;
        const y1 = src.y + src.height;
        const x2 = dst.x + dst.width / 2;
        const y2 = dst.y;
        const midY = (y1 + y2) / 2;

        const isForward = y2 >= y1;
        const pathD = isForward
          ? `M ${x1} ${y1} C ${x1} ${midY}, ${x2} ${midY}, ${x2} ${y2 - 3}`
          : `M ${src.x + src.width} ${src.y + src.height / 2} C ${src.x + src.width + 32} ${src.y + src.height / 2}, ${dst.x + dst.width + 32} ${dst.y + dst.height / 2}, ${dst.x + dst.width + 3} ${dst.y + dst.height / 2}`;

        const labelX = isForward ? (x1 + x2) / 2 : Math.max(src.x, dst.x) + src.width + 18;
        const labelY = isForward ? midY : (src.y + dst.y) / 2 + 24;

        return (
          <g key={`${edge.from}-${edge.to}-${idx}`}>
            <path
              d={pathD}
              fill="none"
              stroke="#64748B"
              strokeWidth="1.75"
              markerEnd={`url(#${fullModal ? 'arrow-modal' : 'arrow-inline'})`}
            />
            {edge.label && (
              <g>
                <rect
                  x={labelX - Math.min(72, Math.max(24, edge.label.length * 4 + 10))}
                  y={labelY - 10}
                  width={Math.min(144, Math.max(48, edge.label.length * 8 + 20))}
                  height="19"
                  rx="4"
                  fill="#FFFFFF"
                  stroke="#CBD5E1"
                  strokeWidth="1"
                />
                <text
                  x={labelX}
                  y={labelY + 3}
                  textAnchor="middle"
                  fontSize="10.5"
                  fontWeight="600"
                  fill="#334155"
                  fontFamily="DM Sans, sans-serif"
                >
                  {edge.label}
                </text>
              </g>
            )}
          </g>
        );
      })}

      {/* Flowchart Nodes */}
      {Array.from(layout.positioned.values()).map((item) => {
        const colors = getNodeColors(item.node.kind);
        const isPill = item.node.kind === 'start' || item.node.kind === 'success';
        const rx = isPill ? 24 : item.node.kind === 'decision' ? 6 : 10;
        const textStartY =
          item.y + item.height / 2 - ((item.lines.length - 1) * 15) / 2 + 6;

        return (
          <g key={item.node.id}>
            <rect
              x={item.x}
              y={item.y}
              width={item.width}
              height={item.height}
              rx={rx}
              fill={colors.fill}
              stroke={colors.stroke}
              strokeWidth={item.node.kind === 'decision' ? 2 : 1.5}
              strokeDasharray={item.node.kind === 'decision' ? '5 3' : undefined}
            />
            <text
              x={item.x + 12}
              y={item.y + 14}
              fontSize="8.5"
              fontWeight="700"
              letterSpacing="0.06em"
              fill={colors.stroke}
              fontFamily="JetBrains Mono, monospace"
            >
              {colors.badge}
            </text>
            {item.lines.map((line, i) => (
              <text
                key={i}
                x={item.x + item.width / 2}
                y={textStartY + i * 15}
                textAnchor="middle"
                fontSize="12"
                fontWeight="600"
                fill={colors.text}
                fontFamily="DM Sans, Noto Sans Devanagari, Noto Sans Bengali, sans-serif"
              >
                {line}
              </text>
            ))}
          </g>
        );
      })}
    </svg>
  );

  return (
    <>
      <div className="mt-3 rounded-lg border border-slate-200 bg-slate-50 overflow-hidden">
        <div className="px-3.5 py-2 bg-white border-b border-slate-200 flex items-center justify-between gap-2">
          <span className="text-xs font-semibold text-slate-800 truncate">
            {flowchart.title || 'Solution Flowchart'}
          </span>
          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              onClick={handleDownloadSvg}
              title="Download diagram SVG"
              className="p-1.5 text-slate-500 hover:text-slate-900 hover:bg-slate-100 rounded transition-colors cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => setExpanded(true)}
              title="Expand diagram"
              className="p-1.5 text-slate-500 hover:text-slate-900 hover:bg-slate-100 rounded transition-colors cursor-pointer"
            >
              <Maximize2 className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
        <div className="p-2.5 overflow-x-auto">{renderSvg(false)}</div>
      </div>

      {expanded && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-[1px] flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-label={flowchart.title}
        >
          <div className="bg-white border border-slate-200 rounded-xl max-w-4xl w-full max-h-[90vh] flex flex-col overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between gap-3">
              <h3 className="text-sm font-semibold text-slate-900 truncate">
                {flowchart.title || 'Solution Flowchart'}
              </h3>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleDownloadSvg}
                  className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>Download SVG</span>
                </button>
                <button
                  type="button"
                  onClick={() => setExpanded(false)}
                  aria-label="Close expanded diagram"
                  className="p-1.5 text-slate-500 hover:text-slate-900 rounded-lg hover:bg-slate-100 cursor-pointer"
                >
                  <Minimize2 className="w-4 h-4" />
                </button>
              </div>
            </div>
            <div className="flex-1 overflow-auto p-4 bg-slate-50">{renderSvg(true)}</div>
          </div>
        </div>
      )}
    </>
  );
}
