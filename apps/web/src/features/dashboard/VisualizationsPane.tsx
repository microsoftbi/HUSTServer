import { useState, type ReactNode } from "react";
import {
  BarChart3,
  ChevronDown,
  ChevronsRight,
  MoreHorizontal,
  Paintbrush,
  Plus,
  Search,
  TrendingUp,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { CHART_ICONS } from "./chartIcons";
import { Button } from "@bi/components/ui/button";
import { Input } from "@bi/components/ui/input";
import { Label } from "@bi/components/ui/label";
import { Switch } from "@bi/components/ui/switch";
import { Textarea } from "@bi/components/ui/textarea";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@bi/components/ui/select";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@bi/components/ui/tooltip";
import { cn, uid } from "@bi/lib/utils";
import { AGG_LABELS, autoTitle, CHART_TYPE_LABELS, colorAt, wellLabels } from "@bi/lib/chart";
import { axisFields, measureKey } from "@bi/lib/aggregate";
import {
  SLICER_TYPE_LABELS,
  columnTypeOf,
  slicerOf,
} from "@bi/lib/slicer";
import { treemapOf } from "@bi/lib/treemap";
import { decompositionOf } from "@bi/lib/decomposition";
import { BUTTON_ACTIONS, isDecoration } from "@bi/lib/decoration";
import { decorationOf } from "@bi/lib/decoration";
import { SHAPE_GROUPS } from "@bi/lib/shapes";
import { DEFAULT_WIDGET_STYLE, styleOf } from "@bi/lib/style";
import {
  CONDITIONAL_MODES,
  DEFAULT_CONDITIONAL,
  OPERATOR_OPTIONS,
  THRESHOLD_OPTIONS,
  conditionalOf,
} from "@bi/lib/conditional";
import type {
  AggregateFn,
  BarOptions,
  ButtonAction,
  CalendarOptions,
  ChartType,
  ChartWidget,
  Column,
  ConditionalFormat,
  ConditionalRule,
  Dataset,
  DecorationConfig,
  DecompositionConfig,
  GanttOptions,
  GaugeOptions,
  KpiOptions,
  MapRegion,
  Measure,
  ReferenceBand,
  ReferenceLine,
  SlicerConfig,
  SlicerSelectionMode,
  SlicerType,
  TreemapColorMode,
  TreemapConfig,
  WidgetReference,
  WidgetShadow,
  WidgetStyle,
  WidgetTopN,
} from "@bi/types";

const CHART_TYPES = Object.keys(CHART_ICONS) as ChartType[];
const AGG_FNS = Object.keys(AGG_LABELS) as AggregateFn[];

/** 支持钻取的图表类型（矩阵/表格/分解树有各自的层级机制） */
const DRILLABLE: ChartType[] = [
  "bar",
  "stackedBar",
  "stackedBar100",
  "horizontalBar",
  "horizontalStackedBar",
  "line",
  "area",
  "stackedArea",
  "combo",
  "pie",
  "donut",
  "funnel",
  "radialBar",
  "map",
];

/** 支持 X 轴多字段自动成层的图表类型（地图的位置为单字段） */
const MULTI_AXIS: ChartType[] = DRILLABLE.filter((t) => t !== "map");

/** 支持条件格式的视觉对象（先覆盖表格、矩阵与柱形图） */
const CONDITIONAL_TYPES: ChartType[] = [
  "table",
  "matrix",
  "bar",
  "stackedBar",
  "stackedBar100",
  "horizontalBar",
  "horizontalStackedBar",
  "combo",
];

/** 支持参考线与目标带的视觉对象（直角坐标系图表） */
const REFERENCE_TYPES: ChartType[] = [
  "bar",
  "stackedBar",
  "stackedBar100",
  "horizontalBar",
  "horizontalStackedBar",
  "line",
  "area",
  "stackedArea",
  "combo",
];

/** 支持柱形增强（隐藏坐标轴 / 圆角 / 数值标签 / 渐变 / 条纹 / 分类自定义色）的类型 */
const BAR_TYPES: ChartType[] = [
  "bar",
  "stackedBar",
  "stackedBar100",
  "horizontalBar",
  "horizontalStackedBar",
  "combo",
];

/** 堆叠类柱形图 */
const STACKED_TYPES: ChartType[] = ["stackedBar", "stackedBar100", "horizontalStackedBar"];

type WellKind = "dimension" | "series" | "measure";
type PaneTab = "build" | "format" | "analytics";

interface VisualizationsPaneProps {
  widget: ChartWidget | null;
  dataset: Dataset | undefined;
  onChange: (patch: Partial<ChartWidget>) => void;
  /** 无选中图表时，点击图表类型以该类型新建 */
  onCreate: (type: ChartType) => void;
  canCreate: boolean;
  /** 展开时占用的宽度（折叠后仅保留标题栏，右侧面板总宽随之减少） */
  width?: number;
  className?: string;
}

/** 右侧「可视化」窗格：页签 + 视觉对象类型画廊 + 字段井 + 格式（对齐 Power BI 可视化窗格） */
export function VisualizationsPane({
  widget,
  dataset,
  onChange,
  onCreate,
  canCreate,
  width = 240,
  className,
}: VisualizationsPaneProps) {
  const [open, setOpen] = useState(true);
  const [tab, setTab] = useState<PaneTab>("build");
  /** 「分析」页签内搜索框：按名称过滤分析选项 */
  const [analyticsQuery, setAnalyticsQuery] = useState("");

  function setEncoding(patch: Partial<ChartWidget["encoding"]>) {
    if (!widget) return;
    onChange({ encoding: { ...widget.encoding, ...patch } });
  }

  function defaultAgg(field: string): AggregateFn {
    const col = dataset?.columns.find((c) => c.name === field);
    return col?.type === "number" ? "sum" : "count";
  }

  function addField(field: string, well: WellKind) {
    if (!widget) return;
    if (well === "dimension") setEncoding({ dimension: field });
    else if (well === "series") setEncoding({ series: field });
    else if (widget.type === "decomposition")
      // 分解树只使用一个度量（与 Power BI 一致）
      setEncoding({ measures: [{ field, agg: defaultAgg(field) }] });
    else
      setEncoding({
        measures: [...widget.encoding.measures, { field, agg: defaultAgg(field) }],
      });
  }

  /** 命名度量：field 存名称（同时也是聚合列 key），measureId 指向表达式定义 */
  function addNamedMeasure(id: string) {
    const def = dataset?.measures?.[id];
    if (!widget || !def) return;
    const measure: Measure = { field: def.name, agg: "sum", measureId: id };
    if (widget.type === "decomposition") setEncoding({ measures: [measure] });
    else setEncoding({ measures: [...widget.encoding.measures, measure] });
  }

  /**
   * 写入 X 轴字段序列：第 1 个为主维度，其余依次成层。
   * 层级变化后原来的下钻位置失效，统一回到顶层；已成为 X 轴层的字段从钻取井移除。
   */
  function setAxisFields(next: string[]) {
    if (!widget) return;
    const [first, ...extra] = next;
    const path = (widget.drill?.path ?? []).filter((f) => !next.includes(f));
    onChange({
      encoding: {
        ...widget.encoding,
        dimension: first,
        extraDimensions: extra.length > 0 ? extra : undefined,
      },
      drill:
        path.length > 0
          ? { path, level: 0, selections: [], mode: "drill" }
          : undefined,
    });
  }

  function addDimensionField(field: string) {
    if (!widget) return;
    const current = axisFields(widget.encoding);
    if (current.includes(field)) return;
    setAxisFields([...current, field]);
  }

  function removeDimensionField(field: string) {
    if (!widget) return;
    setAxisFields(axisFields(widget.encoding).filter((f) => f !== field));
  }

  function updateMeasure(i: number, patch: Partial<Measure>) {
    setEncoding({
      measures: widget!.encoding.measures.map((m, idx) =>
        idx === i ? { ...m, ...patch } : m,
      ),
    });
  }

  function removeMeasure(i: number) {
    setEncoding({
      measures: widget!.encoding.measures.filter((_, idx) => idx !== i),
    });
  }

  function addFilterField(field: string) {
    if (!widget) return;
    const fields = widget.filterFields ?? [];
    if (fields.includes(field)) return;
    const next = [...fields, field];
    const cfg = slicerOf(widget);
    // 与 Power BI 一致：拖入第二个字段时自动切换为层次结构切片器
    const autoHierarchy =
      next.length > 1 && (cfg.type === "list" || cfg.type === "dropdown");
    // 日期字段默认落成「介于」区间切片器，避免上千个日期铺成列表
    const autoDateRange =
      next.length === 1 &&
      !autoHierarchy &&
      (cfg.type === "list" || cfg.type === "dropdown") &&
      columnTypeOf(dataset, field) === "date";
    onChange({
      filterFields: next,
      ...(autoHierarchy
        ? { slicer: { ...cfg, type: "hierarchy" as const } }
        : autoDateRange
          ? { slicer: { ...cfg, type: "between" as const, searchable: false } }
          : {}),
    });
  }

  function removeFilterField(field: string) {
    if (!widget) return;
    const next = (widget.filterFields ?? []).filter((f) => f !== field);
    const cfg = slicerOf(widget);
    // 层次结构只剩一个字段时回落到列表切片器
    const backToList = next.length <= 1 && cfg.type === "hierarchy";
    onChange({
      filterFields: next,
      ...(backToList ? { slicer: { ...cfg, type: "list" } } : {}),
    });
  }

  /** 分解树：追加 / 移除「说明依据」字段 */
  function addExplainField(field: string) {
    if (!widget) return;
    const fields = widget.explainBy ?? [];
    if (fields.includes(field)) return;
    onChange({ explainBy: [...fields, field] });
  }

  function removeExplainField(field: string) {
    if (!widget) return;
    onChange({ explainBy: (widget.explainBy ?? []).filter((f) => f !== field) });
  }

  /** 钻取层级：追加 / 移除层级字段（顺序即下钻顺序） */
  function addDrillField(field: string) {
    if (!widget) return;
    const path = widget.drill?.path ?? [];
    // 已是 X 轴层级或已在钻取井中的字段不重复加入
    if (path.includes(field) || axisFields(widget.encoding).includes(field)) return;
    onChange({
      drill: { path: [...path, field], level: 0, selections: [], mode: "drill" },
    });
  }

  function removeDrillField(field: string) {
    if (!widget) return;
    const path = (widget.drill?.path ?? []).filter((f) => f !== field);
    // 层级变化后原有的下钻位置失效，回到顶层
    onChange({
      drill:
        path.length > 0
          ? { path, level: 0, selections: [], mode: "drill" }
          : undefined,
    });
  }

  /** 视觉对象级排序：`none` 清除，`dimension` 按维度，其余为度量 key */
  function setSort(value: string) {
    if (!widget) return;
    if (value === "none") {
      onChange({ sort: undefined });
      return;
    }
    const prev = widget.sort;
    onChange({
      sort:
        value === "dimension"
          ? { by: "dimension", desc: prev?.desc ?? false }
          : { by: "measure", measure: value, desc: prev?.desc ?? true },
    });
  }

  function setTopN(patch: Partial<WidgetTopN>) {
    if (!widget) return;
    const next = { ...(widget.topN ?? { n: 10, other: true }), ...patch };
    onChange({ topN: next.n > 0 ? next : undefined });
  }

  const columns: Column[] = dataset?.columns ?? [];
  const labels = wellLabels(widget?.type ?? "bar");
  const isDecomp = widget?.type === "decomposition";
  const drillable = Boolean(widget && DRILLABLE.includes(widget.type));
  /** X 轴是否支持多字段自动成层 */
  const multiAxis = Boolean(widget && MULTI_AXIS.includes(widget.type));
  const axisFieldList = widget ? axisFields(widget.encoding) : [];

  // 折叠态：只保留竖排标题，点击整条标题栏展开
  if (!open) {
    return (
      <div
        className={cn("flex min-h-0 flex-col bg-background", className)}
        style={{ width: 32, flex: "0 0 auto" }}
      >
        <button
          type="button"
          aria-label="展开可视化窗格"
          title="展开"
          onClick={() => setOpen(true)}
          className="flex w-8 flex-1 items-start justify-center py-2 text-muted-foreground hover:bg-accent hover:text-foreground"
        >
          <span
            className="text-sm font-semibold text-foreground"
            style={{ writingMode: "vertical-rl" }}
          >
            可视化
          </span>
        </button>
      </div>
    );
  }

  return (
    <div
      className={cn("flex min-h-0 min-w-0 flex-col", className)}
      style={{ width, flex: "0 0 auto" }}
    >
      {/* 窗格标题栏（Power BI：标题在左、折叠箭头在右） */}
      <div className="flex shrink-0 items-center gap-1 border-b px-2 py-1.5">
        <span className="flex-1 text-sm font-semibold">可视化</span>
        <button
          type="button"
          aria-label="折叠"
          title="折叠"
          onClick={() => setOpen(false)}
          className="rounded p-1 text-muted-foreground hover:bg-accent"
        >
          <ChevronsRight className="h-4 w-4" />
        </button>
      </div>

      {open ? (
        <>
          {/* 生成 / 格式 / 分析页签（Power BI 视觉对象窗格顶部） */}
          <div className="shrink-0 px-2 pt-2">
            <div className="pb-1.5 text-xs font-semibold text-foreground">
              {tab === "build"
                ? "生成视觉对象"
                : tab === "format"
                  ? "设置视觉对象格式"
                  : "分析"}
            </div>
            <div className="flex items-center gap-1">
              <button
                type="button"
                title="生成视觉对象"
                aria-label="生成视觉对象"
                aria-pressed={tab === "build"}
                onClick={() => setTab("build")}
                className={cn(
                  "flex h-7 w-9 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-accent hover:text-foreground",
                  tab === "build" && "bg-muted text-foreground",
                )}
              >
                <BarChart3 className="h-4 w-4" />
              </button>
              <button
                type="button"
                title="设置视觉对象格式"
                aria-label="设置视觉对象格式"
                aria-pressed={tab === "format"}
                onClick={() => setTab("format")}
                className={cn(
                  "flex h-7 w-9 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-accent hover:text-foreground",
                  tab === "format" && "bg-muted text-foreground",
                )}
              >
                <Paintbrush className="h-4 w-4" />
              </button>
              <button
                type="button"
                title="分析（参考线与目标带）"
                aria-label="分析"
                aria-pressed={tab === "analytics"}
                onClick={() => setTab("analytics")}
                className={cn(
                  "flex h-7 w-9 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-accent hover:text-foreground",
                  tab === "analytics" && "bg-muted text-foreground",
                )}
              >
                <TrendingUp className="h-4 w-4" />
              </button>
            </div>
          </div>

          {tab === "build" ? (
            <div className="mt-2 min-h-0 flex-1 overflow-auto">
              {/* 视觉对象类型画廊：Power BI 的图标网格（带边框、可滚动） */}
              <TooltipProvider delayDuration={150}>
                <div className="border-y p-2">
                  <div className="max-h-[184px] overflow-y-auto rounded-md border bg-card p-1.5">
                    <div className="grid grid-cols-6 gap-1">
                      {CHART_TYPES.map((t) => {
                        const Icon = CHART_ICONS[t];
                        const active = widget?.type === t;
                        const isFilter = t === "filter";
                        // 装饰元素不依赖数据集，始终可新建
                        const isDecor = isDecoration(t);
                        const disabled = !widget && !canCreate && !isDecor;
                        // 悬停提示：图标的含义（Power BI 同样以名称提示）
                        const hint =
                          isFilter || isDecor
                            ? `${CHART_TYPE_LABELS[t]}（可拖到画布）`
                            : CHART_TYPE_LABELS[t];
                        return (
                          <Tooltip key={t}>
                            <TooltipTrigger asChild>
                              <button
                                type="button"
                                aria-label={CHART_TYPE_LABELS[t]}
                                aria-pressed={active}
                                aria-disabled={disabled}
                                draggable={(isFilter || isDecor) && canCreate}
                                onDragStart={(e) => {
                                  if (!isFilter && !isDecor) return;
                                  e.dataTransfer.setData("application/x-bi-visual", t);
                                  e.dataTransfer.effectAllowed = "copy";
                                }}
                                onClick={() => {
                                  if (disabled) return;
                                  // 切片器 / 装饰元素始终新建，避免把已有图表改造掉
                                  if (isFilter || isDecor || !widget) onCreate(t);
                                  else onChange({ type: t });
                                }}
                                className={cn(
                                  "flex h-8 items-center justify-center rounded border border-transparent text-muted-foreground transition-colors hover:border-border hover:bg-accent hover:text-foreground",
                                  active && "border-primary/50 bg-primary/10 text-primary",
                                  disabled &&
                                    "cursor-not-allowed opacity-40 hover:border-transparent hover:bg-transparent hover:text-muted-foreground",
                                )}
                              >
                                <Icon className="h-5 w-5" />
                              </button>
                            </TooltipTrigger>
                            <TooltipContent side="top">{hint}</TooltipContent>
                          </Tooltip>
                        );
                      })}
                      <Tooltip>
                        <TooltipTrigger asChild>
                          <button
                            type="button"
                            aria-label="更多视觉对象"
                            onClick={() =>
                              toast("更多视觉对象即将支持", {
                                description: "后续将接入更多图表类型。",
                              })
                            }
                            className="flex h-8 items-center justify-center rounded border border-transparent text-muted-foreground transition-colors hover:border-border hover:bg-accent hover:text-foreground"
                          >
                            <MoreHorizontal className="h-5 w-5" />
                          </button>
                        </TooltipTrigger>
                        <TooltipContent side="top">更多视觉对象</TooltipContent>
                      </Tooltip>
                    </div>
                  </div>
                </div>
              </TooltipProvider>

              {/* 字段：字段井（按图表类型命名，顺序对齐 Power BI：轴 → 值 → 图例） */}
              <div className="p-3">
                <div className="mb-2 text-xs font-semibold text-foreground">字段</div>
                {!widget ? (
                  <p className="text-xs text-muted-foreground">
                    {canCreate
                      ? "选择一种图表类型以新建可视化，或点击画布中的图表进行编辑。"
                      : "请先在左侧「数据」标签中添加数据集。"}
                  </p>
                ) : isDecoration(widget.type) ? (
                  <p className="text-xs leading-relaxed text-muted-foreground">
                    装饰元素不绑定数据字段，在「设置视觉对象格式」中调整内容与外观。
                  </p>
                ) : widget.type === "filter" ? (
                  <div className="space-y-2.5">
                    <Well
                      title="筛选字段"
                      placeholder="将字段拖到此处，或点击数据窗格中的字段添加"
                      empty={(widget.filterFields ?? []).length === 0}
                      onDropField={addFilterField}
                    >
                      {(widget.filterFields ?? []).map((f) => (
                        <div
                          key={f}
                          className="flex items-center gap-1 rounded bg-secondary px-1.5 py-1 text-xs"
                        >
                          <span className="flex-1 truncate">{f}</span>
                          <button
                            type="button"
                            aria-label="移除筛选字段"
                            onClick={() => removeFilterField(f)}
                            className="rounded p-0.5 text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                          >
                            <X className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      ))}
                    </Well>
                    <p className="text-[11px] leading-relaxed text-muted-foreground">
                      拖入一个字段即为列表/下拉切片器；拖入多个字段可切换为「层次结构」。
                      选中值后立即过滤本页所有图表。
                    </p>
                  </div>
                ) : (
                  <div className="space-y-2.5">
                    {isDecomp ? (
                      <Well
                        title="说明依据"
                        placeholder="将维度字段拖到此处，可添加多个"
                        empty={(widget.explainBy ?? []).length === 0}
                        onDropField={addExplainField}
                      >
                        {(widget.explainBy ?? []).map((f) => (
                          <div
                            key={f}
                            className="flex items-center gap-1 rounded bg-secondary px-1.5 py-1 text-xs"
                          >
                            <span className="flex-1 truncate">{f}</span>
                            <button
                              type="button"
                              aria-label="移除说明依据"
                              onClick={() => removeExplainField(f)}
                              className="rounded p-0.5 text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                            >
                              <X className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        ))}
                      </Well>
                    ) : (
                      <Well
                        title={
                          multiAxis
                            ? `${labels.dimension}（可添加多个，自动成层）`
                            : labels.dimension
                        }
                        placeholder={
                          multiAxis
                            ? "将维度字段拖到此处，多个字段按顺序成层"
                            : "将字段拖到此处"
                        }
                        empty={axisFieldList.length === 0}
                        onDropField={(f) =>
                          multiAxis ? addDimensionField(f) : addField(f, "dimension")
                        }
                      >
                        {multiAxis
                          ? axisFieldList.map((f, i) => (
                              <div
                                key={f}
                                className="flex items-center gap-1 rounded bg-secondary px-1.5 py-1 text-xs"
                              >
                                <span className="flex h-4 w-4 shrink-0 items-center justify-center rounded-sm bg-muted text-[10px] text-muted-foreground">
                                  {i + 1}
                                </span>
                                <span className="flex-1 truncate">{f}</span>
                                <button
                                  type="button"
                                  aria-label="移除轴字段"
                                  onClick={() => removeDimensionField(f)}
                                  className="rounded p-0.5 text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                                >
                                  <X className="h-3.5 w-3.5" />
                                </button>
                              </div>
                            ))
                          : null}
                      </Well>
                    )}
                    <Well
                      title={labels.measures}
                      placeholder="将字段拖到此处，或点击字段添加"
                      empty={widget.encoding.measures.length === 0}
                      onDropField={(f) => addField(f, "measure")}
                      onDropMeasure={addNamedMeasure}
                    >
                      {widget.encoding.measures.map((m, i) =>
                        m.measureId ? (
                          <div
                            key={`${m.field}-${i}`}
                            className="flex items-center gap-1 rounded bg-secondary px-1.5 py-1 text-xs"
                          >
                            <span className="shrink-0 rounded-sm bg-muted px-1 text-[10px] text-muted-foreground">
                              度量值
                            </span>
                            <span
                              className="flex-1 truncate"
                              title={dataset?.measures?.[m.measureId]?.expression}
                            >
                              {m.field}
                            </span>
                            <button
                              type="button"
                              aria-label="移除度量"
                              onClick={() => removeMeasure(i)}
                              className="rounded p-0.5 text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                            >
                              <X className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        ) : (
                          <div
                            key={`${m.field}-${i}`}
                            className="flex items-center gap-1 rounded bg-secondary px-1.5 py-1 text-xs"
                          >
                            <Select
                              value={m.agg}
                              onValueChange={(agg) =>
                                updateMeasure(i, { agg: agg as AggregateFn })
                              }
                            >
                              <SelectTrigger className="h-6 w-20 border-0 bg-transparent px-1.5 text-xs shadow-none">
                                <SelectValue />
                              </SelectTrigger>
                              <SelectContent>
                                {AGG_FNS.map((a) => (
                                  <SelectItem key={a} value={a} className="text-xs">
                                    {AGG_LABELS[a]}
                                  </SelectItem>
                                ))}
                              </SelectContent>
                            </Select>
                            <Select
                              value={m.field}
                              onValueChange={(field) => updateMeasure(i, { field })}
                            >
                              <SelectTrigger className="h-6 min-w-0 flex-1 overflow-hidden border-0 bg-transparent px-1.5 text-xs shadow-none [&>span]:truncate">
                                <SelectValue />
                              </SelectTrigger>
                              <SelectContent>
                                {columns.map((c) => (
                                  <SelectItem key={c.name} value={c.name} className="text-xs">
                                    {c.name}
                                  </SelectItem>
                                ))}
                              </SelectContent>
                            </Select>
                            <button
                              type="button"
                              aria-label="移除度量"
                              onClick={() => removeMeasure(i)}
                              className="rounded p-0.5 text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                            >
                              <X className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        ),
                      )}
                    </Well>
                    {isDecomp ? null : (
                      <Well
                        title={labels.series}
                        placeholder="将字段拖到此处（可选）"
                        field={widget.encoding.series}
                        onDropField={(f) => addField(f, "series")}
                        onClear={() => setEncoding({ series: undefined })}
                      />
                    )}
                    {drillable ? (
                      <Well
                        title="钻取"
                        placeholder="将维度字段拖到此处，可逐层下钻"
                        empty={(widget.drill?.path ?? []).length === 0}
                        onDropField={addDrillField}
                      >
                        {(widget.drill?.path ?? []).map((f) => (
                          <div
                            key={f}
                            className="flex items-center gap-1 rounded bg-secondary px-1.5 py-1 text-xs"
                          >
                            <span className="flex-1 truncate">{f}</span>
                            <button
                              type="button"
                              aria-label="移除钻取字段"
                              onClick={() => removeDrillField(f)}
                              className="rounded p-0.5 text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                            >
                              <X className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        ))}
                      </Well>
                    ) : null}

                    <Button
                      size="sm"
                      variant="ghost"
                      className="h-7 w-full justify-start px-1 text-xs text-muted-foreground hover:text-foreground"
                      disabled={columns.length === 0}
                      onClick={() => columns[0] && addField(columns[0].name, "measure")}
                    >
                      <Plus className="h-3.5 w-3.5" />
                      添加度量
                    </Button>
                    {isDecomp ? (
                      <p className="text-[11px] leading-relaxed text-muted-foreground">
                        数值列作为「分析」度量，维度列作为「说明依据」。点击节点上的 + 选择拆分字段，
                        展开状态会随视觉对象保存。
                      </p>
                    ) : null}
                  </div>
                )}
              </div>
            </div>
          ) : tab === "format" ? (
            <div className="mt-2 min-h-0 flex-1 overflow-auto p-3">
              <FormatSection widget={widget} onChange={onChange} dataset={dataset} />
            </div>
          ) : (
            /* 分析页签：搜索框 + 参考线 / 目标带分区（对齐 Power BI「分析」） */
            <div className="mt-2 min-h-0 flex-1 space-y-2 overflow-auto p-2">
              <div className="relative">
                <Search className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
                <input
                  value={analyticsQuery}
                  onChange={(e) => setAnalyticsQuery(e.target.value)}
                  placeholder="搜索"
                  aria-label="搜索分析选项"
                  className="h-7 w-full rounded border border-border bg-background pl-7 pr-2 text-xs outline-none focus:border-[#2563eb]"
                />
              </div>
              {widget && REFERENCE_TYPES.includes(widget.type) ? (
                <ReferenceSection
                  widget={widget}
                  onChange={onChange}
                  query={analyticsQuery}
                />
              ) : (
                <p className="px-1 text-xs leading-relaxed text-muted-foreground">
                  当前视觉对象暂无可用的分析功能，参考线与目标带适用于柱形图、折线图、面积图等图表。
                </p>
              )}
            </div>
          )}
        </>
      ) : null}
    </div>
  );
}

/** 「格式」分区：视觉对象外观设置（对齐 Power BI 的格式窗格：可折叠分组列表） */
function FormatSection({
  widget,
  onChange,
  dataset,
}: {
  widget: ChartWidget | null;
  onChange: (patch: Partial<ChartWidget>) => void;
  dataset: Dataset | undefined;
}) {
  if (!widget) {
    return (
      <p className="text-xs text-muted-foreground">
        请选择画布中的视觉对象以设置格式。
      </p>
    );
  }

  if (widget.type === "filter") {
    return <SlicerFormat widget={widget} onChange={onChange} />;
  }

  const isDecor = isDecoration(widget.type);
  const st = styleOf(widget);
  const setStyle = (patch: Partial<WidgetStyle>) =>
    onChange({ style: { ...st, ...patch } });
  const deco = decorationOf(widget);
  const setDeco = (patch: Partial<DecorationConfig>) =>
    onChange({ decoration: { ...deco, ...patch } });

  // 排序 / Top N：KPI 的合计会被截断，分解树有自己的层级机制，均不提供
  const sortable =
    !isDecor && widget.type !== "kpi" && widget.type !== "decomposition";
  const sortValue = widget.sort
    ? widget.sort.by === "dimension"
      ? "dimension"
      : (widget.sort.measure ?? "none")
    : "none";
  const measureOptions = widget.encoding.measures.map((m) => ({
    value: measureKey(m),
    label: `${AGG_LABELS[m.agg]} ${m.field}`,
  }));
  const setSort = (value: string) => {
    if (value === "none") {
      onChange({ sort: undefined });
      return;
    }
    onChange({
      sort:
        value === "dimension"
          ? { by: "dimension", desc: widget.sort?.desc ?? false }
          : { by: "measure", measure: value, desc: widget.sort?.desc ?? true },
    });
  };
  const setTopN = (patch: Partial<WidgetTopN>) => {
    const next = { ...(widget.topN ?? { n: 10, other: true }), ...patch };
    onChange({ topN: next.n > 0 ? next : undefined });
  };

  return (
    <div className="space-y-1.5">
      {!isDecor ? (
        <FormatGroup title="标题" defaultOpen>
          <ToggleRow
            id="fmt-title"
            label="显示标题"
            checked={widget.showTitle ?? true}
            onChange={(checked) => onChange({ showTitle: checked })}
          />
          <div className="space-y-1 pt-1">
            <Label htmlFor="fmt-title-text" className="text-xs text-muted-foreground">
              标题文本
            </Label>
            <Input
              id="fmt-title-text"
              value={widget.title}
              onChange={(e) => onChange({ title: e.target.value })}
              placeholder={autoTitle(widget.encoding) || "留空则按字段自动生成"}
              className="h-7 text-xs"
            />
            <p className="text-[11px] leading-relaxed text-muted-foreground">
              可嵌入实时数值，如
              <code className="mx-0.5 rounded bg-muted px-1">本月销售额 {"{sum(销售额)}"}</code>
              或引用度量名
              <code className="mx-0.5 rounded bg-muted px-1">{"{客单价}"}</code>
            </p>
          </div>
          <NumberRow
            id="fmt-title-size"
            label="字号"
            min={8}
            max={32}
            value={st.titleFontSize}
            onChange={(v) => setStyle({ titleFontSize: v })}
          />
          <ColorRow
            id="fmt-title-color"
            label="颜色"
            value={st.titleColor}
            onChange={(v) => setStyle({ titleColor: v })}
          />
          <div className="flex items-center justify-between py-1">
            <Label htmlFor="fmt-title-align" className="text-xs font-normal">
              对齐
            </Label>
            <Select
              value={st.titleAlign}
              onValueChange={(v) =>
                setStyle({ titleAlign: v as WidgetStyle["titleAlign"] })
              }
            >
              <SelectTrigger id="fmt-title-align" className="h-6 w-20 text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="left" className="text-xs">
                  左
                </SelectItem>
                <SelectItem value="center" className="text-xs">
                  中
                </SelectItem>
                <SelectItem value="right" className="text-xs">
                  右
                </SelectItem>
              </SelectContent>
            </Select>
          </div>
        </FormatGroup>
      ) : null}

      {widget.type === "text" || widget.type === "button" ? (
        <FormatGroup title="文本" defaultOpen>
          <div className="space-y-1 pb-1">
            <Label htmlFor="fmt-decor-text" className="text-xs text-muted-foreground">
              内容
            </Label>
            <Textarea
              id="fmt-decor-text"
              value={deco.text}
              onChange={(e) => setDeco({ text: e.target.value })}
              rows={3}
              className="text-xs"
            />
            <p className="text-[11px] leading-relaxed text-muted-foreground">
              文本同样支持 {"{sum(字段)}"} / {"{度量名}"} 占位符，按当前筛选实时计算。
            </p>
          </div>
          <NumberRow
            id="fmt-decor-font"
            label="字号"
            min={8}
            max={72}
            value={deco.fontSize}
            onChange={(v) => setDeco({ fontSize: v })}
          />
          <ToggleRow
            id="fmt-decor-bold"
            label="加粗"
            checked={deco.bold}
            onChange={(v) => setDeco({ bold: v })}
          />
          <ColorRow
            id="fmt-decor-color"
            label="颜色"
            value={deco.color}
            onChange={(v) => setDeco({ color: v })}
          />
          <SelectRow
            id="fmt-decor-align"
            label="水平对齐"
            value={deco.align}
            options={[
              { value: "left", label: "左" },
              { value: "center", label: "中" },
              { value: "right", label: "右" },
            ]}
            onChange={(v) => setDeco({ align: v as WidgetStyle["titleAlign"] })}
          />
          <SelectRow
            id="fmt-decor-valign"
            label="垂直对齐"
            value={deco.verticalAlign}
            options={[
              { value: "top", label: "上" },
              { value: "middle", label: "中" },
              { value: "bottom", label: "下" },
            ]}
            onChange={(v) =>
              setDeco({ verticalAlign: v as DecorationConfig["verticalAlign"] })
            }
          />
        </FormatGroup>
      ) : null}

      {widget.type === "image" ? (
        <FormatGroup title="图像" defaultOpen>
          <div className="space-y-1 pb-1">
            <Label htmlFor="fmt-decor-image" className="text-xs text-muted-foreground">
              图片地址
            </Label>
            <Input
              id="fmt-decor-image"
              value={deco.imageUrl}
              onChange={(e) => setDeco({ imageUrl: e.target.value })}
              placeholder="https://… 或 data:image/…"
              className="h-7 text-xs"
            />
          </div>
          <SelectRow
            id="fmt-decor-fit"
            label="填充方式"
            value={deco.imageFit}
            options={[
              { value: "contain", label: "适应" },
              { value: "cover", label: "填充" },
              { value: "fill", label: "拉伸" },
            ]}
            onChange={(v) =>
              setDeco({ imageFit: v as DecorationConfig["imageFit"] })
            }
          />
        </FormatGroup>
      ) : null}

      {widget.type === "shape" || widget.type === "button" ? (
        <FormatGroup title={widget.type === "button" ? "按钮" : "形状"} defaultOpen>
          {widget.type === "button" ? (
            <SelectRow
              id="fmt-decor-action"
              label="动作"
              value={deco.action}
              options={BUTTON_ACTIONS.map((a) => ({ value: a.key, label: a.label }))}
              onChange={(v) => setDeco({ action: v as ButtonAction })}
            />
          ) : null}
          {widget.type === "shape" ? (
            <SelectRow
              id="fmt-decor-shape"
              label="形状"
              value={deco.shape}
              options={SHAPE_GROUPS.flatMap((g) =>
                g.items.map((i) => ({ value: i.key, label: `${g.label} / ${i.label}` })),
              )}
              onChange={(v) => setDeco({ shape: v as DecorationConfig["shape"] })}
            />
          ) : null}
          {deco.shape !== "line" ? (
            <ColorRow
              id="fmt-decor-fill"
              label="填充颜色"
              value={deco.fill}
              onChange={(v) => setDeco({ fill: v })}
              clearable
            />
          ) : null}
          <ColorRow
            id="fmt-decor-stroke"
            label="边框颜色"
            value={deco.stroke}
            onChange={(v) => setDeco({ stroke: v })}
          />
          <NumberRow
            id="fmt-decor-stroke-w"
            label="边框宽度"
            min={0}
            max={12}
            value={deco.strokeWidth}
            onChange={(v) => setDeco({ strokeWidth: v })}
          />
          {deco.shape === "rect" ? (
            <NumberRow
              id="fmt-decor-radius"
              label="圆角"
              min={0}
              max={64}
              value={deco.radius}
              onChange={(v) => setDeco({ radius: v })}
            />
          ) : null}
        </FormatGroup>
      ) : null}

      <FormatGroup title="常规" defaultOpen={isDecor}>
        <ColorRow
          id="fmt-bg"
          label="背景色"
          value={st.background}
          onChange={(v) => setStyle({ background: v })}
          clearable
          fallback="#ffffff"
        />
        <NumberRow
          id="fmt-bg-opacity"
          label="背景不透明度"
          min={0}
          max={100}
          value={st.backgroundOpacity}
          onChange={(v) => setStyle({ backgroundOpacity: v })}
        />
        <NumberRow
          id="fmt-padding"
          label="内边距"
          min={0}
          max={48}
          value={st.padding}
          onChange={(v) => setStyle({ padding: v })}
        />
      </FormatGroup>

      <FormatGroup title="效果">
        <ColorRow
          id="fmt-border"
          label="边框颜色"
          value={st.borderColor}
          onChange={(v) => setStyle({ borderColor: v })}
        />
        <NumberRow
          id="fmt-border-w"
          label="边框宽度"
          min={0}
          max={12}
          value={st.borderWidth}
          onChange={(v) => setStyle({ borderWidth: v })}
        />
        <NumberRow
          id="fmt-radius"
          label="圆角"
          min={0}
          max={48}
          value={st.borderRadius}
          onChange={(v) => setStyle({ borderRadius: v })}
        />
        <SelectRow
          id="fmt-shadow"
          label="阴影"
          value={st.shadow}
          options={[
            { value: "none", label: "无" },
            { value: "sm", label: "小" },
            { value: "md", label: "中" },
            { value: "lg", label: "大" },
          ]}
          onChange={(v) => setStyle({ shadow: v as WidgetShadow })}
        />
        <ToggleRow
          id="fmt-gradient-on"
          label="背景渐变"
          checked={!!st.gradient}
          onChange={(checked) =>
            setStyle({
              gradient: checked
                ? { from: "#ffffff", to: "#f1f5f9", angle: 135 }
                : null,
            })
          }
        />
        {st.gradient ? (
          <>
            <ColorRow
              id="fmt-gradient-from"
              label="渐变起始色"
              value={st.gradient.from}
              onChange={(v) =>
                setStyle({ gradient: { ...st.gradient!, from: v } })
              }
            />
            <ColorRow
              id="fmt-gradient-to"
              label="渐变结束色"
              value={st.gradient.to}
              onChange={(v) => setStyle({ gradient: { ...st.gradient!, to: v } })}
            />
            <NumberRow
              id="fmt-gradient-angle"
              label="渐变角度"
              min={0}
              max={360}
              value={st.gradient.angle}
              onChange={(v) =>
                setStyle({ gradient: { ...st.gradient!, angle: v } })
              }
            />
          </>
        ) : null}
        <NumberRow
          id="fmt-blur"
          label="背景模糊（毛玻璃）"
          min={0}
          max={40}
          value={st.backdropBlur ?? 0}
          onChange={(v) => setStyle({ backdropBlur: v })}
        />
        <ToggleRow
          id="fmt-glow-on"
          label="外发光"
          checked={!!st.glow}
          onChange={(checked) =>
            setStyle({
              glow: checked ? { color: "#3b82f6", blur: 18 } : null,
            })
          }
        />
        {st.glow ? (
          <>
            <ColorRow
              id="fmt-glow-color"
              label="发光颜色"
              value={st.glow.color}
              onChange={(v) => setStyle({ glow: { ...st.glow!, color: v } })}
            />
            <NumberRow
              id="fmt-glow-blur"
              label="发光半径"
              min={0}
              max={60}
              value={st.glow.blur}
              onChange={(v) => setStyle({ glow: { ...st.glow!, blur: v } })}
            />
          </>
        ) : null}
        <Button
          size="sm"
          variant="ghost"
          className="h-7 w-full justify-start px-1 text-xs text-muted-foreground hover:text-foreground"
          onClick={() => onChange({ style: { ...DEFAULT_WIDGET_STYLE } })}
        >
          恢复默认外观
        </Button>
      </FormatGroup>

      {!isDecor ? (
        <FormatGroup title="图例" defaultOpen>
          <ToggleRow
            id="fmt-legend"
            label="显示图例"
            checked={widget.showLegend ?? true}
            onChange={(checked) => onChange({ showLegend: checked })}
            disabled={
              widget.type === "table" ||
              widget.type === "kpi" ||
              widget.type === "funnel" ||
              widget.type === "decomposition" ||
              (widget.type === "treemap" && !widget.encoding.series)
            }
          />
        </FormatGroup>
      ) : null}
      {BAR_TYPES.includes(widget.type) ? (
        <BarFormatSection widget={widget} onChange={onChange} dataset={dataset} />
      ) : null}
      {widget.type === "gauge" ? (
        <GaugeFormatSection widget={widget} onChange={onChange} />
      ) : null}
      {widget.type === "kpi" ? (
        <KpiFormatSection widget={widget} onChange={onChange} />
      ) : null}
      {widget.type === "calendar" ? (
        <CalendarFormatSection widget={widget} onChange={onChange} />
      ) : null}
      {widget.type === "gantt" ? (
        <GanttFormatSection widget={widget} onChange={onChange} dataset={dataset} />
      ) : null}
      {CONDITIONAL_TYPES.includes(widget.type) ? (
        <ConditionalFormatSection
          widget={widget}
          onChange={onChange}
          measureOptions={measureOptions}
        />
      ) : null}
      {sortable ? (
        <FormatGroup title="排序与 Top N">
          <SelectRow
            id="fmt-sort-by"
            label="排序依据"
            value={sortValue}
            options={[
              { value: "none", label: "默认" },
              { value: "dimension", label: "维度" },
              ...measureOptions,
            ]}
            onChange={setSort}
          />
          <SelectRow
            id="fmt-sort-dir"
            label="排序方向"
            value={widget.sort?.desc ? "desc" : "asc"}
            options={[
              { value: "desc", label: "降序" },
              { value: "asc", label: "升序" },
            ]}
            onChange={(v) =>
              onChange({
                sort: {
                  by: widget.sort?.by ?? "dimension",
                  ...(widget.sort?.by === "measure" && widget.sort.measure
                    ? { measure: widget.sort.measure }
                    : {}),
                  desc: v === "desc",
                },
              })
            }
          />
          <NumberRow
            id="fmt-topn"
            label="前 N 项（0 为不限）"
            min={0}
            max={100}
            value={widget.topN?.n ?? 0}
            onChange={(v) => setTopN({ n: v })}
          />
          <ToggleRow
            id="fmt-topn-other"
            label="其余合并为「其它」"
            checked={widget.topN?.other ?? true}
            disabled={!widget.topN}
            onChange={(v) => setTopN({ other: v })}
          />
          <p className="pt-1 text-[11px] leading-relaxed text-muted-foreground">
            仅 sum / count 聚合会把其余项合并为「其它」。
          </p>
        </FormatGroup>
      ) : null}
      {widget.type === "map" ? (
        <FormatGroup title="地图" defaultOpen>
          <div className="space-y-1 pt-1">
            <Label
              htmlFor="fmt-map-region"
              className="text-xs text-muted-foreground"
            >
              地图区域
            </Label>
            <Select
              value={widget.mapRegion ?? "auto"}
              onValueChange={(v) => onChange({ mapRegion: v as MapRegion })}
            >
              <SelectTrigger id="fmt-map-region" className="h-7 text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="auto" className="text-xs">
                  自动
                </SelectItem>
                <SelectItem value="china" className="text-xs">
                  中国
                </SelectItem>
                <SelectItem value="world" className="text-xs">
                  世界
                </SelectItem>
              </SelectContent>
            </Select>
          </div>
        </FormatGroup>
      ) : null}
      {widget.type === "matrix" ? (
        <FormatGroup title="数据透视表" defaultOpen>
          <ToggleRow
            id="fmt-matrix-totals"
            label="显示行列总计"
            checked={widget.showTotals ?? true}
            onChange={(checked) => onChange({ showTotals: checked })}
          />
        </FormatGroup>
      ) : null}
      {widget.type === "treemap" ? (
        <TreemapFormat widget={widget} onChange={onChange} />
      ) : null}
      {widget.type === "decomposition" ? (
        <DecompositionFormat widget={widget} onChange={onChange} />
      ) : null}
    </div>
  );
}

/** 柱形 / 条形图增强分区：坐标轴与网格、圆角、柱宽、数值标签、渐变 / 条纹、分类自定义色 */
function BarFormatSection({
  widget,
  onChange,
  dataset,
}: {
  widget: ChartWidget;
  onChange: (patch: Partial<ChartWidget>) => void;
  dataset: Dataset | undefined;
}) {
  const cfg = widget.bar ?? {};
  const update = (patch: Partial<BarOptions>) =>
    onChange({ bar: { ...cfg, ...patch } });
  const stacked = STACKED_TYPES.includes(widget.type);

  // 分类自定义颜色：取维度列前若干个去重取值（日期列取值过长，不提供）
  const dimension = widget.encoding.dimension;
  const dimensionCol = dataset?.columns.find((c) => c.name === dimension);
  const categories: string[] = [];
  if (dataset && dimension && dimensionCol && dimensionCol.type !== "date") {
    const colIdx = dataset.columns.findIndex((c) => c.name === dimension);
    const seen = new Set<string>();
    for (const row of dataset.rows) {
      if (categories.length >= 12) break;
      const raw = row[colIdx];
      const label =
        raw === null || raw === undefined || raw === "" ? "(空)" : String(raw);
      if (seen.has(label)) continue;
      seen.add(label);
      categories.push(label);
    }
  }

  return (
    <FormatGroup title="柱形 / 条形">
      <ToggleRow
        id="fmt-bar-hide-axes"
        label="隐藏坐标轴"
        checked={!!cfg.hideAxes}
        onChange={(v) => update({ hideAxes: v })}
      />
      <ToggleRow
        id="fmt-bar-hide-grid"
        label="隐藏网格线"
        checked={!!cfg.hideGrid}
        onChange={(v) => update({ hideGrid: v })}
      />
      <NumberRow
        id="fmt-bar-radius"
        label={stacked ? "圆角（堆叠顶部）" : "柱形圆角"}
        min={0}
        max={24}
        value={cfg.cornerRadius ?? (stacked ? 0 : 3)}
        onChange={(v) => update({ cornerRadius: v })}
      />
      <NumberRow
        id="fmt-bar-size"
        label="柱形宽度（0=自动）"
        min={0}
        max={120}
        value={cfg.barSize ?? 0}
        onChange={(v) => update({ barSize: v > 0 ? v : undefined })}
      />
      <ToggleRow
        id="fmt-bar-labels"
        label="显示数值标签"
        checked={!!cfg.showValueLabels}
        onChange={(v) => update({ showValueLabels: v })}
      />
      <ToggleRow
        id="fmt-bar-gradient"
        label="渐变填充"
        checked={!!cfg.gradient}
        onChange={(v) => update({ gradient: v })}
      />
      <SelectRow
        id="fmt-bar-pattern"
        label="填充纹理"
        value={cfg.pattern ?? "none"}
        options={[
          { value: "none", label: "无" },
          { value: "stripes", label: "斜条纹" },
        ]}
        onChange={(v) => update({ pattern: v as BarOptions["pattern"] })}
      />
      {categories.length > 0 ? (
        <div className="space-y-0.5 pt-1">
          <div className="text-[11px] text-muted-foreground">分类颜色</div>
          {categories.map((label, i) => (
            <ColorRow
              key={label}
              id={`fmt-bar-cat-${i}`}
              label={label}
              value={cfg.categoryColors?.[label] ?? ""}
              fallback={colorAt(i)}
              clearable
              onChange={(v) => {
                const next = { ...(cfg.categoryColors ?? {}) };
                if (v) next[label] = v;
                else delete next[label];
                update({
                  categoryColors:
                    Object.keys(next).length > 0 ? next : undefined,
                });
              }}
            />
          ))}
        </div>
      ) : null}
    </FormatGroup>
  );
}

/** 仪表盘（gauge）格式分区：中心数值、角度、厚度与端点 */
function GaugeFormatSection({
  widget,
  onChange,
}: {
  widget: ChartWidget;
  onChange: (patch: Partial<ChartWidget>) => void;
}) {
  const cfg = widget.gauge ?? {};
  const update = (patch: Partial<GaugeOptions>) =>
    onChange({ gauge: { ...cfg, ...patch } });
  return (
    <FormatGroup title="仪表盘" defaultOpen>
      <SelectRow
        id="fmt-gauge-center"
        label="中心数值"
        value={cfg.centerMode ?? "percent"}
        options={[
          { value: "percent", label: "首段占比" },
          { value: "total", label: "合计" },
          { value: "first", label: "首段值" },
        ]}
        onChange={(v) => update({ centerMode: v as GaugeOptions["centerMode"] })}
      />
      <div className="space-y-1 py-1">
        <Label htmlFor="fmt-gauge-label" className="text-xs text-muted-foreground">
          中心标签
        </Label>
        <Input
          id="fmt-gauge-label"
          value={cfg.centerLabel ?? ""}
          onChange={(e) => update({ centerLabel: e.target.value })}
          placeholder="留空使用首段分类名 / 合计"
          className="h-7 text-xs"
        />
      </div>
      <NumberRow
        id="fmt-gauge-start"
        label="起始角度"
        min={0}
        max={360}
        value={cfg.startAngle ?? 180}
        onChange={(v) => update({ startAngle: v })}
      />
      <NumberRow
        id="fmt-gauge-sweep"
        label="扫过角度"
        min={30}
        max={360}
        value={cfg.sweepAngle ?? 180}
        onChange={(v) => update({ sweepAngle: v })}
      />
      <NumberRow
        id="fmt-gauge-thick"
        label="环厚度"
        min={4}
        max={40}
        value={cfg.thickness ?? 16}
        onChange={(v) => update({ thickness: v })}
      />
      <ToggleRow
        id="fmt-gauge-rounded"
        label="圆角端点"
        checked={cfg.rounded ?? true}
        onChange={(v) => update({ rounded: v })}
      />
      <ColorRow
        id="fmt-gauge-track"
        label="轨道底色"
        value={cfg.trackColor ?? ""}
        fallback="#cbd5e1"
        clearable
        onChange={(v) => update({ trackColor: v })}
      />
    </FormatGroup>
  );
}

/** 数值卡（KPI）格式分区：副标题、趋势、进度条、图标、数值颜色与字号、对齐 */
function KpiFormatSection({
  widget,
  onChange,
}: {
  widget: ChartWidget;
  onChange: (patch: Partial<ChartWidget>) => void;
}) {
  const cfg = widget.kpi ?? {};
  const update = (patch: Partial<KpiOptions>) =>
    onChange({ kpi: { ...cfg, ...patch } });
  const trend = cfg.trend ?? {};
  return (
    <FormatGroup title="数值卡" defaultOpen>
      <div className="space-y-1 py-1">
        <Label htmlFor="fmt-kpi-subtitle" className="text-xs text-muted-foreground">
          副标题
        </Label>
        <Input
          id="fmt-kpi-subtitle"
          value={cfg.subtitle ?? ""}
          onChange={(e) => update({ subtitle: e.target.value })}
          placeholder="如：本月累计"
          className="h-7 text-xs"
        />
      </div>
      <div className="space-y-1 py-1">
        <Label htmlFor="fmt-kpi-icon" className="text-xs text-muted-foreground">
          图标（emoji 或字符）
        </Label>
        <Input
          id="fmt-kpi-icon"
          value={cfg.icon ?? ""}
          onChange={(e) => update({ icon: e.target.value })}
          placeholder="如：💰"
          className="h-7 text-xs"
        />
      </div>
      <SelectRow
        id="fmt-kpi-align"
        label="对齐"
        value={cfg.align ?? "center"}
        options={[
          { value: "left", label: "左" },
          { value: "center", label: "中" },
          { value: "right", label: "右" },
        ]}
        onChange={(v) => update({ align: v as KpiOptions["align"] })}
      />
      <ColorRow
        id="fmt-kpi-color"
        label="数值颜色"
        value={cfg.valueColor ?? ""}
        fallback="#2563eb"
        clearable
        onChange={(v) => update({ valueColor: v })}
      />
      <NumberRow
        id="fmt-kpi-size"
        label="数值字号（0=自动）"
        min={0}
        max={96}
        value={cfg.valueFontSize ?? 0}
        onChange={(v) => update({ valueFontSize: v > 0 ? v : undefined })}
      />
      <div className="space-y-1 py-1">
        <Label htmlFor="fmt-kpi-trend" className="text-xs text-muted-foreground">
          趋势 / 对比文本
        </Label>
        <Input
          id="fmt-kpi-trend"
          value={trend.text ?? ""}
          onChange={(e) =>
            update({ trend: { ...trend, text: e.target.value } })
          }
          placeholder="如：12.5%"
          className="h-7 text-xs"
        />
      </div>
      <SelectRow
        id="fmt-kpi-trend-dir"
        label="趋势方向"
        value={trend.direction ?? "up"}
        options={[
          { value: "up", label: "上升" },
          { value: "down", label: "下降" },
          { value: "flat", label: "持平" },
        ]}
        onChange={(v) =>
          update({ trend: { ...trend, direction: v as "up" | "down" | "flat" } })
        }
      />
      <NumberRow
        id="fmt-kpi-progress"
        label="进度条（0=不显示）"
        min={0}
        max={100}
        value={cfg.progress ?? 0}
        onChange={(v) => update({ progress: v > 0 ? v : undefined })}
      />
      <ColorRow
        id="fmt-kpi-progress-color"
        label="进度条颜色"
        value={cfg.progressColor ?? ""}
        fallback="#2563eb"
        clearable
        onChange={(v) => update({ progressColor: v })}
      />
    </FormatGroup>
  );
}

/** 日历视觉对象格式分区 */
function CalendarFormatSection({
  widget,
  onChange,
}: {
  widget: ChartWidget;
  onChange: (patch: Partial<ChartWidget>) => void;
}) {
  const cfg = widget.calendar ?? {};
  const update = (patch: Partial<CalendarOptions>) =>
    onChange({ calendar: { ...cfg, ...patch } });
  return (
    <FormatGroup title="日历" defaultOpen>
      <SelectRow
        id="fmt-cal-week"
        label="一周起始"
        value={String(cfg.weekStart ?? 1)}
        options={[
          { value: "1", label: "周一" },
          { value: "0", label: "周日" },
        ]}
        onChange={(v) => update({ weekStart: v === "0" ? 0 : 1 })}
      />
      <SelectRow
        id="fmt-cal-mark"
        label="日期标记"
        value={cfg.markStyle ?? "dot"}
        options={[
          { value: "dot", label: "圆点" },
          { value: "value", label: "数值" },
        ]}
        onChange={(v) => update({ markStyle: v as CalendarOptions["markStyle"] })}
      />
      <p className="pt-1 text-[11px] leading-relaxed text-muted-foreground">
        日期取「日期」字段，数值取首个度量的汇总；未放度量时按行数计数。
      </p>
    </FormatGroup>
  );
}

/** 甘特图视觉对象格式分区：起止日期、进度字段、刻度与颜色 */
function GanttFormatSection({
  widget,
  onChange,
  dataset,
}: {
  widget: ChartWidget;
  onChange: (patch: Partial<ChartWidget>) => void;
  dataset: Dataset | undefined;
}) {
  const cfg = widget.gantt ?? {};
  const update = (patch: Partial<GanttOptions>) =>
    onChange({ gantt: { ...cfg, ...patch } });
  const columns = dataset?.columns ?? [];
  const dateCols = columns.filter((c) => c.type === "date");
  const numericCols = columns.filter((c) => c.type === "number");
  const dateFieldOptions = (dateCols.length > 0 ? dateCols : columns).map((c) => ({
    value: c.name,
    label: c.name,
  }));
  const progressOptions = [
    { value: "__none__", label: "无" },
    ...numericCols.map((c) => ({ value: c.name, label: c.name })),
  ];
  return (
    <FormatGroup title="甘特图" defaultOpen>
      {dateFieldOptions.length > 0 ? (
        <>
          <SelectRow
            id="fmt-gantt-start"
            label="开始日期"
            value={cfg.startField ?? dateFieldOptions[0].value}
            options={dateFieldOptions}
            onChange={(v) => update({ startField: v })}
          />
          <SelectRow
            id="fmt-gantt-end"
            label="结束日期"
            value={
              cfg.endField ??
              dateFieldOptions[1]?.value ??
              dateFieldOptions[0].value
            }
            options={dateFieldOptions}
            onChange={(v) => update({ endField: v })}
          />
        </>
      ) : (
        <p className="py-1 text-[11px] leading-relaxed text-muted-foreground">
          数据集没有可用字段，无法设置时间轴。
        </p>
      )}
      <SelectRow
        id="fmt-gantt-progress"
        label="进度字段"
        value={cfg.progressField ?? "__none__"}
        options={progressOptions}
        onChange={(v) =>
          update({ progressField: v === "__none__" ? undefined : v })
        }
      />
      <SelectRow
        id="fmt-gantt-scale"
        label="时间刻度"
        value={cfg.scale ?? "day"}
        options={[
          { value: "day", label: "日" },
          { value: "week", label: "周" },
          { value: "month", label: "月" },
        ]}
        onChange={(v) => update({ scale: v as GanttOptions["scale"] })}
      />
      <ColorRow
        id="fmt-gantt-color"
        label="任务条颜色"
        value={cfg.color ?? ""}
        fallback="#2563eb"
        clearable
        onChange={(v) => update({ color: v })}
      />
      <p className="pt-1 text-[11px] leading-relaxed text-muted-foreground">
        每行渲染为一根任务条，任务名取「任务」字段；不设置颜色时按调色板轮换。
      </p>
    </FormatGroup>
  );
}

/** 条件格式分区：数据条 / 色阶 / 图标 / 规则（表格、矩阵、柱形图） */
function ConditionalFormatSection({
  widget,
  onChange,
  measureOptions,
}: {
  widget: ChartWidget;
  onChange: (patch: Partial<ChartWidget>) => void;
  measureOptions: Array<{ value: string; label: string }>;
}) {
  const cfg = conditionalOf(widget) ?? DEFAULT_CONDITIONAL;
  const update = (patch: Partial<ConditionalFormat>) =>
    onChange({ conditional: { ...cfg, ...patch } });
  const setRule = (id: string, patch: Partial<ConditionalRule>) =>
    update({ rules: cfg.rules.map((r) => (r.id === id ? { ...r, ...patch } : r)) });
  const addRule = () =>
    update({
      rules: [
        ...cfg.rules,
        {
          id: uid("rule"),
          operator: "gt",
          threshold: "avg",
          background: "#fde2e1",
          color: "#9f1239",
        },
      ],
    });
  const removeRule = (id: string) =>
    update({ rules: cfg.rules.filter((r) => r.id !== id) });

  return (
    <FormatGroup title="条件格式">
      <SelectRow
        id="fmt-cond-mode"
        label="类型"
        value={cfg.mode}
        options={CONDITIONAL_MODES.map((m) => ({ value: m.value, label: m.label }))}
        onChange={(v) => update({ mode: v as ConditionalFormat["mode"] })}
      />
      {cfg.mode !== "none" ? (
        <>
          <SelectRow
            id="fmt-cond-field"
            label="作用列"
            value={cfg.fields?.[0] ?? ""}
            options={[{ value: "", label: "全部数值列" }, ...measureOptions]}
            onChange={(v) => update({ fields: v ? [v] : [] })}
          />
          {cfg.mode === "dataBar" ? (
            <ColorRow
              id="fmt-cond-bar"
              label="数据条颜色"
              value={cfg.barColor}
              onChange={(v) => update({ barColor: v })}
            />
          ) : null}
          {cfg.mode === "colorScale" ? (
            <>
              <ToggleRow
                id="fmt-cond-three"
                label="三色色阶"
                checked={cfg.threeColor}
                onChange={(v) => update({ threeColor: v })}
              />
              <ColorRow
                id="fmt-cond-min"
                label="最小值颜色"
                value={cfg.minColor}
                onChange={(v) => update({ minColor: v })}
              />
              {cfg.threeColor ? (
                <ColorRow
                  id="fmt-cond-mid"
                  label="中间值颜色"
                  value={cfg.midColor}
                  onChange={(v) => update({ midColor: v })}
                />
              ) : null}
              <ColorRow
                id="fmt-cond-max"
                label="最大值颜色"
                value={cfg.maxColor}
                onChange={(v) => update({ maxColor: v })}
              />
            </>
          ) : null}
          {cfg.mode === "iconSet" ? (
            <ColorRow
              id="fmt-cond-icon"
              label="图标颜色"
              value={cfg.iconColor}
              onChange={(v) => update({ iconColor: v })}
            />
          ) : null}
          {cfg.mode === "rules" ? (
            <>
              {cfg.rules.map((rule) => (
                <div key={rule.id} className="space-y-1 rounded border p-1.5">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] text-muted-foreground">规则</span>
                    <button
                      type="button"
                      title="删除规则"
                      aria-label="删除规则"
                      onClick={() => removeRule(rule.id)}
                      className="rounded p-0.5 text-muted-foreground hover:text-destructive"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </div>
                  <SelectRow
                    id={`rule-op-${rule.id}`}
                    label="条件"
                    value={rule.operator}
                    options={OPERATOR_OPTIONS.map((o) => ({
                      value: o.value,
                      label: o.label,
                    }))}
                    onChange={(v) =>
                      setRule(rule.id, {
                        operator: v as ConditionalRule["operator"],
                      })
                    }
                  />
                  <SelectRow
                    id={`rule-th-${rule.id}`}
                    label="阈值"
                    value={rule.threshold}
                    options={THRESHOLD_OPTIONS.map((o) => ({
                      value: o.value,
                      label: o.label,
                    }))}
                    onChange={(v) =>
                      setRule(rule.id, {
                        threshold: v as ConditionalRule["threshold"],
                      })
                    }
                  />
                  {rule.threshold === "value" ? (
                    <div className="flex items-center justify-between py-1">
                      <Label
                        htmlFor={`rule-v-${rule.id}`}
                        className="text-xs font-normal"
                      >
                        数值
                      </Label>
                      <Input
                        id={`rule-v-${rule.id}`}
                        type="number"
                        step="any"
                        value={rule.value ?? ""}
                        onChange={(e) =>
                          setRule(rule.id, {
                            value:
                              e.target.value === ""
                                ? undefined
                                : Number(e.target.value),
                          })
                        }
                        className="h-6 w-20 text-xs"
                      />
                    </div>
                  ) : null}
                  <ColorRow
                    id={`rule-bg-${rule.id}`}
                    label="填充色"
                    value={rule.background ?? "#fde2e1"}
                    onChange={(v) => setRule(rule.id, { background: v })}
                  />
                  <ColorRow
                    id={`rule-fg-${rule.id}`}
                    label="文字色"
                    value={rule.color ?? "#9f1239"}
                    onChange={(v) => setRule(rule.id, { color: v })}
                  />
                  <ToggleRow
                    id={`rule-bold-${rule.id}`}
                    label="加粗"
                    checked={rule.bold ?? false}
                    onChange={(v) => setRule(rule.id, { bold: v })}
                  />
                </div>
              ))}
              <Button
                size="sm"
                variant="ghost"
                className="h-7 w-full justify-start px-1 text-xs text-muted-foreground hover:text-foreground"
                onClick={addRule}
              >
                <Plus className="h-3.5 w-3.5" />
                添加规则
              </Button>
            </>
          ) : null}
          <Button
            size="sm"
            variant="ghost"
            className="h-7 w-full justify-start px-1 text-xs text-muted-foreground hover:text-foreground"
            onClick={() => onChange({ conditional: undefined })}
          >
            清除条件格式
          </Button>
        </>
      ) : null}
    </FormatGroup>
  );
}

const LINE_KIND_OPTIONS: Array<{ value: ReferenceLine["kind"]; label: string }> = [
  { value: "avg", label: "平均值线" },
  { value: "median", label: "中位数线" },
  { value: "max", label: "最大值线" },
  { value: "min", label: "最小值线" },
  { value: "target", label: "目标值" },
  { value: "value", label: "固定值" },
];

/** 参考线与目标带分区（均值线 / 目标值 / 区间阴影），按「分析」页签的搜索词过滤 */
function ReferenceSection({
  widget,
  onChange,
  query = "",
}: {
  widget: ChartWidget;
  onChange: (patch: Partial<ChartWidget>) => void;
  /** 搜索词：命中分区名称时保留该分区 */
  query?: string;
}) {
  const cfg: WidgetReference = widget.reference ?? { lines: [], bands: [] };
  const update = (patch: Partial<WidgetReference>) =>
    onChange({ reference: { ...cfg, ...patch } });
  const setLine = (id: string, patch: Partial<ReferenceLine>) =>
    update({
      lines: cfg.lines.map((l) => (l.id === id ? { ...l, ...patch } : l)),
    });
  const setBand = (id: string, patch: Partial<ReferenceBand>) =>
    update({
      bands: cfg.bands.map((b) => (b.id === id ? { ...b, ...patch } : b)),
    });
  const needsValue = (kind: ReferenceLine["kind"]) =>
    kind === "target" || kind === "value";

  const q = query.trim();
  const showLines = !q || "参考线".includes(q);
  const showBands = !q || "目标带".includes(q);

  return (
    <>
    {showLines ? (
    <FormatGroup title="参考线" defaultOpen>
      {cfg.lines.map((line) => (
        <div key={line.id} className="space-y-1 rounded border p-1.5">
          <div className="flex items-center justify-between">
            <span className="text-[11px] text-muted-foreground">参考线</span>
            <button
              type="button"
              title="删除参考线"
              aria-label="删除参考线"
              onClick={() =>
                update({ lines: cfg.lines.filter((l) => l.id !== line.id) })
              }
              className="rounded p-0.5 text-muted-foreground hover:text-destructive"
            >
              <X className="h-3 w-3" />
            </button>
          </div>
          <SelectRow
            id={`ref-line-kind-${line.id}`}
            label="类型"
            value={line.kind}
            options={LINE_KIND_OPTIONS.map((o) => ({ value: o.value, label: o.label }))}
            onChange={(v) =>
              setLine(line.id, { kind: v as ReferenceLine["kind"] })
            }
          />
          {needsValue(line.kind) ? (
            <div className="flex items-center justify-between py-1">
              <Label
                htmlFor={`ref-line-value-${line.id}`}
                className="text-xs font-normal"
              >
                数值
              </Label>
              <Input
                id={`ref-line-value-${line.id}`}
                type="number"
                step="any"
                value={line.value ?? ""}
                onChange={(e) =>
                  setLine(line.id, {
                    value:
                      e.target.value === "" ? undefined : Number(e.target.value),
                  })
                }
                className="h-6 w-20 text-xs"
              />
            </div>
          ) : null}
          <div className="flex items-center justify-between py-1">
            <Label
              htmlFor={`ref-line-label-${line.id}`}
              className="text-xs font-normal"
            >
              标签
            </Label>
            <Input
              id={`ref-line-label-${line.id}`}
              value={line.label ?? ""}
              onChange={(e) => setLine(line.id, { label: e.target.value })}
              placeholder="留空自动生成"
              className="h-6 w-28 text-xs"
            />
          </div>
          <ColorRow
            id={`ref-line-color-${line.id}`}
            label="颜色"
            value={line.color}
            onChange={(v) => setLine(line.id, { color: v })}
          />
          <ToggleRow
            id={`ref-line-dash-${line.id}`}
            label="虚线"
            checked={line.dashed}
            onChange={(v) => setLine(line.id, { dashed: v })}
          />
        </div>
      ))}
      <Button
        size="sm"
        variant="ghost"
        className="h-7 w-full justify-start px-1 text-xs text-muted-foreground hover:text-foreground"
        onClick={() =>
          update({
            lines: [
              ...cfg.lines,
              {
                id: uid("ref"),
                kind: "avg",
                color: "#64748b",
                dashed: true,
              },
            ],
          })
        }
      >
        <Plus className="h-3.5 w-3.5" />
        添加参考线
      </Button>
    </FormatGroup>
    ) : null}
    {showBands ? (
    <FormatGroup title="目标带" defaultOpen>
      {cfg.bands.map((band) => (
        <div key={band.id} className="space-y-1 rounded border p-1.5">
          <div className="flex items-center justify-between">
            <span className="text-[11px] text-muted-foreground">目标带</span>
            <button
              type="button"
              title="删除目标带"
              aria-label="删除目标带"
              onClick={() =>
                update({ bands: cfg.bands.filter((b) => b.id !== band.id) })
              }
              className="rounded p-0.5 text-muted-foreground hover:text-destructive"
            >
              <X className="h-3 w-3" />
            </button>
          </div>
          <div className="flex items-center justify-between py-1">
            <Label
              htmlFor={`ref-band-from-${band.id}`}
              className="text-xs font-normal"
            >
              起点 / 终点
            </Label>
            <div className="flex items-center gap-1">
              <Input
                id={`ref-band-from-${band.id}`}
                type="number"
                step="any"
                value={band.from}
                onChange={(e) =>
                  setBand(band.id, { from: Number(e.target.value) || 0 })
                }
                className="h-6 w-16 text-xs"
              />
              <Input
                aria-label="终点"
                type="number"
                step="any"
                value={band.to}
                onChange={(e) =>
                  setBand(band.id, { to: Number(e.target.value) || 0 })
                }
                className="h-6 w-16 text-xs"
              />
            </div>
          </div>
          <div className="flex items-center justify-between py-1">
            <Label
              htmlFor={`ref-band-label-${band.id}`}
              className="text-xs font-normal"
            >
              标签
            </Label>
            <Input
              id={`ref-band-label-${band.id}`}
              value={band.label ?? ""}
              onChange={(e) => setBand(band.id, { label: e.target.value })}
              placeholder="可选"
              className="h-6 w-28 text-xs"
            />
          </div>
          <ColorRow
            id={`ref-band-color-${band.id}`}
            label="颜色"
            value={band.color}
            onChange={(v) => setBand(band.id, { color: v })}
          />
          <NumberRow
            id={`ref-band-opacity-${band.id}`}
            label="不透明度"
            min={0}
            max={100}
            value={band.opacity}
            onChange={(v) => setBand(band.id, { opacity: v })}
          />
        </div>
      ))}
      <Button
        size="sm"
        variant="ghost"
        className="h-7 w-full justify-start px-1 text-xs text-muted-foreground hover:text-foreground"
        onClick={() =>
          update({
            bands: [
              ...cfg.bands,
              {
                id: uid("band"),
                from: 0,
                to: 100,
                color: "#94a3b8",
                opacity: 12,
              },
            ],
          })
        }
      >
        <Plus className="h-3.5 w-3.5" />
        添加目标带
      </Button>
    </FormatGroup>
    ) : null}
      {cfg.lines.length === 0 && cfg.bands.length === 0 && !q ? (
        <p className="px-1 text-[11px] leading-relaxed text-muted-foreground">
          参考线按当前聚合数据计算统计量；目标值 / 固定值直接使用输入的数值。
        </p>
      ) : null}
    </>
  );
}

/** 树状图格式分区（对齐 Power BI「设置视觉对象格式 → 树状图」） */
function TreemapFormat({
  widget,
  onChange,
}: {
  widget: ChartWidget;
  onChange: (patch: Partial<ChartWidget>) => void;
}) {
  const cfg = treemapOf(widget);
  const update = (patch: Partial<TreemapConfig>) =>
    onChange({ treemap: { ...cfg, ...patch } });

  return (
    <div className="space-y-1.5">
      <FormatGroup title="树状图" defaultOpen>
        <div className="space-y-1 pb-1">
          <Label htmlFor="fmt-treemap-color" className="text-xs text-muted-foreground">
            配色方式
          </Label>
          <Select
            value={cfg.colorMode}
            onValueChange={(v) => update({ colorMode: v as TreemapColorMode })}
          >
            <SelectTrigger id="fmt-treemap-color" className="h-7 text-xs">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="category" className="text-xs">
                按类别（详细信息）
              </SelectItem>
              <SelectItem value="value" className="text-xs">
                按值渐变
              </SelectItem>
              <SelectItem value="single" className="text-xs">
                单色
              </SelectItem>
            </SelectContent>
          </Select>
        </div>
        {cfg.colorMode !== "category" ? (
          <ColorRow
            id="fmt-treemap-base"
            label="基础颜色"
            value={cfg.baseColor}
            onChange={(v) => update({ baseColor: v })}
          />
        ) : null}
        <div className="flex items-center justify-between py-1">
          <Label htmlFor="fmt-treemap-gap" className="text-xs font-normal">
            分组间距
          </Label>
          <Input
            id="fmt-treemap-gap"
            type="number"
            min={0}
            max={8}
            value={cfg.groupPadding}
            onChange={(e) =>
              update({
                groupPadding: Math.min(8, Math.max(0, Number(e.target.value) || 0)),
              })
            }
            className="h-6 w-16 text-xs"
          />
        </div>
        <ToggleRow
          id="fmt-treemap-border"
          label="显示边框"
          checked={cfg.showBorder}
          onChange={(v) => update({ showBorder: v })}
        />
      </FormatGroup>

      <FormatGroup title="数据标签" defaultOpen>
        <ToggleRow
          id="fmt-treemap-category-label"
          label="显示类别标签"
          checked={cfg.showCategoryLabels}
          onChange={(v) => update({ showCategoryLabels: v })}
        />
        <ToggleRow
          id="fmt-treemap-value-label"
          label="显示值"
          checked={cfg.showValueLabels}
          onChange={(v) => update({ showValueLabels: v })}
        />
        <div className="flex items-center justify-between py-1">
          <Label htmlFor="fmt-treemap-font" className="text-xs font-normal">
            最大字号
          </Label>
          <Input
            id="fmt-treemap-font"
            type="number"
            min={8}
            max={24}
            value={cfg.labelFontSize}
            onChange={(e) =>
              update({
                labelFontSize: Math.min(24, Math.max(8, Number(e.target.value) || 12)),
              })
            }
            className="h-6 w-16 text-xs"
          />
        </div>
        <ColorRow
          id="fmt-treemap-label-color"
          label="标签颜色"
          value={cfg.labelColor}
          onChange={(v) => update({ labelColor: v })}
        />
      </FormatGroup>
    </div>
  );
}

/** 分解树格式分区（对齐 Power BI「设置视觉对象格式 → 分解树」） */
function DecompositionFormat({
  widget,
  onChange,
}: {
  widget: ChartWidget;
  onChange: (patch: Partial<ChartWidget>) => void;
}) {
  const cfg = decompositionOf(widget);
  const update = (patch: Partial<DecompositionConfig>) =>
    onChange({ decomposition: { ...cfg, ...patch } });

  return (
    <div className="space-y-1.5">
      <FormatGroup title="分解树" defaultOpen>
        <ToggleRow
          id="fmt-decomp-bars"
          label="显示数据条"
          checked={cfg.showBars}
          onChange={(v) => update({ showBars: v })}
        />
        {cfg.showBars ? (
          <ColorRow
            id="fmt-decomp-color"
            label="数据条颜色"
            value={cfg.baseColor}
            onChange={(v) => update({ baseColor: v })}
          />
        ) : null}
        <div className="flex items-center justify-between py-1">
          <Label htmlFor="fmt-decomp-max" className="text-xs font-normal">
            每级最大节点数
          </Label>
          <Input
            id="fmt-decomp-max"
            type="number"
            min={2}
            max={20}
            value={cfg.maxBars}
            onChange={(e) =>
              update({
                maxBars: Math.min(20, Math.max(2, Number(e.target.value) || 6)),
              })
            }
            className="h-6 w-16 text-xs"
          />
        </div>
        <ToggleRow
          id="fmt-decomp-headers"
          label="显示级别标题"
          checked={cfg.showLevelHeaders}
          onChange={(v) => update({ showLevelHeaders: v })}
        />
        <ToggleRow
          id="fmt-decomp-connectors"
          label="显示连接线"
          checked={cfg.showConnectors}
          onChange={(v) => update({ showConnectors: v })}
        />
        <ToggleRow
          id="fmt-decomp-ai"
          label="启用 AI 拆分（高值 / 低值）"
          checked={cfg.aiSplits}
          onChange={(v) => update({ aiSplits: v })}
        />
      </FormatGroup>

      <FormatGroup title="数据标签" defaultOpen>
        <ToggleRow
          id="fmt-decomp-values"
          label="显示值"
          checked={cfg.showValues}
          onChange={(v) => update({ showValues: v })}
        />
        <ColorRow
          id="fmt-decomp-label-color"
          label="标签颜色"
          value={cfg.labelColor}
          onChange={(v) => update({ labelColor: v })}
        />
        <div className="flex items-center justify-between py-1">
          <Label htmlFor="fmt-decomp-font" className="text-xs font-normal">
            字号
          </Label>
          <Input
            id="fmt-decomp-font"
            type="number"
            min={8}
            max={20}
            value={cfg.fontSize}
            onChange={(e) =>
              update({
                fontSize: Math.min(20, Math.max(8, Number(e.target.value) || 11)),
              })
            }
            className="h-6 w-16 text-xs"
          />
        </div>
      </FormatGroup>
    </div>
  );
}

/** 切片器格式分区（对齐 Power BI「设置视觉对象格式 → 切片器」） */
function SlicerFormat({
  widget,
  onChange,
}: {
  widget: ChartWidget;
  onChange: (patch: Partial<ChartWidget>) => void;
}) {
  const cfg = slicerOf(widget);
  const fields = widget.filterFields ?? [];
  const update = (patch: Partial<SlicerConfig>) =>
    onChange({ slicer: { ...cfg, ...patch } });

  const listLike = cfg.type === "list" || cfg.type === "dropdown";
  const rangeLike =
    cfg.type === "between" || cfg.type === "before" || cfg.type === "after";

  return (
    <div className="space-y-1.5">
      <FormatGroup title="切片器" defaultOpen>
        <div className="space-y-1 pb-1">
          <Label htmlFor="slicer-type" className="text-xs text-muted-foreground">
            切片器类型
          </Label>
          <Select
            value={cfg.type}
            onValueChange={(v) => update({ type: v as SlicerType })}
          >
            <SelectTrigger id="slicer-type" className="h-7 text-xs">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {(Object.keys(SLICER_TYPE_LABELS) as SlicerType[]).map((t) => (
                <SelectItem key={t} value={t} className="text-xs">
                  {SLICER_TYPE_LABELS[t]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <div className="space-y-1 pb-1">
          <Label
            htmlFor="slicer-mode"
            className="text-xs text-muted-foreground"
          >
            选择模式
          </Label>
          <Select
            value={cfg.selectionMode}
            onValueChange={(v) =>
              update({ selectionMode: v as SlicerSelectionMode })
            }
          >
            <SelectTrigger id="slicer-mode" className="h-7 text-xs">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="single" className="text-xs">
                单选
              </SelectItem>
              <SelectItem value="multi" className="text-xs">
                多选（⌘/Ctrl 追加）
              </SelectItem>
            </SelectContent>
          </Select>
        </div>

        {cfg.type === "hierarchy" && fields.length < 2 ? (
          <p className="pb-1 text-[11px] leading-relaxed text-muted-foreground">
            层次结构需要两个及以上字段，请继续往「筛选字段」中拖入。
          </p>
        ) : null}
        {rangeLike && fields.length !== 1 ? (
          <p className="pb-1 text-[11px] leading-relaxed text-muted-foreground">
            每个字段各生成一个独立的区间筛选条件。
          </p>
        ) : null}

        {listLike ? (
          <>
            <ToggleRow
              id="slicer-select-all"
              label="显示「全选」"
              checked={cfg.showSelectAll}
              onChange={(v) => update({ showSelectAll: v })}
            />
            <ToggleRow
              id="slicer-search"
              label="显示搜索框"
              checked={cfg.searchable}
              onChange={(v) => update({ searchable: v })}
            />
            {cfg.type === "list" ? (
              <ToggleRow
                id="slicer-horizontal"
                label="水平排列"
                checked={cfg.horizontal}
                onChange={(v) => update({ horizontal: v })}
              />
            ) : null}
          </>
        ) : null}
      </FormatGroup>

      <FormatGroup title="标题" defaultOpen>
        <ToggleRow
          id="slicer-header"
          label="显示标题"
          checked={cfg.showHeader}
          onChange={(v) => update({ showHeader: v })}
        />
        <div className="space-y-1 pt-1">
          <Label
            htmlFor="slicer-header-text"
            className="text-xs text-muted-foreground"
          >
            标题文本
          </Label>
          <Input
            id="slicer-header-text"
            value={cfg.headerText ?? ""}
            onChange={(e) => update({ headerText: e.target.value })}
            placeholder={fields.join(" / ") || "留空则显示字段名"}
            className="h-7 text-xs"
          />
        </div>
      </FormatGroup>

      <FormatGroup title="值" defaultOpen>
        <div className="flex items-center justify-between py-1">
          <Label htmlFor="slicer-font" className="text-xs font-normal">
            字号
          </Label>
          <Input
            id="slicer-font"
            type="number"
            min={8}
            max={30}
            value={cfg.fontSize}
            onChange={(e) =>
              update({
                fontSize: Math.min(30, Math.max(8, Number(e.target.value) || 12)),
              })
            }
            className="h-6 w-16 text-xs"
          />
        </div>
        <ColorRow
          id="slicer-accent"
          label="选中颜色"
          value={cfg.accentColor}
          onChange={(v) => update({ accentColor: v })}
        />
        <ColorRow
          id="slicer-font-color"
          label="字体颜色"
          value={cfg.fontColor}
          onChange={(v) => update({ fontColor: v })}
        />
      </FormatGroup>

      <FormatGroup title="背景与边框" defaultOpen>
        <ColorRow
          id="slicer-bg"
          label="背景色"
          value={cfg.backgroundColor}
          onChange={(v) => update({ backgroundColor: v })}
        />
        <ToggleRow
          id="slicer-border"
          label="显示边框"
          checked={cfg.showBorder}
          onChange={(v) => update({ showBorder: v })}
        />
      </FormatGroup>
    </div>
  );
}

function ColorRow({
  id,
  label,
  value,
  onChange,
  clearable,
  fallback = "#ffffff",
}: {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  /** 允许清空（清空后由渲染层回退到默认值） */
  clearable?: boolean;
  /** 空值时的取色器展示色 */
  fallback?: string;
}) {
  return (
    <div className="flex items-center justify-between py-1">
      <Label htmlFor={id} className="text-xs font-normal">
        {label}
      </Label>
      <div className="flex items-center gap-1">
        {clearable && value ? (
          <button
            type="button"
            onClick={() => onChange("")}
            className="rounded p-0.5 text-muted-foreground transition-colors hover:text-foreground"
            title="清除"
          >
            <X className="h-3 w-3" />
          </button>
        ) : null}
        <input
          id={id}
          type="color"
          value={value || fallback}
          onChange={(e) => onChange(e.target.value)}
          className="h-6 w-9 cursor-pointer rounded border border-border bg-transparent p-0"
        />
      </div>
    </div>
  );
}

function NumberRow({
  id,
  label,
  min,
  max,
  value,
  onChange,
}: {
  id: string;
  label: string;
  min: number;
  max: number;
  value: number;
  onChange: (value: number) => void;
}) {
  return (
    <div className="flex items-center justify-between py-1">
      <Label htmlFor={id} className="text-xs font-normal">
        {label}
      </Label>
      <Input
        id={id}
        type="number"
        min={min}
        max={max}
        value={value}
        onChange={(e) =>
          onChange(Math.min(max, Math.max(min, Number(e.target.value) || min)))
        }
        className="h-6 w-16 text-xs"
      />
    </div>
  );
}

function SelectRow({
  id,
  label,
  value,
  options,
  onChange,
}: {
  id: string;
  label: string;
  value: string;
  options: Array<{ value: string; label: string }>;
  onChange: (value: string) => void;
}) {
  return (
    <div className="flex items-center justify-between py-1">
      <Label htmlFor={id} className="text-xs font-normal">
        {label}
      </Label>
      <Select value={value} onValueChange={onChange}>
        <SelectTrigger id={id} className="h-6 w-24 text-xs">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {options.map((o) => (
            <SelectItem key={o.value} value={o.value} className="text-xs">
              {o.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}

/** 可折叠的格式分组（对齐 Power BI 格式窗格的折叠卡片） */
function FormatGroup({
  title,
  defaultOpen = false,
  children,
}: {
  title: string;
  defaultOpen?: boolean;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div className="overflow-hidden rounded-md border">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="flex w-full items-center gap-1.5 px-2.5 py-2 text-left text-xs font-medium transition-colors hover:bg-accent/60"
      >
        <ChevronDown
          className={cn(
            "h-3.5 w-3.5 shrink-0 text-muted-foreground transition-transform",
            !open && "-rotate-90",
          )}
        />
        <span className="flex-1">{title}</span>
      </button>
      {open ? (
        <div className="space-y-1 border-t px-2.5 py-2">{children}</div>
      ) : null}
    </div>
  );
}

function ToggleRow({
  id,
  label,
  checked,
  onChange,
  disabled,
}: {
  id: string;
  label: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
}) {
  return (
    <div className="flex items-center justify-between py-1">
      <Label htmlFor={id} className="text-xs font-normal">
        {label}
      </Label>
      <Switch id={id} checked={checked} onCheckedChange={onChange} disabled={disabled} />
    </div>
  );
}

interface WellProps {
  title: string;
  placeholder?: string;
  field?: string;
  children?: ReactNode;
  empty?: boolean;
  onDropField: (field: string) => void;
  /** 接受命名度量拖放（不传则忽略度量拖放） */
  onDropMeasure?: (measureId: string) => void;
  onClear?: () => void;
}

/** 字段槽位：井名 + 拖放区（对齐 Power BI 的字段井：极简、无重边框） */
function Well({
  title,
  placeholder,
  field,
  children,
  empty,
  onDropField,
  onDropMeasure,
  onClear,
}: WellProps) {
  const [over, setOver] = useState(false);
  const isEmpty = empty ?? !field;

  return (
    <div className="space-y-1">
      <div className="px-0.5 text-xs text-muted-foreground">{title}</div>
      <div
        onDragOver={(e) => {
          e.preventDefault();
          if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setOver(false);
          const measureId = e.dataTransfer.getData("application/x-bi-measure");
          if (measureId) {
            onDropMeasure?.(measureId);
            return;
          }
          const f =
            e.dataTransfer.getData("application/x-bi-field") ||
            e.dataTransfer.getData("text/plain") ||
            e.dataTransfer.getData("text");
          if (f) onDropField(f);
        }}
        className={cn(
          "min-h-[30px] space-y-1 rounded border border-dashed p-1.5 transition-colors",
          over ? "border-primary bg-primary/5" : "border-border bg-muted/30",
        )}
      >
        {children}
        {field ? (
          <div className="flex items-center gap-1 rounded bg-secondary px-1.5 py-1 text-xs">
            <span className="flex-1 truncate">{field}</span>
            <button
              type="button"
              aria-label="移除字段"
              onClick={onClear}
              className="rounded p-0.5 text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        ) : null}
        {isEmpty ? (
          <p className="px-0.5 py-1 text-[11px] text-muted-foreground">
            {placeholder ?? "将字段拖到此处"}
          </p>
        ) : null}
      </div>
    </div>
  );
}
