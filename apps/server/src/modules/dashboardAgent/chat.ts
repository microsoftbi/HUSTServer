import type { AssistantConfig } from '../assistant/config.js';
import { callLlm, type ChatCompletionMessage } from '../assistant/service.js';
import {
  AGGS,
  CHART_WHITELIST,
  MAX_CHARTS,
  MAX_KPIS,
  MAX_SLICERS,
  logicalTypeOf,
  resolveField,
  sanitizeSpec,
  type AgentColumn,
  type AgentModel,
  type SpecAgg,
  type SpecChart,
  type SpecKpi,
  type SpecMeasure,
  type SpecSlicer,
} from './schema.js';

/** 注入提示词的仪表板定义最大字符数，超出截断避免提示词过长。 */
const MAX_SCRIPT_CHARS = 12_000;
/** 携带的历史对话条数上限 */
const MAX_HISTORY = 8;
/** 单次最多执行的操作数 */
const MAX_OPERATIONS = 12;
/** 生成失败后带错误信息回灌重试的次数上限（含首次） */
const MAX_ATTEMPTS = 2;
/** 允许修改 type 的图表类型（与前端画布一致） */
const CHART_TYPE_LOCKED = ['filter', 'text', 'image', 'shape', 'button'];
/** 维度允许数值字段的图表类型 */
const NUMERIC_DIMENSION_TYPES = ['table', 'matrix', 'scatter'];

interface WidgetLike {
  id?: string;
  type?: string;
  title?: string;
  datasetId?: string;
  layout?: { x?: number; y?: number; w?: number; h?: number };
  filterFields?: string[];
  [key: string]: unknown;
}

interface PageLike {
  id?: string;
  name?: string;
  widgets?: WidgetLike[];
  [key: string]: unknown;
}

interface DatasetLike {
  id?: string;
  name?: string;
  def?: { kind?: string; modelName?: string };
  [key: string]: unknown;
}

interface PayloadLike {
  dashboards?: PageLike[];
  activeId?: string;
  datasets?: DatasetLike[];
  [key: string]: unknown;
}

/** 仪表板智能体可执行的画布操作（服务端校验后下发，前端直接应用）。 */
export type DashboardChatOperation =
  | { action: 'renameDashboard'; name: string }
  | { action: 'removeWidget'; widgetId: string }
  | {
      action: 'updateWidget';
      widgetId: string;
      patch: {
        title?: string;
        type?: string;
        layout?: { x: number; y: number; w: number; h: number };
        dimension?: string;
        measures?: SpecMeasure[];
        filterFields?: string[];
      };
    }
  | {
      action: 'addWidgets';
      model: string;
      slicers: SpecSlicer[];
      kpis: SpecKpi[];
      charts: SpecChart[];
    };

export interface DashboardChatRound {
  attempt: number;
  messages: ChatCompletionMessage[];
  response?: string;
  error?: string;
}

export interface DashboardChatResult {
  answer: string;
  operations: DashboardChatOperation[];
  warnings: string[];
  needsClarification: string;
  debug: {
    model: string;
    apiBase: string;
    rounds: DashboardChatRound[];
  };
}

export interface DashboardChatInput {
  dashboardId: string;
  dashboardName: string;
  /** 当前画布定义（前端传入，含未保存改动）；非法时退化为空定义 */
  payload: unknown;
  question: string;
  history?: Array<{ role: 'user' | 'assistant'; content: string }>;
  models: AgentModel[];
  cfg: AssistantConfig;
}

function textOf(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function recordOf(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/** 规整前端传入的画布定义（防御式解析，保留原始字段用于提示词）。 */
function normalizePayload(raw: unknown): PayloadLike {
  let value: unknown = raw;
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value);
    } catch {
      value = null;
    }
  }
  const rec = recordOf(value) ?? {};
  return {
    ...rec,
    dashboards: Array.isArray(rec.dashboards) ? (rec.dashboards as PageLike[]) : [],
    activeId: typeof rec.activeId === 'string' ? rec.activeId : '',
    datasets: Array.isArray(rec.datasets) ? (rec.datasets as DatasetLike[]) : [],
  };
}

/** 当前页：优先 activeId 对应页面，找不到时取第一页。 */
function activePageOf(payload: PayloadLike): PageLike | null {
  const pages = payload.dashboards ?? [];
  return pages.find((p) => p.id === payload.activeId) ?? pages[0] ?? null;
}

/** 视觉对象所属数据集的字段清单；非模型数据集（SQL / 文件）列未知时返回 null 跳过字段校验。 */
function columnsOfWidget(
  widget: WidgetLike,
  payload: PayloadLike,
  models: AgentModel[],
): AgentColumn[] | null {
  const dataset = (payload.datasets ?? []).find((d) => d.id === widget.datasetId);
  if (!dataset || dataset.def?.kind !== 'model' || !dataset.def.modelName) return null;
  return models.find((m) => m.name === dataset.def!.modelName)?.columns ?? null;
}

/** 仪表板定义（脚本）→ 提示词文本：紧凑 JSON，超长时截断并给出提示。 */
function dashboardScriptText(payload: PayloadLike): string {
  const compact = JSON.stringify(payload);
  return compact.length > MAX_SCRIPT_CHARS
    ? `${compact.slice(0, MAX_SCRIPT_CHARS)}…（仪表板定义过长，后续内容已截断）`
    : compact;
}

/** 仪表板智能体的系统提示词：角色 + 当前仪表板脚本 + 可用模型字段 + 操作协议。 */
export function buildDashboardChatPrompt(input: {
  dashboardId: string;
  dashboardName: string;
  payload: PayloadLike;
  models: AgentModel[];
}): string {
  const modelLines = input.models.map((model) => {
    const fields = model.columns.map((c) => c.name).join('、') || '（无）';
    return `- ${model.name}（约 ${model.rowCount} 行）字段：${fields}`;
  });

  return [
    '你是本系统的「仪表板智能体」，负责根据用户的问题创建和修改当前仪表板。',
    `当前仪表板：「${input.dashboardName}」（ID：${input.dashboardId}）。`,
    '',
    '当前仪表板定义（自动加载的 dashboard 脚本 JSON，含页面、视觉对象、数据集、度量、筛选器与布局）：',
    dashboardScriptText(input.payload),
    '',
    '可用的数据模型与字段（只能使用以下字段名，原样照抄，不得臆造）：',
    ...(modelLines.length > 0 ? modelLines : ['（当前没有可用的数据模型）']),
    '',
    '请根据用户的问题输出要执行的操作，operations 按顺序执行，可用操作：',
    '- {"action":"updateWidget","widgetId":"w_xxx","patch":{"title":"标题","type":"图表类型","layout":{"x":0,"y":0,"w":300,"h":200},"dimension":"维度字段","measures":[{"field":"度量字段","agg":"sum"}],"filterFields":["筛选字段"]}}：修改当前页某个视觉对象，只写需要改的字段。type 仅支持 bar/stackedBar/horizontalBar/line/area/pie/donut/scatter/treemap/funnel/gauge/table/kpi/matrix。',
    '- {"action":"removeWidget","widgetId":"w_xxx"}：删除当前页的一个视觉对象。',
    '- {"action":"addWidgets","model":"数据模型名","slicers":[{"field":"字段","type":"dropdown"}],"kpis":[{"title":"标题","field":"字段","agg":"sum"}],"charts":[{"type":"bar","title":"标题","dimension":"维度字段","measures":[{"field":"度量字段","agg":"sum"}]}]}：在当前页追加切片器、数据卡片与图表（没有的项可省略），新增对象的坐标与尺寸由系统自动排布。',
    '- {"action":"renameDashboard","name":"新名称"}：重命名当前仪表板。',
    '',
    '规则：',
    '1. 只能操作当前页（定义中 activeId 对应的页面）上的视觉对象，widgetId 必须原样来自上面的定义，不得臆造。',
    '2. 只能使用上面列出的模型与字段；维度不能是数值字段（table/matrix/scatter 例外）；sum/avg/min/max 只能用于数值字段，count 不限。',
    `3. 单次最多 ${MAX_OPERATIONS} 个操作；切片器最多 ${MAX_SLICERS} 个、数据卡片最多 ${MAX_KPIS} 个、图表最多 ${MAX_CHARTS} 个。`,
    '4. 用户只是提问、不需要改动仪表板时：operations 留空数组，在 answer 中直接回答。',
    '5. 信息不足或无法确定要改哪个视觉对象时：在 needsClarification 中用一句话追问，并把 operations 留空。',
    '6. 除 JSON 外不要输出任何解释文字或代码块标记。',
    '',
    '输出 JSON 结构：',
    '{"answer": "对本次操作或问题的中文说明", "operations": [], "needsClarification": ""}',
  ].join('\n');
}

/** 解析模型输出：提取 answer / needsClarification / operations 原始数组。 */
function parseChatOutput(raw: string): {
  answer: string;
  needsClarification: string;
  operations: unknown[];
} {
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const body = (fenced ? fenced[1] : raw).trim();
  const start = body.indexOf('{');
  const end = body.lastIndexOf('}');
  if (start < 0 || end <= start) throw new Error('模型返回内容不是合法的 JSON');
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(body.slice(start, end + 1)) as Record<string, unknown>;
  } catch {
    throw new Error('模型返回内容不是合法的 JSON');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('模型返回的 JSON 不是对象');
  }
  return {
    answer: textOf(parsed.answer),
    needsClarification: textOf(parsed.needsClarification),
    operations: Array.isArray(parsed.operations) ? parsed.operations : [],
  };
}

/** 数值型聚合只能用于数值列；count 不受限制 */
function aggAllowed(agg: SpecAgg, column: AgentColumn | null): boolean {
  if (agg === 'count' || agg === 'none') return true;
  if (!column) return true;
  return logicalTypeOf(column) === 'number';
}

/**
 * 校验并纠偏模型给出的操作：
 * widgetId 必须存在于当前页、字段必须来自对应数据模型的列、图表类型白名单、数量上限。
 * 非法操作直接剔除，并在 warnings 中说明原因。
 */
export function sanitizeOperations(
  rawOperations: unknown,
  payload: PayloadLike,
  models: AgentModel[],
): { operations: DashboardChatOperation[]; warnings: string[] } {
  const warnings: string[] = [];
  const operations: DashboardChatOperation[] = [];
  const page = activePageOf(payload);
  const widgets = page?.widgets ?? [];

  for (const raw of Array.isArray(rawOperations) ? rawOperations : []) {
    if (operations.length >= MAX_OPERATIONS) {
      warnings.push(`单次最多执行 ${MAX_OPERATIONS} 个操作，多余的已忽略`);
      break;
    }
    const item = recordOf(raw);
    if (!item) continue;
    const action = textOf(item.action);

    if (action === 'renameDashboard') {
      const name = textOf(item.name);
      if (!name) {
        warnings.push('重命名操作缺少名称，已忽略');
        continue;
      }
      operations.push({ action: 'renameDashboard', name: name.slice(0, 60) });
      continue;
    }

    if (action === 'removeWidget') {
      const widgetId = textOf(item.widgetId);
      const widget = widgets.find((w) => w.id === widgetId);
      if (!widget) {
        warnings.push(`视觉对象「${widgetId || '（空）'}」不在当前页，已忽略删除`);
        continue;
      }
      operations.push({ action: 'removeWidget', widgetId });
      continue;
    }

    if (action === 'updateWidget') {
      const widgetId = textOf(item.widgetId);
      const widget = widgets.find((w) => w.id === widgetId);
      if (!widget) {
        warnings.push(`视觉对象「${widgetId || '（空）'}」不在当前页，已忽略修改`);
        continue;
      }
      const rawPatch = recordOf(item.patch) ?? {};
      const patch: Extract<DashboardChatOperation, { action: 'updateWidget' }>['patch'] = {};
      const columns = columnsOfWidget(widget, payload, models);

      const title = textOf(rawPatch.title);
      if (title) patch.title = title.slice(0, 80);

      const type = textOf(rawPatch.type);
      if (type) {
        if (!(CHART_WHITELIST as readonly string[]).includes(type)) {
          warnings.push(`不支持的图表类型「${type}」，已忽略类型修改`);
        } else if (CHART_TYPE_LOCKED.includes(widget.type ?? '')) {
          warnings.push(`视觉对象「${widget.title ?? widget.id}」不是图表，无法修改类型`);
        } else {
          patch.type = type;
        }
      }

      const rawLayout = recordOf(rawPatch.layout);
      if (rawLayout) {
        const nums = ['x', 'y', 'w', 'h'].map((k) => Number(rawLayout[k]));
        if (nums.every((n) => Number.isFinite(n))) {
          patch.layout = {
            x: Math.max(0, Math.round(nums[0]!)),
            y: Math.max(0, Math.round(nums[1]!)),
            w: Math.max(40, Math.round(Math.abs(nums[2]!))),
            h: Math.max(30, Math.round(Math.abs(nums[3]!))),
          };
        }
      }

      const rawDimension = textOf(rawPatch.dimension);
      if (rawDimension) {
        const column = columns ? resolveField(rawDimension, columns) : null;
        if (columns && !column) {
          warnings.push(`维度字段「${rawDimension}」不存在，已忽略维度修改`);
        } else if (
          column &&
          logicalTypeOf(column) === 'number' &&
          !NUMERIC_DIMENSION_TYPES.includes(widget.type ?? '')
        ) {
          warnings.push(`维度「${column.name}」是数值列，已忽略维度修改`);
        } else {
          patch.dimension = column ? column.name : rawDimension;
        }
      }

      if (Array.isArray(rawPatch.measures)) {
        const measures: SpecMeasure[] = [];
        for (const rawMeasure of rawPatch.measures) {
          const m = recordOf(rawMeasure);
          if (!m) continue;
          const fieldName = textOf(m.field);
          const column = columns ? resolveField(fieldName, columns) : null;
          if (columns && !column) {
            if (fieldName) warnings.push(`度量字段「${fieldName}」不存在，已忽略该度量`);
            continue;
          }
          const agg = AGGS.includes(m.agg as SpecAgg) ? (m.agg as SpecAgg) : 'sum';
          if (!aggAllowed(agg, column)) {
            warnings.push(`字段「${column?.name ?? fieldName}」不是数值列，无法按 ${agg} 汇总，已忽略该度量`);
            continue;
          }
          measures.push({ field: column ? column.name : fieldName, agg });
        }
        if (measures.length === 0) {
          warnings.push(`视觉对象「${widget.title ?? widget.id}」没有可用的度量，已忽略度量修改`);
        } else {
          patch.measures = measures;
        }
      }

      if (Array.isArray(rawPatch.filterFields)) {
        if (widget.type !== 'filter') {
          warnings.push(`视觉对象「${widget.title ?? widget.id}」不是切片器，已忽略筛选字段修改`);
        } else {
          const fields: string[] = [];
          for (const rawField of rawPatch.filterFields) {
            const fieldName = textOf(rawField);
            if (!fieldName) continue;
            const column = columns ? resolveField(fieldName, columns) : null;
            if (columns && !column) {
              warnings.push(`筛选字段「${fieldName}」不存在，已忽略`);
              continue;
            }
            fields.push(column ? column.name : fieldName);
          }
          if (fields.length > 0) patch.filterFields = fields.slice(0, 4);
        }
      }

      if (Object.keys(patch).length === 0) {
        warnings.push(`视觉对象「${widget.title ?? widget.id}」没有可应用的修改，已忽略`);
        continue;
      }
      operations.push({ action: 'updateWidget', widgetId, patch });
      continue;
    }

    if (action === 'addWidgets') {
      const modelName = textOf(item.model) || textOf(item.dataset);
      const model =
        models.find((m) => m.name === modelName) ??
        models.find((m) => m.name.toLowerCase() === modelName.toLowerCase());
      if (!model) {
        warnings.push(`数据模型「${modelName || '（空）'}」不存在，无法新增视觉对象`);
        continue;
      }
      const { spec, warnings: specWarnings } = sanitizeSpec(
        { slicers: item.slicers, kpis: item.kpis, charts: item.charts },
        model.columns,
      );
      warnings.push(...specWarnings);
      if (spec.slicers.length + spec.kpis.length + spec.charts.length === 0) {
        warnings.push('没有可新增的视觉对象（字段不合法或为空），已忽略');
        continue;
      }
      operations.push({
        action: 'addWidgets',
        model: model.name,
        slicers: spec.slicers,
        kpis: spec.kpis,
        charts: spec.charts,
      });
      continue;
    }

    if (action) warnings.push(`不支持的操作「${action}」，已忽略`);
  }

  return { operations, warnings };
}

export interface DashboardChatService {
  chat(input: DashboardChatInput): Promise<DashboardChatResult>;
}

/** 仪表板智能体对话：一次问答 → 校验后的画布操作，由前端直接应用并支持撤销。 */
export function createDashboardChatService(): DashboardChatService {
  return {
    async chat(input) {
      const payload = normalizePayload(input.payload);
      const messages: ChatCompletionMessage[] = [
        {
          role: 'system',
          content: buildDashboardChatPrompt({
            dashboardId: input.dashboardId,
            dashboardName: input.dashboardName,
            payload,
            models: input.models,
          }),
        },
        ...(input.history ?? [])
          .filter((m) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string')
          .slice(-MAX_HISTORY)
          .map((m) => ({ role: m.role, content: m.content })),
        { role: 'user', content: input.question },
      ];

      const rounds: DashboardChatRound[] = [];
      let answer = '';
      let needsClarification = '';
      let operations: DashboardChatOperation[] = [];
      let warnings: string[] = [];
      let lastError: string | null = null;

      for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
        const round: DashboardChatRound = {
          attempt,
          messages: messages.map((m) => ({ ...m })),
        };
        rounds.push(round);
        const raw = await callLlm(input.cfg, messages);
        round.response = raw;
        try {
          const parsed = parseChatOutput(raw);
          needsClarification = parsed.needsClarification;
          answer = parsed.answer;
          if (needsClarification) {
            operations = [];
            warnings = [];
          } else {
            const checked = sanitizeOperations(parsed.operations, payload, input.models);
            operations = checked.operations;
            warnings = checked.warnings;
          }
          lastError = null;
          break;
        } catch (err) {
          lastError = err instanceof Error ? err.message : String(err);
          round.error = lastError;
          if (attempt === MAX_ATTEMPTS) break;
          messages.push({ role: 'assistant', content: raw });
          messages.push({
            role: 'user',
            content: `${lastError}。请只输出符合要求的 JSON，不要包含任何多余文字。`,
          });
        }
      }

      const content = lastError
        ? `未能完成操作：${lastError}`
        : needsClarification || answer || '已处理完成。';
      return {
        answer: content,
        operations: lastError ? [] : operations,
        warnings,
        needsClarification: lastError ? '' : needsClarification,
        debug: { model: input.cfg.model, apiBase: input.cfg.apiBase, rounds },
      };
    },
  };
}
