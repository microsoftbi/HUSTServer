import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Copy, LayoutDashboard, Pencil, PenLine, Plus, Search, Sparkles, Trash2 } from 'lucide-react';
import { api } from '../../api.js';
import { Button } from '../../components/ui/button.js';
import { Card } from '../../components/ui/card.js';
import { EmptyState } from '../../components/ui/empty-state.js';
import { ErrorNote } from '../../components/ui/error-note.js';
import { Field, Input } from '../../components/ui/input.js';
import { Modal } from '../../components/ui/modal.js';
import { PageHeader } from '../../components/ui/page-header.js';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '../../components/ui/table.js';
import { uid } from './lib/utils';
import type { DashboardPayload } from './types';

interface DashboardSummary {
  id: string;
  name: string;
  owner_id: string | null;
  updated_at: number;
}

function makeInitialPayload(): DashboardPayload {
  const dash = { id: uid('dash'), name: '仪表盘 1', widgets: [] };
  return { version: 2, dashboards: [dash], activeId: dash.id, datasets: [] };
}

/** 从需求描述里猜一个仪表板名称（列表页 AI 创建时用） */
function deriveAiName(prompt: string): string {
  const cleaned = prompt
    .replace(/(帮我|帮忙|请|给我|做一个|做个|生成|设计|创建|搭建)/g, '')
    .replace(/(仪表板|仪表盘|看板|报表)/g, '')
    .replace(/[，。,.!！?？；;：:]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return (cleaned || 'AI 仪表板').slice(0, 16);
}

export function DashboardListPage() {
  const navigate = useNavigate();
  const [items, setItems] = useState<DashboardSummary[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [createName, setCreateName] = useState('');
  const [aiOpen, setAiOpen] = useState(false);
  const [aiPrompt, setAiPrompt] = useState('');
  const [aiCreating, setAiCreating] = useState(false);
  const [renameTarget, setRenameTarget] = useState<DashboardSummary | null>(null);
  const [renameName, setRenameName] = useState('');
  const [keyword, setKeyword] = useState('');

  const filtered = useMemo(() => {
    const k = keyword.trim().toLowerCase();
    if (!k) return items;
    return items.filter((r) => r.name.toLowerCase().includes(k));
  }, [items, keyword]);

  async function load() {
    try {
      setItems(await api.get<DashboardSummary[]>('/api/dashboards'));
      setError(null);
    } catch (err) {
      setError((err as Error).message);
    }
  }

  useEffect(() => {
    void load();
  }, []);

  async function create() {
    const name = createName.trim();
    if (!name) return;
    try {
      const created = await api.post<DashboardSummary & { payload: DashboardPayload }>('/api/dashboards', {
        body: { name, payload: makeInitialPayload() },
      });
      setCreateOpen(false);
      setCreateName('');
      navigate(`/dashboards/${created.id}`);
    } catch (err) {
      setError((err as Error).message);
    }
  }

  /** AI 创建：新建空仪表板并进入设计页，由仪表板智能体按需求自动生成画布 */
  async function createByAi() {
    const prompt = aiPrompt.trim();
    if (!prompt || aiCreating) return;
    setAiCreating(true);
    try {
      const created = await api.post<DashboardSummary & { payload: DashboardPayload }>('/api/dashboards', {
        body: { name: deriveAiName(prompt), payload: makeInitialPayload() },
      });
      setAiOpen(false);
      setAiPrompt('');
      navigate(`/dashboards/${created.id}?agent=${encodeURIComponent(prompt)}`);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setAiCreating(false);
    }
  }

  async function rename() {
    if (!renameTarget) return;
    const name = renameName.trim();
    if (!name) return;
    await api.put(`/api/dashboards/${renameTarget.id}`, { body: { name } });
    setRenameTarget(null);
    window.alert('保存成功');
    await load();
  }

  async function clone(row: DashboardSummary) {
    try {
      const created = await api.post<DashboardSummary>(`/api/dashboards/${row.id}/clone`, {});
      navigate(`/dashboards/${created.id}`);
    } catch (err) {
      setError((err as Error).message);
    }
  }

  async function remove(row: DashboardSummary) {
    if (!window.confirm(`确定删除仪表板「${row.name}」？`)) return;
    await api.del(`/api/dashboards/${row.id}`);
    await load();
  }

  return (
    <div className="space-y-4">
      <PageHeader title="仪表板" description="拖拽字段即可生成图表；点击名称进入只读预览。">
        <Button variant="outline" onClick={() => setAiOpen(true)}>
          <Sparkles />
          AI 创建仪表板
        </Button>
        <Button onClick={() => setCreateOpen(true)}>
          <Plus />
          新建仪表板
        </Button>
      </PageHeader>

      {error && <ErrorNote>{error}</ErrorNote>}

      <div className="flex items-center gap-2">
        <div className="relative max-w-xs flex-1">
          <Search className="absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            placeholder="搜索仪表板名称…"
            value={keyword}
            onChange={(e) => setKeyword(e.target.value)}
            className="pl-8"
          />
        </div>
      </div>

      <Card className="overflow-hidden">
        {filtered.length === 0 ? (
          <EmptyState
            icon={LayoutDashboard}
            title={keyword ? '未找到匹配的仪表板' : '暂无仪表板'}
            description={keyword ? '尝试更换关键字。' : '点击右上角「新建仪表板」创建第一个仪表板。'}
          />
        ) : (
          <Table>
            <TableHeader>
              <TableRow className="hover:bg-transparent">
                <TableHead>名称</TableHead>
                <TableHead className="w-64">更新时间</TableHead>
                <TableHead className="w-80 text-right">操作</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {filtered.map((row) => (
                <TableRow key={row.id}>
                  <TableCell>
                    <Link
                      className="font-medium hover:text-primary hover:underline"
                      to={`/dashboards/${row.id}/preview`}
                    >
                      {row.name}
                    </Link>
                  </TableCell>
                  <TableCell className="text-muted-foreground">
                    {new Date(row.updated_at).toLocaleString()}
                  </TableCell>
                  <TableCell>
                    <div className="flex items-center justify-end gap-1">
                      <Button asChild variant="ghost" size="sm">
                        <Link to={`/dashboards/${row.id}`}>
                          <Pencil />
                          编辑
                        </Link>
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => void clone(row)}
                        title="复制仪表板"
                      >
                        <Copy />
                        复制
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => {
                          setRenameTarget(row);
                          setRenameName(row.name);
                        }}
                      >
                        <PenLine />
                        重命名
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        className="text-destructive hover:bg-destructive/10 hover:text-destructive"
                        onClick={() => void remove(row)}
                      >
                        <Trash2 />
                        删除
                      </Button>
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </Card>

      <Modal
        open={aiOpen}
        onClose={() => setAiOpen(false)}
        title="AI 创建仪表板"
        footer={
          <>
            <Button variant="outline" onClick={() => setAiOpen(false)}>
              取消
            </Button>
            <Button disabled={!aiPrompt.trim() || aiCreating} onClick={() => void createByAi()}>
              {aiCreating ? '创建中…' : '创建并打开'}
            </Button>
          </>
        }
      >
        <div className="space-y-2">
          <textarea
            value={aiPrompt}
            onChange={(e) => setAiPrompt(e.target.value)}
            rows={5}
            placeholder="例如：用销售模型做一个仪表板，按国家和日期分析销售额，给我几个关键指标和数据卡片"
            className="w-full resize-none rounded-md border border-input bg-background px-3 py-2 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
          />
          <p className="text-xs text-muted-foreground">
            将创建一个新仪表板并进入设计页，由仪表板智能体按需求生成视觉对象，确认后点击「保存」落库。
          </p>
        </div>
      </Modal>

      <Modal
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        title="新建仪表板"
        footer={
          <>
            <Button variant="outline" onClick={() => setCreateOpen(false)}>
              取消
            </Button>
            <Button disabled={!createName.trim()} onClick={() => void create()}>
              创建
            </Button>
          </>
        }
      >
        <Field label="名称">
          <Input
            placeholder="仪表板名称"
            value={createName}
            autoFocus
            onChange={(e) => setCreateName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void create();
            }}
          />
        </Field>
      </Modal>

      <Modal
        open={renameTarget !== null}
        onClose={() => setRenameTarget(null)}
        title="重命名仪表板"
        footer={
          <>
            <Button variant="outline" onClick={() => setRenameTarget(null)}>
              取消
            </Button>
            <Button disabled={!renameName.trim()} onClick={() => void rename()}>
              保存
            </Button>
          </>
        }
      >
        <Field label="名称">
          <Input
            value={renameName}
            autoFocus
            onChange={(e) => setRenameName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void rename();
            }}
          />
        </Field>
      </Modal>
    </div>
  );
}
