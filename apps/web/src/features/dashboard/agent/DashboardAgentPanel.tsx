// 仪表板智能体：右侧对话面板，根据用户问题直接创建 / 修改当前仪表板画布，支持撤销。

import { useCallback, useEffect, useRef, useState } from 'react';
import { Bug, Loader2, RotateCcw, Send, Sparkles, X } from 'lucide-react';
import { api, ApiClientError } from '../../../api.js';
import { Button } from '../../../components/ui/button.js';
import { ErrorNote } from '../../../components/ui/error-note.js';
import { Modal } from '../../../components/ui/modal.js';
import { cn } from '../../../components/ui/utils.js';
import { buildWidgets } from './apply.js';
import { loadModelDataset } from '../services/dataSource.js';
import { useDashboardStore } from '../stores/dashboardStore.js';
import { useDatasetStore } from '../stores/datasetStore.js';
import type {
  AggregateFn,
  ChartType,
  ChartWidget,
  DashboardPayload,
} from '../types.js';
import type { DashboardSpec, SpecChart, SpecKpi, SpecSlicer } from './types.js';

interface WidgetPatch {
  title?: string;
  type?: string;
  layout?: { x: number; y: number; w: number; h: number };
  dimension?: string;
  measures?: Array<{ field: string; agg: string }>;
  filterFields?: string[];
}

type Operation =
  | { action: 'renameDashboard'; name: string }
  | { action: 'removeWidget'; widgetId: string }
  | { action: 'updateWidget'; widgetId: string; patch: WidgetPatch }
  | {
      action: 'addWidgets';
      model: string;
      slicers: SpecSlicer[];
      kpis: SpecKpi[];
      charts: SpecChart[];
    };

interface ChatRound {
  attempt: number;
  messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>;
  response?: string;
  error?: string;
}

interface ChatDebug {
  model: string;
  apiBase: string;
  rounds: ChatRound[];
}

interface ChatResponse {
  answer: string;
  operations: Operation[];
  warnings: string[];
  needsClarification: string;
  debug: ChatDebug;
}

/** 一次应用操作产生的撤销记录 */
interface UndoRecord {
  added: string[];
  removed: ChartWidget[];
  updated: Array<{ id: string; prev: Partial<ChartWidget> }>;
  renamedFrom: string | null;
}

interface PanelMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  warnings?: string[];
  appliedNotes?: string[];
  undo?: UndoRecord | null;
  undone?: boolean;
}

function errText(err: unknown): string {
  if (err instanceof ApiClientError) return err.detail ?? err.message;
  return err instanceof Error ? err.message : String(err);
}

function localId(): string {
  return `local-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
}

export function DashboardAgentPanel({
  dashboardId,
  dashboardName,
  ready = true,
  initialPrompt,
  collectPayload,
  onRename,
  onClose,
}: {
  dashboardId: string;
  dashboardName: string;
  /** 仪表板数据是否已加载完成：未完成时不发送请求，避免与加载流程竞争 */
  ready?: boolean;
  /** 从列表页「AI 创建仪表板」带入的初始需求，加载完成后自动发送一次 */
  initialPrompt?: string;
  /** 取当前画布定义（含未保存改动）作为智能体上下文 */
  collectPayload: () => DashboardPayload;
  /** 重命名当前仪表板（服务端落库 + 更新页头名称） */
  onRename: (name: string) => Promise<void>;
  onClose?: () => void;
}) {
  const [messages, setMessages] = useState<PanelMessage[]>([]);
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [debug, setDebug] = useState<ChatDebug | null>(null);
  const [debugOpen, setDebugOpen] = useState(false);
  const bottomRef = useRef<HTMLDivElement>(null);
  const initialSentRef = useRef(false);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, sending]);

  /** 把服务端校验后的操作应用到画布，同时记录撤销所需信息 */
  const applyOperations = useCallback(
    async (ops: Operation[]): Promise<{ notes: string[]; undo: UndoRecord }> => {
      const undo: UndoRecord = { added: [], removed: [], updated: [], renamedFrom: null };
      const notes: string[] = [];

      for (const op of ops) {
        if (op.action === 'renameDashboard') {
          undo.renamedFrom = dashboardName;
          await onRename(op.name);
          notes.push(`仪表板已重命名为「${op.name}」`);
          continue;
        }

        if (op.action === 'updateWidget') {
          const store = useDashboardStore.getState();
          const page = store.dashboards.find((d) => d.id === store.activeId);
          const widget = page?.widgets.find((w) => w.id === op.widgetId);
          if (!widget) continue;
          const patch: Partial<ChartWidget> = {};
          const prev: Partial<ChartWidget> = {};
          if (op.patch.title !== undefined) {
            patch.title = op.patch.title;
            prev.title = widget.title;
          }
          if (op.patch.type !== undefined) {
            patch.type = op.patch.type as ChartType;
            prev.type = widget.type;
          }
          if (op.patch.layout !== undefined) {
            patch.layout = op.patch.layout;
            prev.layout = widget.layout;
          }
          if (op.patch.filterFields !== undefined) {
            patch.filterFields = op.patch.filterFields;
            prev.filterFields = widget.filterFields;
          }
          if (op.patch.dimension !== undefined || op.patch.measures !== undefined) {
            const encoding = { ...widget.encoding };
            if (op.patch.dimension !== undefined) encoding.dimension = op.patch.dimension;
            if (op.patch.measures !== undefined) {
              encoding.measures = op.patch.measures.map((m) => ({
                field: m.field,
                agg: m.agg as AggregateFn,
              }));
            }
            patch.encoding = encoding;
            prev.encoding = widget.encoding;
          }
          store.updateWidget(op.widgetId, patch);
          undo.updated.push({ id: op.widgetId, prev });
          notes.push(`已修改视觉对象「${op.patch.title ?? widget.title}」`);
          continue;
        }

        if (op.action === 'removeWidget') {
          const store = useDashboardStore.getState();
          const page = store.dashboards.find((d) => d.id === store.activeId);
          const widget = page?.widgets.find((w) => w.id === op.widgetId);
          if (!widget) continue;
          store.removeWidget(op.widgetId);
          undo.removed.push(widget);
          notes.push(`已删除视觉对象「${widget.title}」`);
          continue;
        }

        if (op.action === 'addWidgets') {
          const data = useDatasetStore.getState();
          let dataset = data.datasets.find(
            (d) => d.def.kind === 'model' && d.def.modelName === op.model,
          );
          if (!dataset) {
            dataset = await loadModelDataset(op.model, op.model);
            data.addDataset(dataset);
          }
          const spec: DashboardSpec = {
            name: op.model,
            slicers: op.slicers,
            kpis: op.kpis,
            charts: op.charts,
          };
          const store = useDashboardStore.getState();
          const page = store.dashboards.find((d) => d.id === store.activeId);
          const widgets = buildWidgets(spec, dataset.id, dataset.columns, page?.widgets ?? []);
          for (const widget of widgets) store.addWidget(widget);
          undo.added.push(...widgets.map((w) => w.id));
          notes.push(
            `已新增 ${widgets.length} 个视觉对象（切片器 ${op.slicers.length}、数据卡片 ${op.kpis.length}、图表 ${op.charts.length}）`,
          );
          continue;
        }
      }

      return { notes, undo };
    },
    [dashboardName, onRename],
  );

  const send = useCallback(
    async (raw: string): Promise<void> => {
      const question = raw.trim();
      if (!question || sending || !ready) return;
      setInput('');
      setError(null);
      setSending(true);
      const history = messages.slice(-8).map((m) => ({ role: m.role, content: m.content }));
      setMessages((prev) => [...prev, { id: localId(), role: 'user', content: question }]);

      try {
        const res = await api.post<ChatResponse>('/api/dashboard-agent/chat', {
          body: {
            dashboardId,
            question,
            payload: collectPayload(),
            history,
          },
        });
        setDebug(res.debug);
        const { notes, undo } = await applyOperations(res.operations);
        setMessages((prev) => [
          ...prev,
          {
            id: localId(),
            role: 'assistant',
            content: res.answer,
            warnings: res.warnings,
            appliedNotes: notes,
            undo: notes.length > 0 ? undo : null,
          },
        ]);
      } catch (err) {
        setError(errText(err));
      } finally {
        setSending(false);
      }
    },
    [sending, ready, messages, dashboardId, collectPayload, applyOperations],
  );

  // 从列表页创建仪表板时自动发送初始需求（只发一次）
  useEffect(() => {
    if (!ready || initialSentRef.current) return;
    const prompt = initialPrompt?.trim();
    if (!prompt) return;
    initialSentRef.current = true;
    void send(prompt);
  }, [ready, initialPrompt, send]);

  async function undoMessage(message: PanelMessage): Promise<void> {
    const record = message.undo;
    if (!record || message.undone) return;
    try {
      const store = useDashboardStore.getState();
      for (const item of record.updated) store.updateWidget(item.id, item.prev);
      for (const widget of record.removed) store.addWidget(widget);
      for (const id of record.added) store.removeWidget(id);
      if (record.renamedFrom) await onRename(record.renamedFrom);
      setMessages((prev) => prev.map((m) => (m.id === message.id ? { ...m, undone: true } : m)));
    } catch (err) {
      setError(errText(err));
    }
  }

  return (
    <aside className="sticky top-0 flex h-screen w-[400px] shrink-0 flex-col border-l border-border bg-background">
      <header className="flex h-12 shrink-0 items-center gap-2 border-b border-border px-3">
        <Sparkles className="h-4 w-4 shrink-0 text-primary" />
        <span className="truncate text-sm font-medium">仪表板智能体</span>
        <div className="ml-auto flex items-center gap-1">
          <Button
            variant="ghost"
            size="sm"
            title="查看发送给大模型的完整内容"
            onClick={() => setDebugOpen(true)}
          >
            <Bug /> 调试
          </Button>
          {onClose && (
            <Button
              variant="ghost"
              size="icon"
              title="收起面板"
              aria-label="收起面板"
              onClick={onClose}
            >
              <X />
            </Button>
          )}
        </div>
      </header>

      <div className="flex-1 space-y-3 overflow-y-auto p-3">
        <div className="flex justify-start">
          <div className="whitespace-pre-wrap rounded-lg bg-muted px-3 py-2 text-sm">
            当前打开的 dashboard 名称是「{dashboardName}」，有什么可以帮到你？
          </div>
        </div>

        {messages.map((m) =>
          m.role === 'user' ? (
            <div key={m.id} className="flex justify-end">
              <div className="max-w-[85%] whitespace-pre-wrap rounded-lg bg-primary px-3 py-2 text-sm text-primary-foreground">
                {m.content}
              </div>
            </div>
          ) : (
            <div key={m.id} className="flex justify-start">
              <div className="min-w-0 max-w-[95%] space-y-1.5">
                <div className="whitespace-pre-wrap rounded-lg bg-muted px-3 py-2 text-sm">
                  {m.content}
                </div>
                {m.warnings && m.warnings.length > 0 && (
                  <ul className="space-y-1 rounded-md bg-amber-50 px-3 py-1.5 text-xs text-amber-700">
                    {m.warnings.map((w, i) => (
                      <li key={`${m.id}-w-${i}`}>{w}</li>
                    ))}
                  </ul>
                )}
                {m.appliedNotes && m.appliedNotes.length > 0 && (
                  <div className="rounded-md border border-border bg-background px-3 py-2 text-xs">
                    <ul className="space-y-0.5 text-muted-foreground">
                      {m.appliedNotes.map((note, i) => (
                        <li key={`${m.id}-n-${i}`}>{note}</li>
                      ))}
                    </ul>
                    <div className="mt-1.5 flex items-center justify-between gap-2">
                      <span className="text-muted-foreground">已应用到画布，记得点「保存」落库</span>
                      {m.undo && (
                        <Button
                          variant="ghost"
                          size="sm"
                          className="h-6 px-1.5 text-xs"
                          disabled={m.undone}
                          onClick={() => void undoMessage(m)}
                        >
                          <RotateCcw className="h-3 w-3" />
                          {m.undone ? '已撤销' : '撤销'}
                        </Button>
                      )}
                    </div>
                  </div>
                )}
              </div>
            </div>
          ),
        )}

        {sending && (
          <p className="flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" />
            正在处理…
          </p>
        )}
        <div ref={bottomRef} />
      </div>

      <div className="shrink-0 space-y-2 border-t border-border p-2.5">
        {error && <ErrorNote>{error}</ErrorNote>}
        <div className="flex items-end gap-2">
          <textarea
            className="min-h-10 flex-1 resize-none rounded-md border border-input bg-background px-3 py-2 text-sm shadow-sm placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
            rows={2}
            placeholder="描述要如何创建或修改仪表板，Enter 发送"
            value={input}
            disabled={sending || !ready}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                void send(input);
              }
            }}
          />
          <Button size="sm" onClick={() => void send(input)} disabled={sending || !input.trim() || !ready}>
            <Send /> 发送
          </Button>
        </div>
      </div>

      <Modal
        open={debugOpen}
        onClose={() => setDebugOpen(false)}
        title="调试 · 发送给大模型的内容"
        className="max-w-3xl"
      >
        {!debug || debug.rounds.length === 0 ? (
          <p className="text-sm text-muted-foreground">还没有发送过消息，先提一个问题再查看。</p>
        ) : (
          <div className="max-h-[70vh] space-y-3 overflow-y-auto pr-1">
            <p className="text-xs text-muted-foreground">
              模型：{debug.model} · 接口：{debug.apiBase}
            </p>
            {debug.rounds.map((round) => (
              <section key={round.attempt} className="rounded-md border border-border">
                <div className="flex items-center justify-between border-b border-border bg-muted/40 px-3 py-1.5">
                  <span className="text-xs font-medium">第 {round.attempt} 次调用</span>
                  {round.error && <span className="text-xs text-destructive">失败：{round.error}</span>}
                </div>
                <div className="space-y-2 p-3">
                  {round.messages.map((message, i) => (
                    <div key={`${message.role}-${i}`} className="space-y-1">
                      <span
                        className={cn(
                          'inline-block rounded px-1.5 py-0.5 text-[11px] font-medium',
                          message.role === 'system'
                            ? 'bg-accent text-accent-foreground'
                            : message.role === 'user'
                              ? 'bg-primary/10 text-primary'
                              : 'bg-muted text-muted-foreground',
                        )}
                      >
                        {message.role === 'system' ? '系统提示词' : message.role === 'user' ? '用户' : '助手'}
                      </span>
                      <pre className="max-h-56 overflow-auto whitespace-pre-wrap break-words rounded bg-muted/50 px-2 py-1.5 text-xs leading-relaxed">
                        <code>{message.content}</code>
                      </pre>
                    </div>
                  ))}
                  {round.response && (
                    <div className="space-y-1">
                      <span className="inline-block rounded bg-muted px-1.5 py-0.5 text-[11px] font-medium text-muted-foreground">
                        模型返回
                      </span>
                      <pre className="max-h-56 overflow-auto whitespace-pre-wrap break-words rounded bg-muted/50 px-2 py-1.5 text-xs leading-relaxed">
                        <code>{round.response}</code>
                      </pre>
                    </div>
                  )}
                </div>
              </section>
            ))}
          </div>
        )}
      </Modal>
    </aside>
  );
}
