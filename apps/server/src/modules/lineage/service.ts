import type { Database } from 'better-sqlite3';
import { workflowsRepo, type WorkflowsRepo } from '../workflows/repo.js';
import { jobsRepo, type JobsRepo } from '../jobs/repo.js';

/**
 * 数据血缘（字段级）确定性追溯服务。
 *
 * 设计原则：
 * - 单工作流内的字段血缘由代码确定性反推（节点 config + edges DAG），不依赖大模型；
 * - 跨工作流串联以 inputCsv.path === outputCsv.path 为主判据，Job 仅作顺序佐证；
 * - formula 等表达式的源列引用做"尽力而为"的标识符提取，原始表达式留给大模型解释；
 * - 无法确定来源处标记 resolved=false，由上层在汇总时明确标注断链，禁止编造。
 */

/** 工作流中一个节点（精简结构）。 */
interface WfNode {
  id: string;
  kind: string;
  name: string;
  config: Record<string, unknown>;
}

interface WfEdge {
  source: string;
  target: string;
}

interface ParsedWorkflow {
  id: string;
  name: string;
  nodes: WfNode[];
  edges: WfEdge[];
}

/** 血缘子图中的节点。 */
export interface LineageNode {
  /** 全局唯一 id：`${workflowId}:${nodeId}` */
  id: string;
  workflowId: string;
  workflowName: string;
  nodeId: string;
  kind: string;
  name: string;
  /** 该节点对目标字段的来源是否可确定。 */
  resolved: boolean;
  /** 补充说明（表达式、动态列等）。 */
  note?: string;
  /** 输入节点的数据源描述（路径 / 表名）。 */
  source?: string;
}

/** 血缘子图中的边（上游 → 下游）。 */
export interface LineageEdge {
  /** 上游 LineageNode.id */
  from: string;
  /** 下游 LineageNode.id */
  to: string;
  /** 该边上传递的字段名（下游视角的字段）。 */
  field: string;
  /** 映射依据：passthrough / formula / select / join / aggregation / crossTab / transpose / path_match / unresolved ... */
  reason: string;
}

/** 关联的 Job 编排信息（佐证）。 */
export interface LineageJob {
  jobId: string;
  jobName: string;
  steps: Array<{ seq: number; name: string; workflowId?: string }>;
}

export interface FieldLineageResult {
  modelName: string;
  fieldName: string;
  producers: Array<{ workflowId: string; workflowName: string; nodeId: string }>;
  nodes: LineageNode[];
  edges: LineageEdge[];
  jobs: LineageJob[];
}

/** 节点字段映射的结果。 */
interface FieldMapping {
  /** 目标字段依赖的上游字段名列表（可能为空，如输入节点）。 */
  sources: string[];
  resolved: boolean;
  /** 给大模型/用户看的说明。 */
  note: string;
}

const INPUT_KINDS = new Set(['inputCsv', 'inputExcel', 'inputSqlServer', 'textInput']);
const OUTPUT_KINDS = new Set(['outputCsv', 'outputExcel', 'outputSqlServer', 'dataModel']);
/** schema 透传、不改字段名的节点。 */
const PASSTHROUGH_KINDS = new Set([
  'filter',
  'sort',
  'unique',
  'sample',
  'cleansing',
  'autoInsight',
  'assert',
]);

/** 常见 SQL 关键字与函数名（用于从表达式中区分列名）。 */
const SQL_TOKENS = new Set([
  'select', 'from', 'where', 'and', 'or', 'not', 'in', 'is', 'null', 'as', 'on', 'join',
  'left', 'right', 'inner', 'outer', 'full', 'cross', 'group', 'by', 'order', 'having',
  'limit', 'offset', 'asc', 'desc', 'case', 'when', 'then', 'else', 'end', 'between',
  'like', 'ilike', 'exists', 'distinct', 'all', 'any', 'union', 'intersect', 'except',
  'true', 'false', 'cast', 'try_cast', 'coalesce', 'if', 'iff', 'nullif',
  'sum', 'count', 'avg', 'min', 'max', 'first', 'last', 'concat', 'concat_ws',
  'substring', 'substr', 'trim', 'ltrim', 'rtrim', 'upper', 'lower', 'length', 'len',
  'replace', 'regexp_replace', 'split_part', 'string_split', 'strftime', 'date_trunc',
  'round', 'floor', 'ceil', 'ceiling', 'abs', 'mod', 'power', 'sqrt', 'exp', 'ln', 'log',
  'now', 'current_date', 'current_timestamp', 'today',
  'varchar', 'bigint', 'int', 'integer', 'double', 'float', 'decimal', 'boolean', 'date', 'timestamp',
]);

/** 从公式表达式中尽力提取可能的列名标识符。 */
function extractColumnIdentifiers(expr: string): string[] {
  const tokens = expr.match(/[A-Za-z_][A-Za-z0-9_]*/g) ?? [];
  const cols = new Set<string>();
  for (const t of tokens) {
    const low = t.toLowerCase();
    if (SQL_TOKENS.has(low)) continue;
    // 纯数字开头的已被正则排除；这里排除看起来像十六进制/布尔的
    cols.add(t);
  }
  return [...cols];
}

/**
 * 给定节点与目标输出字段，返回它依赖的上游字段。
 * 这是确定性血缘的核心：每种节点的 config 对字段输入输出有显式声明。
 */
function mapField(kind: string, config: Record<string, unknown>, targetField: string): FieldMapping {
  const cfg = config;
  const pass: FieldMapping = { sources: [targetField], resolved: true, note: '字段透传（不改列名）' };

  // 输入节点：本身就是数据源，没有上游字段依赖。
  if (INPUT_KINDS.has(kind)) {
    return { sources: [], resolved: true, note: '数据源节点，字段为原始输入' };
  }

  // 输出类节点：字段直接来自上游同名字段。
  if (OUTPUT_KINDS.has(kind)) {
    return { sources: [targetField], resolved: true, note: '输出节点，字段来自上游同名列' };
  }

  if (PASSTHROUGH_KINDS.has(kind)) {
    return pass;
  }

  switch (kind) {
    case 'select': {
      const fields = (cfg.fields as Array<{ source: string; alias?: string; include?: boolean }> | undefined) ?? [];
      const hit = fields.find(
        (f) => f.include !== false && (f.alias === targetField || (!f.alias && f.source === targetField)),
      );
      if (hit) {
        return {
          sources: [hit.source],
          resolved: true,
          note: hit.alias ? `字段重命名：${hit.source} → ${hit.alias}` : `字段直选：${hit.source}`,
        };
      }
      return { sources: [], resolved: false, note: `字段 ${targetField} 不在 select 输出中` };
    }

    case 'formula': {
      const formulas = (cfg.formulas as Array<{ field: string; expression: string }> | undefined) ?? [];
      const hit = formulas.find((f) => f.field === targetField);
      if (hit) {
        const sources = extractColumnIdentifiers(hit.expression);
        return {
          sources,
          resolved: true,
          note: `公式字段：${targetField} = ${hit.expression}（引用列：${sources.join(', ') || '无'}）`,
        };
      }
      // 未被公式覆盖的字段透传。
      return pass;
    }

    case 'filter':
      return pass;

    case 'join': {
      const selectFields =
        (cfg.selectFields as Array<{ side: 'left' | 'right'; source: string; alias?: string; include?: boolean }> | undefined) ??
        [];
      if (selectFields.length > 0) {
        const hit = selectFields.find(
          (f) => f.include !== false && (f.alias === targetField || (!f.alias && f.source === targetField)),
        );
        if (hit) {
          return {
            sources: [hit.source],
            resolved: true,
            note: `join 输出字段（${hit.side} 侧）：${hit.source}${hit.alias ? ` → ${hit.alias}` : ''}`,
          };
        }
        return { sources: [], resolved: false, note: `字段 ${targetField} 不在 join 输出中` };
      }
      // 未指定 selectFields：输出两侧全部字段，重名时右侧加 right_ 前缀。无法确定来自哪一侧。
      return {
        sources: [targetField],
        resolved: false,
        note: 'join 未指定输出字段，字段可能来自左表或右表（重名时右表加 right_ 前缀），来源不确定',
      };
    }

    case 'union': {
      const selectFields =
        (cfg.selectFields as Array<{ source: string; alias?: string; include?: boolean }> | undefined) ?? [];
      if (selectFields.length > 0) {
        const hit = selectFields.find(
          (f) => f.include !== false && (f.alias === targetField || (!f.alias && f.source === targetField)),
        );
        if (hit) {
          return {
            sources: [hit.source],
            resolved: true,
            note: `union 输出字段：${hit.source}${hit.alias ? ` → ${hit.alias}` : ''}`,
          };
        }
        return { sources: [], resolved: false, note: `字段 ${targetField} 不在 union 输出中` };
      }
      // 未指定：按列名合并，字段可能来自任一输入。
      return {
        sources: [targetField],
        resolved: false,
        note: 'union 未指定输出字段，字段可能来自任一输入分支',
      };
    }

    case 'aggregation': {
      const groupBy = (cfg.groupBy as string[] | undefined) ?? [];
      const aggregations =
        (cfg.aggregations as Array<{ field: string; fn: string; alias?: string }> | undefined) ?? [];
      if (groupBy.includes(targetField)) {
        return { sources: [targetField], resolved: true, note: `分组字段：${targetField}` };
      }
      const hit = aggregations.find(
        (a) => a.alias === targetField || (!a.alias && a.field === targetField),
      );
      if (hit) {
        return {
          sources: [hit.field],
          resolved: true,
          note: `聚合字段：${targetField} = ${hit.fn}(${hit.field})`,
        };
      }
      return { sources: [], resolved: false, note: `字段 ${targetField} 不在聚合输出中` };
    }

    case 'sort':
      return pass;

    case 'unique':
      return pass;

    case 'sample':
      return pass;

    case 'cleansing':
      return { ...pass, note: '数据清洗节点，字段名不变（仅清理值）' };

    case 'runningTotal': {
      const items =
        (cfg.items as Array<{ field: string; outputName?: string; replaceExisting?: boolean }> | undefined) ?? [];
      const hit = items.find(
        (it) => (it.outputName ?? `RunningTotal_${it.field}`) === targetField || it.field === targetField,
      );
      if (hit) {
        return {
          sources: [hit.field],
          resolved: true,
          note: `累计字段：${targetField} = running_total(${hit.field})`,
        };
      }
      return pass;
    }

    case 'findReplace': {
      const field = cfg.field as string | undefined;
      const mode = cfg.mode as string | undefined;
      const newField = cfg.newField as string | undefined;
      const outName = mode === 'append' ? newField ?? `${field}_Replaced` : field;
      if (targetField === outName) {
        return {
          sources: field ? [field] : [],
          resolved: true,
          note: `查找替换：${targetField} 由字段 ${field} 经查找表替换得到`,
        };
      }
      return pass;
    }

    case 'textToColumns': {
      const field = cfg.field as string | undefined;
      const rootName = (cfg.rootName as string | undefined) ?? field;
      // 拆分为列时输出列为 <rootName>1、<rootName>2…
      if (rootName && targetField.startsWith(rootName)) {
        return {
          sources: field ? [field] : [],
          resolved: true,
          note: `文本拆分：${targetField} 由字段 ${field} 按分隔符拆分得到`,
        };
      }
      return pass;
    }

    case 'crossTab': {
      const groupBy = (cfg.groupBy as string[] | undefined) ?? [];
      const headerField = cfg.headerField as string | undefined;
      const valueField = cfg.valueField as string | undefined;
      const prefix = (cfg.prefix as string | undefined) ?? '';
      if (groupBy.includes(targetField)) {
        return { sources: [targetField], resolved: true, note: `交叉表分组字段：${targetField}` };
      }
      // 动态列：列名 = prefix + headerField 的取值，单元格值来自 valueField。
      if (prefix && targetField.startsWith(prefix)) {
        return {
          sources: valueField ? [valueField, headerField ?? ''] : [],
          resolved: true,
          note: `交叉表动态列：列名来自 ${headerField} 的取值，值来自 ${valueField}`,
        };
      }
      // 不带前缀时仍可能是动态列，但无法静态匹配；标为不确定。
      return {
        sources: valueField && headerField ? [valueField, headerField] : [],
        resolved: false,
        note: `交叉表输出列为动态生成（来自 ${headerField} 的取值），无法静态确认 ${targetField} 是否存在`,
      };
    }

    case 'transpose': {
      const keyFields = (cfg.keyFields as string[] | undefined) ?? [];
      const dataFields = (cfg.dataFields as string[] | undefined) ?? [];
      if (keyFields.includes(targetField)) {
        return { sources: [targetField], resolved: true, note: `转置键字段（保持不变）：${targetField}` };
      }
      // transpose 通常输出 Name 与 Value 两列。
      if (targetField === 'Name' || targetField === 'name') {
        return {
          sources: dataFields,
          resolved: true,
          note: `转置 Name 列：取值来自原数据字段名（${dataFields.join(', ') || '无'}）`,
        };
      }
      if (targetField === 'Value' || targetField === 'value') {
        return {
          sources: dataFields,
          resolved: true,
          note: `转置 Value 列：取值来自原数据字段值（${dataFields.join(', ') || '无'}）`,
        };
      }
      return { sources: [], resolved: false, note: `字段 ${targetField} 不在转置输出中` };
    }

    default:
      // 未知节点类型：保守透传。
      return { sources: [targetField], resolved: false, note: `未知节点类型 ${kind}，按透传处理` };
  }
}

export interface LineageService {
  traceFieldLineage(modelName: string, fieldName?: string): FieldLineageResult;
}

export function createLineageService(db: Database): LineageService {
  const workflows: WorkflowsRepo = workflowsRepo(db);
  const jobs: JobsRepo = jobsRepo(db);

  /** 解析全部工作流。 */
  function loadWorkflows(): ParsedWorkflow[] {
    return workflows.listAll().map((row) => {
      let payload: { nodes?: WfNode[]; edges?: WfEdge[] } = {};
      try {
        payload = JSON.parse(row.payload) as { nodes?: WfNode[]; edges?: WfEdge[] };
      } catch {
        payload = { nodes: [], edges: [] };
      }
      return {
        id: row.id,
        name: row.name,
        nodes: payload.nodes ?? [],
        edges: payload.edges ?? [],
      };
    });
  }

  /** 建立 outputCsv 路径 → 生产该路径的工作流+节点 的索引。 */
  function buildOutputCsvIndex(wfs: ParsedWorkflow[]): Map<string, Array<{ workflow: ParsedWorkflow; node: WfNode }>> {
    const idx = new Map<string, Array<{ workflow: ParsedWorkflow; node: WfNode }>>();
    for (const wf of wfs) {
      for (const node of wf.nodes) {
        if (node.kind === 'outputCsv') {
          const path = (node.config.path as string | undefined) ?? '';
          if (!path) continue;
          const arr = idx.get(path) ?? [];
          arr.push({ workflow: wf, node });
          idx.set(path, arr);
        }
      }
    }
    return idx;
  }

  /** 查找产出指定模型的全部 dataModel 节点。 */
  function findProducers(wfs: ParsedWorkflow[], modelName: string): Array<{ workflow: ParsedWorkflow; node: WfNode }> {
    const out: Array<{ workflow: ParsedWorkflow; node: WfNode }> = [];
    for (const wf of wfs) {
      for (const node of wf.nodes) {
        if (node.kind === 'dataModel' && (node.config.modelName as string | undefined) === modelName) {
          out.push({ workflow: wf, node });
        }
      }
    }
    return out;
  }

  /** 取节点的直接上游节点（按 edges）。 */
  function upstreamNodes(wf: ParsedWorkflow, nodeId: string): WfNode[] {
    const ids = new Set(wf.edges.filter((e) => e.target === nodeId).map((e) => e.source));
    return wf.nodes.filter((n) => ids.has(n.id));
  }

  // 追溯过程中的累积状态
  interface TraceCtx {
    nodes: Map<string, LineageNode>;
    edges: LineageEdge[];
    visited: Set<string>; // `${workflowId}:${nodeId}:${field}` 防环
    outputCsvIndex: Map<string, Array<{ workflow: ParsedWorkflow; node: WfNode }>>;
  }

  function nodeUid(wf: ParsedWorkflow, nodeId: string): string {
    return `${wf.id}:${nodeId}`;
  }

  function addNode(ctx: TraceCtx, wf: ParsedWorkflow, node: WfNode, resolved: boolean, note?: string, source?: string): void {
    const uid = nodeUid(wf, node.id);
    if (!ctx.nodes.has(uid)) {
      ctx.nodes.set(uid, {
        id: uid,
        workflowId: wf.id,
        workflowName: wf.name,
        nodeId: node.id,
        kind: node.kind,
        name: node.name,
        resolved,
        note,
        source,
      });
    }
  }

  function addEdge(ctx: TraceCtx, fromUid: string, toUid: string, field: string, reason: string): void {
    ctx.edges.push({ from: fromUid, to: toUid, field, reason });
  }

  /** 输入节点的数据源描述。 */
  function describeInputSource(node: WfNode): string | undefined {
    const cfg = node.config;
    switch (node.kind) {
      case 'inputCsv':
      case 'inputExcel':
        return cfg.path ? `文件：${cfg.path}` : undefined;
      case 'inputSqlServer': {
        const obj = cfg.object as { schema?: string; name?: string } | undefined;
        return obj ? `SQL Server：${obj.schema ?? ''}.${obj.name ?? ''}` : 'SQL Server 查询';
      }
      case 'textInput':
        return '手工输入数据';
      default:
        return undefined;
    }
  }

  /**
   * 从某工作流的某节点出发，逆序追溯目标字段。
   * 递归处理上游节点；遇到 inputCsv 时尝试跨工作流串联。
   */
  function traceFromNode(
    ctx: TraceCtx,
    wf: ParsedWorkflow,
    node: WfNode,
    targetField: string,
  ): void {
    const visitKey = `${wf.id}:${node.id}:${targetField}`;
    if (ctx.visited.has(visitKey)) return;
    ctx.visited.add(visitKey);

    const mapping = mapField(node.kind, node.config, targetField);
    const source = describeInputSource(node);
    addNode(ctx, wf, node, mapping.resolved, mapping.note, source);

    // 输入节点：本工作流内到头；若是 inputCsv，尝试跨工作流。
    if (INPUT_KINDS.has(node.kind)) {
      if (node.kind === 'inputCsv') {
        const path = (node.config.path as string | undefined) ?? '';
        const producers = path ? ctx.outputCsvIndex.get(path) ?? [] : [];
        for (const { workflow: upWf, node: outNode } of producers) {
          // 跳过自身
          if (upWf.id === wf.id && outNode.id === node.id) continue;
          // outputCsv 透传上游字段，故目标字段同名继续追溯
          const outUid = nodeUid(upWf, outNode.id);
          const curUid = nodeUid(wf, node.id);
          addNode(ctx, upWf, outNode, true, `输出 CSV：${path}`);
          addEdge(ctx, outUid, curUid, targetField, `path_match（同一路径 ${path}）`);
          // 从 outputCsv 的上游继续追溯
          const upstreams = upstreamNodes(upWf, outNode.id);
          for (const up of upstreams) {
            const upUid = nodeUid(upWf, up.id);
            addEdge(ctx, upUid, outUid, targetField, 'passthrough');
            traceFromNode(ctx, upWf, up, targetField);
          }
        }
      }
      return;
    }

    // 非输入节点：对每个依赖的源字段，向上游节点追溯。
    const upstreams = upstreamNodes(wf, node.id);
    const curUid = nodeUid(wf, node.id);

    if (upstreams.length === 0) {
      // 无上游但非输入节点（孤立），标断链。
      const existing = ctx.nodes.get(curUid);
      if (existing) existing.resolved = false;
      return;
    }

    for (const srcField of mapping.sources) {
      for (const up of upstreams) {
        const upUid = nodeUid(wf, up.id);
        addEdge(ctx, upUid, curUid, srcField, mapping.note || 'passthrough');
        traceFromNode(ctx, wf, up, srcField);
      }
    }

    // 若 mapping.sources 为空但节点非输入（如 select 中该字段被丢弃），不再向上追溯。
  }

  /** 收集与链中工作流相关的 Job。 */
  function collectJobs(workflowIds: Set<string>): LineageJob[] {
    const result: LineageJob[] = [];
    for (const job of jobs.listAll()) {
      const steps = jobs.listNodes(job.id);
      const wfSteps = steps
        .map((s) => {
          let workflowId: string | undefined;
          try {
            const cfg = JSON.parse(s.config) as { workflowId?: string };
            workflowId = cfg.workflowId;
          } catch {
            workflowId = undefined;
          }
          return { seq: s.seq, name: s.name, workflowId, type: s.type };
        })
        .filter((s) => s.type === 'workflow');
      const hasRelevant = wfSteps.some((s) => s.workflowId && workflowIds.has(s.workflowId));
      if (hasRelevant) {
        result.push({
          jobId: job.id,
          jobName: job.name,
          steps: wfSteps.map((s) => ({ seq: s.seq, name: s.name, workflowId: s.workflowId })),
        });
      }
    }
    return result;
  }

  return {
    traceFieldLineage(modelName, fieldName) {
      const wfs = loadWorkflows();
      const producers = findProducers(wfs, modelName);
      const outputCsvIndex = buildOutputCsvIndex(wfs);

      const ctx: TraceCtx = {
        nodes: new Map(),
        edges: [],
        visited: new Set(),
        outputCsvIndex,
      };

      const involvedWorkflows = new Set<string>();

      for (const { workflow: wf, node: dmNode } of producers) {
        involvedWorkflows.add(wf.id);
        // dataModel 节点：字段透传自上游。
        const dmUid = nodeUid(wf, dmNode.id);
        addNode(ctx, wf, dmNode, true, `数据模型输出：${modelName}`);

        const upstreams = upstreamNodes(wf, dmNode.id);
        if (fieldName) {
          for (const up of upstreams) {
            addEdge(ctx, nodeUid(wf, up.id), dmUid, fieldName, '数据模型字段透传');
            traceFromNode(ctx, wf, up, fieldName);
            involvedWorkflows.add(wf.id);
          }
        } else {
          // 未指定字段：追溯 dataModel 上游所有字段（此处仅做结构追溯，字段名未知时按节点级连线）。
          for (const up of upstreams) {
            addEdge(ctx, nodeUid(wf, up.id), dmUid, '*', '数据模型全部字段透传');
            traceFromNode(ctx, wf, up, '*');
            involvedWorkflows.add(wf.id);
          }
        }
      }

      // 收集链中涉及的所有工作流 id
      for (const n of ctx.nodes.values()) involvedWorkflows.add(n.workflowId);

      const jobs = collectJobs(involvedWorkflows);

      return {
        modelName,
        fieldName: fieldName ?? '*',
        producers: producers.map((p) => ({
          workflowId: p.workflow.id,
          workflowName: p.workflow.name,
          nodeId: p.node.id,
        })),
        nodes: [...ctx.nodes.values()],
        edges: dedupeEdges(ctx.edges),
        jobs,
      };
    },
  };
}

/** 去除完全重复的边。 */
function dedupeEdges(edges: LineageEdge[]): LineageEdge[] {
  const seen = new Set<string>();
  const out: LineageEdge[] = [];
  for (const e of edges) {
    const key = `${e.from}->${e.to}:${e.field}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(e);
  }
  return out;
}
