import type { ChartWidget, Dataset } from "@bi/types";
import { colorAt } from "@bi/lib/chart";
import { withAlpha } from "@bi/lib/style";
import { cn } from "@bi/lib/utils";

interface GanttChartProps {
  widget: ChartWidget;
  /** 已应用仪表板筛选器 / 交叉筛选的数据集 */
  dataset: Dataset;
  /** 页面级图表文字颜色 */
  textColor?: string;
}

const DAY = 24 * 60 * 60 * 1000;
/** 任务行上限：避免明细行过多导致画布卡顿 */
const MAX_TASKS = 60;

/** 单元格值 → 本地当日零点的毫秒时间戳 */
function dayStartOf(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) return null;
    const d = new Date(value);
    if (Number.isNaN(d.getTime())) return null;
    return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  }
  if (typeof value === "boolean") return null;
  const text = String(value).trim();
  if (!text) return null;
  // 日期列统一为零时刻 ISO，优先匹配 yyyy-mm-dd 前缀避免时区偏移
  const m = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(text);
  if (m) return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])).getTime();
  const t = Date.parse(text);
  if (Number.isNaN(t)) return null;
  const d = new Date(t);
  if (Number.isNaN(d.getTime())) return null;
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

interface Task {
  id: number;
  name: string;
  /** 开始日零点 */
  start: number;
  /** 结束日次日零点（用于绘制条形宽度，含结束当天） */
  end: number;
  /** 完成进度（0-100）；无进度字段时为 null */
  progress: number | null;
  color: string;
}

/** 任务名栏宽度（表头、任务行与网格线共用同一套类名保证对齐） */
const LEFT_CLS = "w-[42%] min-w-[96px] max-w-[220px] shrink-0";

/**
 * 甘特图 / 时间线视觉对象：每行一个任务，左右两栏分别是任务名与时间条。
 * 直接使用明细行（不聚合），开始 / 结束日期与进度字段在格式窗格中选择。
 */
export function GanttChart({ widget, dataset, textColor }: GanttChartProps) {
  const cfg = widget.gantt ?? {};
  const columns = dataset.columns;

  const dateCols = columns.filter((c) => c.type === "date");
  const startField = cfg.startField || dateCols[0]?.name || "";
  const endField = cfg.endField || dateCols[1]?.name || startField;
  const startIdx = columns.findIndex((c) => c.name === startField);
  const endIdx = columns.findIndex((c) => c.name === endField);
  const progressIdx = cfg.progressField
    ? columns.findIndex((c) => c.name === cfg.progressField)
    : -1;

  // 任务名取「任务」维度，未设置时取第一个文本列
  const nameField =
    widget.encoding.dimension ||
    columns.find((c) => c.type === "string")?.name ||
    "";
  const nameIdx = columns.findIndex((c) => c.name === nameField);

  if (startIdx < 0 || endIdx < 0) {
    return (
      <div className="flex h-full items-center justify-center px-2 text-center text-sm text-muted-foreground">
        请在格式窗格中选择开始 / 结束日期字段
      </div>
    );
  }

  // 明细行 → 任务列表
  const rawProgress: number[] = [];
  const tasks: Task[] = [];
  for (let ri = 0; ri < dataset.rows.length && tasks.length < MAX_TASKS; ri += 1) {
    const row = dataset.rows[ri];
    let start = dayStartOf(row[startIdx]);
    let end = dayStartOf(row[endIdx]);
    if (start === null && end === null) continue;
    if (start === null) start = end as number;
    if (end === null) end = start;
    if (end < start) [start, end] = [end, start];
    let progress: number | null = null;
    if (progressIdx >= 0) {
      const raw = row[progressIdx];
      if (typeof raw === "number" && Number.isFinite(raw)) {
        progress = Math.max(0, raw);
        rawProgress.push(progress);
      }
    }
    const rawName = nameIdx >= 0 ? row[nameIdx] : null;
    const name =
      rawName === null || rawName === undefined || rawName === ""
        ? `任务 ${tasks.length + 1}`
        : String(rawName);
    tasks.push({
      id: ri,
      name,
      start,
      end: end + DAY,
      progress,
      color: cfg.color || colorAt(tasks.length),
    });
  }

  if (tasks.length === 0) {
    return (
      <div className="flex h-full items-center justify-center text-sm text-muted-foreground">
        日期字段中没有可解析的任务起止日期
      </div>
    );
  }

  // 进度字段若全部在 0-1 之间，按小数比例换算为百分比
  const maxRawProgress = rawProgress.length > 0 ? Math.max(...rawProgress) : 0;
  const progressScale = maxRawProgress > 0 && maxRawProgress <= 1 ? 100 : 1;
  for (const task of tasks) {
    task.progress =
      task.progress === null ? null : Math.min(100, Math.max(0, task.progress * progressScale));
  }

  tasks.sort((a, b) => a.start - b.start);

  const rangeStart = Math.min(...tasks.map((t) => t.start));
  const rangeEnd = Math.max(...tasks.map((t) => t.end));
  const span = Math.max(DAY, rangeEnd - rangeStart);
  const pctOf = (t: number) =>
    Math.min(100, Math.max(0, ((t - rangeStart) / span) * 100));

  // 刻度单位：请求为日 / 周 / 月，跨度较大时自动降级避免刻度过密
  const spanDays = span / DAY;
  let unit = cfg.scale ?? "day";
  if (unit === "day" && spanDays > 31) unit = "week";
  if (unit === "week" && spanDays / 7 > 26) unit = "month";
  if (spanDays > 365 * 2) unit = "month";

  const ticks: Array<{ time: number; label: string }> = [];
  if (unit === "day" || unit === "week") {
    const step = unit === "day" ? DAY : 7 * DAY;
    for (let t = rangeStart; t <= rangeEnd; t += step) {
      const d = new Date(t);
      ticks.push({ time: t, label: `${d.getMonth() + 1}/${d.getDate()}` });
    }
  } else {
    const startDate = new Date(rangeStart);
    const startYear = startDate.getFullYear();
    const monthLabel = (d: Date, withYear: boolean) =>
      withYear
        ? `${d.getFullYear()}/${d.getMonth() + 1}`
        : `${d.getMonth() + 1}月`;
    ticks.push({
      time: rangeStart,
      label: monthLabel(startDate, true),
    });
    let cursor = new Date(startYear, startDate.getMonth() + 1, 1);
    while (cursor.getTime() <= rangeEnd) {
      ticks.push({
        time: cursor.getTime(),
        label: monthLabel(cursor, cursor.getFullYear() !== startYear),
      });
      cursor = new Date(cursor.getFullYear(), cursor.getMonth() + 1, 1);
    }
  }
  const labelStep = Math.max(1, Math.ceil(ticks.length / 10));

  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const todayPct =
    today >= rangeStart && today <= rangeEnd ? pctOf(today) : null;

  return (
    <div
      className="flex h-full w-full flex-col overflow-hidden text-[11px]"
      style={textColor ? { color: textColor } : undefined}
    >
      {/* 表头：任务名 + 时间刻度 */}
      <div className="flex shrink-0 items-stretch border-b">
        <div className={cn(LEFT_CLS, "pr-2 text-[10px] text-muted-foreground")}>
          {nameField || "任务"}
        </div>
        <div className="relative h-5 min-w-0 flex-1">
          {ticks.map((tick, i) =>
            i % labelStep === 0 ? (
              <span
                key={tick.time}
                className="absolute top-0.5 whitespace-nowrap text-[10px] tabular-nums text-muted-foreground"
                style={{
                  left: `${pctOf(tick.time)}%`,
                  transform:
                    pctOf(tick.time) < 5
                      ? "translateX(0)"
                      : pctOf(tick.time) > 95
                        ? "translateX(-100%)"
                        : "translateX(-50%)",
                }}
              >
                {tick.label}
              </span>
            ) : null,
          )}
        </div>
      </div>

      {/* 任务行 + 网格线 / 今天线 */}
      <div className="relative min-h-0 flex-1 overflow-y-auto">
        <div className="relative min-h-full">
          <div className="pointer-events-none absolute inset-0 flex">
            <div className={LEFT_CLS} />
            <div className="relative min-w-0 flex-1">
              {ticks.map((tick) => (
                <div
                  key={tick.time}
                  className="absolute bottom-0 top-0 w-px"
                  style={{
                    left: `${pctOf(tick.time)}%`,
                    background: "rgba(148, 163, 184, 0.18)",
                  }}
                />
              ))}
              {todayPct !== null ? (
                <>
                  <div
                    className="absolute bottom-0 top-0 w-px bg-rose-500/80"
                    style={{ left: `${todayPct}%` }}
                  />
                </>
              ) : null}
            </div>
          </div>
          {tasks.map((task) => {
            const left = pctOf(task.start);
            const width = Math.max(1.5, pctOf(task.end) - left);
            return (
              <div key={task.id} className="flex min-h-[26px] items-center py-0.5">
                <div className={cn(LEFT_CLS, "flex min-w-0 items-center gap-1.5 pr-2")}>
                  <span
                    className="flex h-4 w-4 shrink-0 items-center justify-center rounded-full text-[9px] font-semibold text-white"
                    style={{ background: task.color }}
                  >
                    {task.name.slice(0, 1).toUpperCase()}
                  </span>
                  <span className="min-w-0 flex-1 truncate">{task.name}</span>
                  {task.progress !== null ? (
                    <span className="shrink-0 text-[10px] tabular-nums text-muted-foreground">
                      {Math.round(task.progress)}%
                    </span>
                  ) : null}
                </div>
                <div className="relative h-4 min-w-0 flex-1">
                  <div
                    className="absolute inset-x-0 top-1/2 h-2 -translate-y-1/2 rounded-full"
                    style={{ background: "rgba(148, 163, 184, 0.14)" }}
                  />
                  <div
                    className="absolute top-1/2 h-2 -translate-y-1/2 rounded-full"
                    style={{
                      left: `${left}%`,
                      width: `${width}%`,
                      background: withAlpha(task.color, 32),
                    }}
                  >
                    <div
                      className="h-full rounded-full"
                      style={{
                        width: `${task.progress ?? 100}%`,
                        background: task.color,
                      }}
                    />
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
