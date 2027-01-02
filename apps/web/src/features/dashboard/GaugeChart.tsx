import { useMemo } from "react";
import type { FieldFormat, GaugeOptions } from "@bi/types";
import { colorAt } from "@bi/lib/chart";
import { formatNumber } from "@bi/lib/format";

interface GaugeChartProps {
  /** 各分段：名称 + 数值 */
  data: Array<{ name: string; value: number }>;
  options?: GaugeOptions;
  /** 是否显示分段图例列表 */
  showLegend?: boolean;
  format?: FieldFormat;
  /** 页面级图表文字颜色 */
  textColor?: string;
}

/** 几何常量：SVG 内部坐标系（viewBox 按弧线实际包围盒裁剪） */
const CX = 110;
const CY = 110;
const RADIUS = 80;

function polar(r: number, phiDeg: number): { x: number; y: number } {
  const rad = (phiDeg * Math.PI) / 180;
  // phi：以 12 点钟方向为 0°，顺时针为正
  return { x: CX + r * Math.sin(rad), y: CY - r * Math.cos(rad) };
}

/** 顺时针圆弧路径（phiA → phiB） */
function arcPath(r: number, phiA: number, phiB: number): string {
  const start = polar(r, phiA);
  const end = polar(r, phiB);
  const largeArc = phiB - phiA > 180 ? 1 : 0;
  return `M ${start.x.toFixed(2)} ${start.y.toFixed(2)} A ${r} ${r} 0 ${largeArc} 1 ${end.x.toFixed(2)} ${end.y.toFixed(2)}`;
}

/** 仪表盘视觉对象：多段弧形（默认水平半环）+ 中心数值 + 分段图例 */
export function GaugeChart({
  data,
  options,
  showLegend = true,
  format,
  textColor,
}: GaugeChartProps) {
  const thickness = Math.min(40, Math.max(4, options?.thickness ?? 16));
  const rounded = options?.rounded ?? true;
  const startAngle = options?.startAngle ?? 180;
  const sweepAngle = Math.min(360, Math.max(10, options?.sweepAngle ?? 180));
  // 数学角度（0=右，90=上，180=左）→ 钟面角度（0=上，顺时针）
  const phi0 = 450 - startAngle;
  const phiEnd = phi0 + sweepAngle;
  const trackColor = options?.trackColor || "rgba(148, 163, 184, 0.22)";
  const centerMode = options?.centerMode ?? "percent";

  const segments = useMemo(() => {
    const values = data.map((d) => (Number.isFinite(d.value) ? Math.max(0, d.value) : 0));
    const total = values.reduce((a, b) => a + b, 0);
    let acc = 0;
    const gap = data.length > 1 ? Math.min(1.5, sweepAngle / data.length / 4) : 0;
    return data.map((d, i) => {
      const value = values[i];
      const share = total > 0 ? value / total : 0;
      const a = phi0 + (acc / (total || 1)) * sweepAngle;
      acc += value;
      const b = phi0 + (acc / (total || 1)) * sweepAngle;
      const span = b - a;
      const from = gap > 0 && span > gap * 2 ? a + gap : a;
      const to = gap > 0 && span > gap * 2 ? b - gap : b;
      return {
        name: d.name,
        value,
        share,
        color: colorAt(i),
        from,
        to,
        visible: span > 0.2,
        path: span > 0.2 ? arcPath(RADIUS, from, to) : "",
      };
    });
  }, [data, phi0, sweepAngle]);

  const total = segments.reduce((acc, s) => acc + s.value, 0);
  const first = segments[0];
  const centerValue =
    centerMode === "total"
      ? formatNumber(total, format)
      : centerMode === "first"
        ? formatNumber(first?.value ?? 0, format)
        : `${Math.round((first?.share ?? 0) * 100)}%`;
  const centerLabel =
    options?.centerLabel?.trim() ||
    (centerMode === "total" ? "合计" : (first?.name ?? ""));

  // viewBox：覆盖弧线外沿与中心文字区域，避免半环下方出现大片空白
  const viewBox = useMemo(() => {
    const rOuter = RADIUS + thickness / 2;
    let minX = CX - 46;
    let maxX = CX + 46;
    let minY = CY - 8;
    let maxY = CY + 34;
    const steps = Math.max(8, Math.ceil(sweepAngle / 5));
    for (let i = 0; i <= steps; i += 1) {
      const phi = phi0 + (sweepAngle * i) / steps;
      const p = polar(rOuter, phi);
      minX = Math.min(minX, p.x);
      maxX = Math.max(maxX, p.x);
      minY = Math.min(minY, p.y);
      maxY = Math.max(maxY, p.y);
    }
    const pad = 4;
    return `${(minX - pad).toFixed(1)} ${(minY - pad).toFixed(1)} ${(maxX - minX + pad * 2).toFixed(1)} ${(maxY - minY + pad * 2).toFixed(1)}`;
  }, [phi0, sweepAngle, thickness]);

  const labelColor = textColor || "currentColor";

  return (
    <div className="flex h-full w-full flex-col items-center justify-center gap-0.5">
      <svg
        viewBox={viewBox}
        preserveAspectRatio="xMidYMid meet"
        className="min-h-0 w-full flex-1"
        style={{ maxHeight: "100%" }}
        role="img"
        aria-label={`仪表盘 ${centerValue}`}
      >
        {/* 轨道 */}
        <path
          d={arcPath(RADIUS, phi0, Math.min(phiEnd, phi0 + 359.9))}
          fill="none"
          stroke={trackColor}
          strokeWidth={thickness}
          strokeLinecap={rounded ? "round" : "butt"}
        />
        {/* 分段弧 */}
        {segments.map((s, i) =>
          s.visible ? (
            <path
              key={`${s.name}-${i}`}
              d={s.path}
              fill="none"
              stroke={s.color}
              strokeWidth={thickness}
              strokeLinecap={rounded ? "round" : "butt"}
            >
              <title>{`${s.name}：${formatNumber(s.value, format)}（${(s.share * 100).toFixed(1)}%）`}</title>
            </path>
          ) : null,
        )}
        {/* 中心数值 + 标签 */}
        <text
          x={CX}
          y={CY - 2}
          textAnchor="middle"
          fontSize={26}
          fontWeight={700}
          fill={labelColor}
          style={{ fontVariantNumeric: "tabular-nums" }}
        >
          {centerValue}
        </text>
        {centerLabel ? (
          <text
            x={CX}
            y={CY + 18}
            textAnchor="middle"
            fontSize={11}
            fill={labelColor}
            fillOpacity={0.7}
          >
            {centerLabel}
          </text>
        ) : null}
      </svg>
      {showLegend && segments.length > 0 ? (
        <div className="flex max-h-[45%] w-full shrink-0 flex-wrap items-center justify-center gap-x-3 gap-y-0.5 overflow-hidden px-1 text-[11px]">
          {segments.map((s, i) => (
            <span
              key={`${s.name}-${i}`}
              className="flex min-w-0 max-w-full items-center gap-1"
              style={{ color: labelColor }}
            >
              <span
                className="h-2 w-2 shrink-0 rounded-sm"
                style={{ background: s.color }}
              />
              <span className="truncate opacity-80">{s.name}</span>
              <span className="shrink-0 font-medium tabular-nums">
                {formatNumber(s.value, format)}
              </span>
              <span className="shrink-0 tabular-nums opacity-60">
                {(s.share * 100).toFixed(0)}%
              </span>
            </span>
          ))}
        </div>
      ) : null}
    </div>
  );
}
