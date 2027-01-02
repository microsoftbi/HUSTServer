import { useMemo, useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import type { ChartWidget, Dataset, FieldFormat } from "@bi/types";
import { colorAt } from "@bi/lib/chart";
import { withAlpha } from "@bi/lib/style";
import { formatNumber } from "@bi/lib/format";
import { cn } from "@bi/lib/utils";

interface CalendarChartProps {
  widget: ChartWidget;
  /** 已应用仪表板筛选器 / 交叉筛选的数据集 */
  dataset: Dataset;
  /** 页面级图表文字颜色 */
  textColor?: string;
}

interface DayCell {
  day: number;
  key: string;
  value: number | null;
}

const pad2 = (n: number) => String(n).padStart(2, "0");

/** 单元格值 → 年月日；日期列统一为零时刻 ISO，优先匹配 yyyy-mm-dd 前缀避免时区偏移 */
function dayPartsOf(value: unknown): { y: number; m: number; d: number } | null {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) return null;
    const dt = new Date(value);
    if (Number.isNaN(dt.getTime())) return null;
    return { y: dt.getFullYear(), m: dt.getMonth(), d: dt.getDate() };
  }
  if (typeof value === "boolean") return null;
  const text = String(value).trim();
  if (!text) return null;
  const m = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(text);
  if (m) return { y: Number(m[1]), m: Number(m[2]) - 1, d: Number(m[3]) };
  const t = Date.parse(text);
  if (Number.isNaN(t)) return null;
  const dt = new Date(t);
  if (Number.isNaN(dt.getTime())) return null;
  return { y: dt.getFullYear(), m: dt.getMonth(), d: dt.getDate() };
}

const dayKeyOf = (p: { y: number; m: number; d: number }) =>
  `${p.y}-${pad2(p.m + 1)}-${pad2(p.d)}`;

interface DayAcc {
  sum: number;
  n: number;
  min: number;
  max: number;
  count: number;
}

/**
 * 日历视觉对象：按月展示日期维度，数值以圆点或数字为标记（热力着色）。
 * 不依赖聚合结果，直接按明细行聚合，因此未配置度量时按行数计数。
 */
export function CalendarChart({ widget, dataset, textColor }: CalendarChartProps) {
  const cfg = widget.calendar ?? {};
  const weekStart = cfg.weekStart ?? 1;
  const markStyle = cfg.markStyle ?? "dot";
  const dimension = widget.encoding.dimension;
  const measure = widget.encoding.measures[0];
  const format: FieldFormat | undefined = measure
    ? dataset.formats?.[measure.field]
    : undefined;

  /** 按天聚合：度量汇总或行数计数 */
  const { dayValues, maxMonthKey, hasDates } = useMemo(() => {
    const values = new Map<string, number>();
    if (!dimension) return { dayValues: values, maxMonthKey: "", hasDates: false };
    const colIdx = dataset.columns.findIndex((c) => c.name === dimension);
    if (colIdx < 0) return { dayValues: values, maxMonthKey: "", hasDates: false };
    const mIdx = measure
      ? dataset.columns.findIndex((c) => c.name === measure.field)
      : -1;
    const accs = new Map<string, DayAcc>();
    for (const row of dataset.rows) {
      const parts = dayPartsOf(row[colIdx]);
      if (!parts) continue;
      const key = dayKeyOf(parts);
      let acc = accs.get(key);
      if (!acc) {
        acc = { sum: 0, n: 0, min: Infinity, max: -Infinity, count: 0 };
        accs.set(key, acc);
      }
      acc.count += 1;
      if (!measure || measure.agg === "count") continue;
      const raw = mIdx >= 0 ? row[mIdx] : null;
      if (typeof raw === "number" && Number.isFinite(raw)) {
        acc.sum += raw;
        acc.n += 1;
        acc.min = Math.min(acc.min, raw);
        acc.max = Math.max(acc.max, raw);
      }
    }
    let maxKey = "";
    for (const [key, acc] of accs) {
      const monthKey = key.slice(0, 7);
      if (monthKey > maxKey) maxKey = monthKey;
      let value: number | null;
      if (!measure || measure.agg === "count") value = acc.count;
      else if (measure.agg === "avg") value = acc.n > 0 ? acc.sum / acc.n : null;
      else if (measure.agg === "min") value = acc.n > 0 ? acc.min : null;
      else if (measure.agg === "max") value = acc.n > 0 ? acc.max : null;
      else value = acc.sum;
      if (value !== null) values.set(key, value);
    }
    return { dayValues: values, maxMonthKey: maxKey, hasDates: accs.size > 0 };
  }, [dataset, dimension, measure]);

  const now = new Date();
  const todayKey = `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`;
  const [month, setMonth] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);

  if (!dimension) {
    return (
      <div className="flex h-full items-center justify-center text-sm text-muted-foreground">
        请将「日期」字段拖入字段井
      </div>
    );
  }
  if (!hasDates) {
    return (
      <div className="flex h-full items-center justify-center text-sm text-muted-foreground">
        日期字段中没有可解析的日期
      </div>
    );
  }

  const anchor =
    month || maxMonthKey || `${now.getFullYear()}-${pad2(now.getMonth() + 1)}`;
  const [yearStr, monthStr] = anchor.split("-");
  const year = Number(yearStr);
  const monthIdx = Number(monthStr) - 1;
  if (!Number.isFinite(year) || !Number.isFinite(monthIdx)) {
    return (
      <div className="flex h-full items-center justify-center text-sm text-muted-foreground">
        日期范围无效
      </div>
    );
  }

  const firstWeekday = new Date(year, monthIdx, 1).getDay();
  const leading = (firstWeekday - weekStart + 7) % 7;
  const daysInMonth = new Date(year, monthIdx + 1, 0).getDate();
  const cells: Array<DayCell | null> = [];
  for (let i = 0; i < leading; i += 1) cells.push(null);
  let maxValue = 0;
  for (let d = 1; d <= daysInMonth; d += 1) {
    const key = `${year}-${pad2(monthIdx + 1)}-${pad2(d)}`;
    const value = dayValues.has(key) ? (dayValues.get(key) as number) : null;
    if (value !== null && value > maxValue) maxValue = value;
    cells.push({ day: d, key, value });
  }
  // 补满整行，避免最后一行单元格被拉伸
  while (cells.length % 7 !== 0) cells.push(null);

  const weekLabels =
    weekStart === 1
      ? ["一", "二", "三", "四", "五", "六", "日"]
      : ["日", "一", "二", "三", "四", "五", "六"];
  const baseColor = colorAt(0);
  const measureLabel = measure ? measure.field : "行数";

  function shiftMonth(delta: number) {
    const d = new Date(year, monthIdx + delta, 1);
    setMonth(`${d.getFullYear()}-${pad2(d.getMonth() + 1)}`);
  }
  function goToday() {
    setMonth(`${now.getFullYear()}-${pad2(now.getMonth() + 1)}`);
  }

  const selectedCell = selected
    ? cells.find((c): c is DayCell => !!c && c.key === selected)
    : undefined;

  return (
    <div
      className="flex h-full w-full flex-col text-[11px]"
      style={textColor ? { color: textColor } : undefined}
    >
      {/* 月份切换 */}
      <div className="flex shrink-0 items-center justify-between gap-1 pb-1">
        <button
          type="button"
          data-no-drag
          aria-label="上个月"
          onClick={() => shiftMonth(-1)}
          className="rounded p-1 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
        >
          <ChevronLeft className="h-3.5 w-3.5" />
        </button>
        <div className="flex items-center gap-1.5">
          <span className="text-xs font-medium">
            {year}年{monthIdx + 1}月
          </span>
          <button
            type="button"
            data-no-drag
            onClick={goToday}
            className="rounded px-1 py-0.5 text-[10px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
          >
            今天
          </button>
        </div>
        <button
          type="button"
          data-no-drag
          aria-label="下个月"
          onClick={() => shiftMonth(1)}
          className="rounded p-1 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
        >
          <ChevronRight className="h-3.5 w-3.5" />
        </button>
      </div>

      {/* 星期表头 */}
      <div className="grid shrink-0 grid-cols-7 gap-1 pb-1 text-center text-[10px] text-muted-foreground">
        {weekLabels.map((label) => (
          <div key={label}>{label}</div>
        ))}
      </div>

      {/* 日期网格 */}
      <div className="grid min-h-0 flex-1 auto-rows-fr grid-cols-7 gap-1 overflow-hidden">
        {cells.map((cell, i) => {
          if (!cell) return <div key={`empty-${i}`} />;
          const hasValue = cell.value !== null && cell.value > 0;
          const ratio =
            hasValue && maxValue > 0 ? Math.min(1, (cell.value as number) / maxValue) : 0;
          const isSelected = selected === cell.key;
          return (
            <button
              type="button"
              data-no-drag
              key={cell.key}
              title={
                cell.value !== null
                  ? `${cell.key} · ${measureLabel}：${formatNumber(cell.value, format)}`
                  : cell.key
              }
              onClick={() => setSelected((cur) => (cur === cell.key ? null : cell.key))}
              className={cn(
                "relative flex min-h-0 items-center justify-center rounded-md border transition-colors hover:border-border",
                isSelected ? "border-[#2563eb]" : "border-transparent",
                cell.key === todayKey && "ring-1 ring-inset ring-[#2563eb]/60",
              )}
              style={
                hasValue
                  ? { background: withAlpha(baseColor, 6 + 30 * ratio) }
                  : undefined
              }
            >
              <span className="absolute left-1 top-0.5 text-[10px] tabular-nums opacity-70">
                {cell.day}
              </span>
              {hasValue ? (
                markStyle === "dot" ? (
                  <span
                    className="rounded-full"
                    style={{
                      width: 4 + 6 * ratio,
                      height: 4 + 6 * ratio,
                      background: baseColor,
                      opacity: 0.45 + 0.55 * ratio,
                    }}
                  />
                ) : (
                  <span
                    className="max-w-full truncate px-0.5 pt-2 text-center text-[10px] font-medium leading-tight tabular-nums"
                    style={{ color: textColor || baseColor }}
                  >
                    {formatNumber(cell.value as number, format)}
                  </span>
                )
              ) : null}
            </button>
          );
        })}
      </div>

      {/* 选中日期详情 */}
      {selectedCell ? (
        <div className="mt-1 flex shrink-0 items-center justify-between gap-2 rounded bg-muted/60 px-1.5 py-0.5 text-[10px]">
          <span className="truncate">{selectedCell.key}</span>
          <span className="shrink-0 font-medium tabular-nums">
            {measureLabel}：
            {selectedCell.value !== null
              ? formatNumber(selectedCell.value, format)
              : "无数据"}
          </span>
        </div>
      ) : null}
    </div>
  );
}
