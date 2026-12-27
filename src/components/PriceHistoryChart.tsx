import { useState } from 'react';
import type { PriceHistoryEntry } from '../types/catalog';
import { formatCurrency } from '../utils/catalogUtils';

interface PriceHistoryChartProps {
  history: PriceHistoryEntry[] | undefined;
}

export default function PriceHistoryChart({ history }: PriceHistoryChartProps) {
  const points = Array.isArray(history) ? history : [];
  const [activeIndex, setActiveIndex] = useState<number | null>(null);

  if (points.length === 0) {
    return (
      <div className="py-8 text-center text-sm text-[#51607A] bg-[#FAF6EE] rounded-xl border border-[#EFE8D8]">
        No price history recorded yet.
      </div>
    );
  }

  const width = 560;
  const height = 190;
  const padLeft = 56;
  const padRight = 20;
  const padTop = 20;
  const padBottom = 34;
  const innerW = width - padLeft - padRight;
  const innerH = height - padTop - padBottom;

  const prices = points.map((p) => p.market);
  const rawMin = Math.min(...prices);
  const rawMax = Math.max(...prices);
  const spread = rawMax - rawMin;

  // Handle flat price series cleanly with balanced vertical breathing room
  const margin = spread === 0 ? Math.max(rawMax * 0.15, 0.25) : spread * 0.18;
  const minVal = Math.max(0, rawMin - margin);
  const maxVal = rawMax + margin;
  const range = Math.max(maxVal - minVal, 0.01);

  const coords = points.map((p, i) => {
    const x =
      points.length === 1
        ? padLeft + innerW / 2
        : padLeft + (i / (points.length - 1)) * innerW;
    const y = padTop + (1 - (p.market - minVal) / range) * innerH;
    return { x, y, entry: p };
  });

  const linePath = coords
    .map((c, idx) => `${idx === 0 ? 'M' : 'L'} ${c.x.toFixed(1)} ${c.y.toFixed(1)}`)
    .join(' ');

  const areaPath =
    coords.length > 1
      ? `${linePath} L ${coords[coords.length - 1].x.toFixed(1)} ${(padTop + innerH).toFixed(1)} L ${coords[0].x.toFixed(1)} ${(padTop + innerH).toFixed(1)} Z`
      : '';

  const yTicks = [maxVal, minVal + range / 2, minVal];
  const selected = activeIndex !== null ? coords[activeIndex] : coords[coords.length - 1];

  // Show up to 5 evenly spaced X labels to prevent overlap
  const labelStep = Math.max(1, Math.ceil(coords.length / 5));

  return (
    <div className="space-y-3">
      {/* Active point readout */}
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex items-center gap-2 text-[#51607A]">
          <span className="font-mono font-semibold text-[#14213D] tabular-nums">
            {selected.entry.date}
          </span>
          <span aria-hidden="true">·</span>
          <span className="font-mono font-bold text-[#E04F26] text-sm tabular-nums">
            {formatCurrency(selected.entry.market)}
          </span>
          <span aria-hidden="true">·</span>
          <span>Source: {selected.entry.src}</span>
        </div>
        <span className="text-[#6B7A94] tabular-nums">
          {points.length} {points.length === 1 ? 'point' : 'points'}
        </span>
      </div>

      {/* SVG Chart */}
      <div className="bg-[#FAF6EE] border border-[#EFE8D8] rounded-xl p-2 sm:p-3">
        <svg
          viewBox={`0 0 ${width} ${height}`}
          className="w-full h-auto overflow-visible select-none"
          role="img"
          aria-label="Card market price history line chart"
        >
          <defs>
            <linearGradient id="cardpaxPriceArea" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#E04F26" stopOpacity="0.18" />
              <stop offset="100%" stopColor="#E04F26" stopOpacity="0.01" />
            </linearGradient>
          </defs>

          {/* Horizontal Gridlines & Y Ticks */}
          {yTicks.map((val, idx) => {
            const y = padTop + (1 - (val - minVal) / range) * innerH;
            return (
              <g key={idx}>
                <line
                  x1={padLeft}
                  y1={y}
                  x2={width - padRight}
                  y2={y}
                  stroke="#E5DEC9"
                  strokeWidth="1"
                  strokeDasharray={idx === 2 ? undefined : '3 3'}
                />
                <text
                  x={padLeft - 8}
                  y={y + 4}
                  textAnchor="end"
                  className="fill-[#51607A] text-[10px] font-mono"
                >
                  ${val.toFixed(2)}
                </text>
              </g>
            );
          })}

          {/* Area Fill */}
          {areaPath && <path d={areaPath} fill="url(#cardpaxPriceArea)" />}

          {/* Line Path */}
          {coords.length > 1 && (
            <path
              d={linePath}
              fill="none"
              stroke="#14213D"
              strokeWidth="2.5"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          )}

          {/* X Axis Date Labels */}
          {coords.map((c, idx) => {
            const showLabel =
              idx === 0 || idx === coords.length - 1 || idx % labelStep === 0;
            if (!showLabel) return null;
            return (
              <text
                key={`lbl-${idx}`}
                x={c.x}
                y={height - 8}
                textAnchor={
                  idx === 0 ? 'start' : idx === coords.length - 1 ? 'end' : 'middle'
                }
                className="fill-[#6B7A94] text-[10px] font-mono"
              >
                {c.entry.date.slice(5)}
              </text>
            );
          })}

          {/* Interactive Points */}
          {coords.map((c, idx) => {
            const isSelected =
              activeIndex === idx || (activeIndex === null && idx === coords.length - 1);
            return (
              <g
                key={idx}
                onMouseEnter={() => setActiveIndex(idx)}
                onClick={() => setActiveIndex(idx)}
                className="cursor-pointer"
              >
                <circle cx={c.x} cy={c.y} r="14" fill="transparent" />
                <circle
                  cx={c.x}
                  cy={c.y}
                  r={isSelected ? 5.5 : 3.75}
                  fill={isSelected ? '#E04F26' : '#FFFFFF'}
                  stroke={isSelected ? '#FFFFFF' : '#14213D'}
                  strokeWidth="2"
                />
              </g>
            );
          })}
        </svg>
      </div>
    </div>
  );
}
