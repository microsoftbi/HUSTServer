import { expect, test, type Page } from '@playwright/test';
import { call, login, shot } from '../support/ui.js';
import { seed } from '../support/seed.js';

/**
 * 模块 05：工作流运行（UAT-RUN-001 ~ 015）
 * 说明：以 seed 工作流（CSV 输入 → 数据模型 → CSV 输出）为主链路，
 * 运行状态、失败、取消、运行至此、缓存、预览、日志均通过接口与页面中文文案断言。
 */

const uniq = (tag: string): string => `UAT-RUN-${tag}-${Date.now()}-${Math.floor(Math.random() * 1000)}`;

function node(id: string, kind: string, config: Record<string, unknown>, name = id, x = 0, y = 0) {
  return { id, kind, name, position: { x, y }, config };
}

function edge(source: string, target: string, id = `e-${source}-${target}`) {
  return { id, source, target, sourceHandle: 'out', targetHandle: 'in' };
}

let seq = 0;
function workflow(name: string, nodes: Array<ReturnType<typeof node>>, edges: Array<ReturnType<typeof edge>>) {
  seq += 1;
  return { id: `wf-${Date.now()}-${seq}`, name, nodes, edges, createdAt: 0, updatedAt: 0 };
}

async function createWorkflow(page: Page, name: string, nodes: Array<ReturnType<typeof node>>, edges: Array<ReturnType<typeof edge>>): Promise<string> {
  const res = await call(page, 'post', '/api/workflows', { name, workflow: workflow(name, nodes, edges), mappings: [] });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.id as string;
}

async function removeWorkflow(page: Page, id: string | null | undefined): Promise<void> {
  if (!id) return;
  await call(page, 'delete', `/api/workflows/${id}`);
}

async function startRun(page: Page, id: string, body: Record<string, unknown> = {}) {
  const res = await call(page, 'post', `/api/workflows/${id}/runs`, body);
  expect(res.status, JSON.stringify(res.body)).toBe(202);
  return res.body as { runId: string; cacheToken?: string; cachedNodeIds?: string[] };
}

async function getRun(page: Page, runId: string): Promise<any> {
  const res = await call(page, 'get', `/api/runs/${runId}`);
  expect(res.status).toBe(200);
  return res.body;
}

async function waitRun(page: Page, runId: string, timeout = 30_000): Promise<any> {
  const deadline = Date.now() + timeout;
  let last: any = null;
  while (Date.now() < deadline) {
    const res = await call(page, 'get', `/api/runs/${runId}`);
    if (res.status === 200) {
      last = res.body;
      if (['success', 'error', 'canceled'].includes(res.body.run.status)) return last;
    }
    await page.waitForTimeout(400);
  }
  return last;
}

async function preview(page: Page, runId: string, nodeId: string, handle?: string, limit?: number): Promise<any> {
  const parts = [`nodeId=${encodeURIComponent(nodeId)}`];
  if (handle) parts.push(`handle=${encodeURIComponent(handle)}`);
  if (limit !== undefined) parts.push(`limit=${limit}`);
  const res = await call(page, 'get', `/api/runs/${runId}/preview?${parts.join('&')}`);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body;
}

test.describe('05 工作流运行', () => {
  test('UAT-RUN-001 详情页立即运行', async ({ page }, info) => {
    const s = seed();
    await login(page, 'admin', `/workflows/${s.workflowId}`);
    await expect(page.getByRole('heading', { name: s.workflowName })).toBeVisible();
    await expect(page.getByText(`工作流 ID：${s.workflowId}`)).toBeVisible();
    await page.getByRole('button', { name: '立即运行', exact: true }).click();
    await expect(page).toHaveURL(/\/runs\/[^/]+$/);
    const runId = new URL(page.url()).pathname.split('/').pop()!;
    await expect(page.getByRole('heading', { name: '运行详情' })).toBeVisible();
    await expect(page.getByText(`运行 ID：${runId}`)).toBeVisible();
    await expect(page.getByText('节点结果')).toBeVisible();
    await expect(page.getByText('执行日志')).toBeVisible();
    const detail = await waitRun(page, runId);
    expect(detail.run.status).toBe('success');
    await expect(page.getByText('成功').first()).toBeVisible({ timeout: 20_000 });
    await shot(page, info, 'UAT-RUN-001', '运行详情');
  });

  test('UAT-RUN-002 设计器运行（先保存）', async ({ page }) => {
    const s = seed();
    await login(page, 'admin', `/workflows/${s.workflowId}/designer`);
    await expect(page.locator('.react-flow__node')).toHaveCount(3);
    await page.getByRole('button', { name: '运行', exact: true }).click();
    await expect(page.getByText('运行中，画布与配置已锁定。')).toBeVisible({ timeout: 8_000 });
    await expect(page.getByText('运行成功')).toBeVisible({ timeout: 25_000 });
    const history = await call(page, 'get', `/api/workflows/${s.workflowId}/runs?limit=5`);
    expect(history.status).toBe(200);
    expect(history.body.total).toBeGreaterThanOrEqual(1);
    expect(history.body.items[0].status).toBe('success');
  });

  test('UAT-RUN-003 节点状态展示', async ({ page }, info) => {
    const s = seed();
    await login(page, 'admin', `/workflows/${s.workflowId}`);
    const run = await startRun(page, s.workflowId);
    const detail = await waitRun(page, run.runId);
    expect(detail.run.status).toBe('success');
    expect(detail.nodes).toHaveLength(3);
    for (const id of ['n1', 'n2', 'n3']) {
      const item = detail.nodes.find((x: any) => x.node_id === id);
      expect(item, `节点 ${id} 结果`).toBeTruthy();
      expect(item.status).toBe('success');
    }
    expect(detail.nodes.find((x: any) => x.node_id === 'n1').row_count).toBe(40);
    await page.goto(`/runs/${run.runId}`);
    await page.waitForLoadState('networkidle');
    await expect(page.getByRole('heading', { name: '运行详情' })).toBeVisible();
    await expect(page.getByRole('cell', { name: '读取销售明细' })).toBeVisible();
    await expect(page.getByText('成功').first()).toBeVisible();
    await shot(page, info, 'UAT-RUN-003', '节点状态');
  });

  test('UAT-RUN-004 节点失败处理', async ({ page }) => {
    const name = uniq('004');
    let id: string | null = null;
    try {
      await login(page, 'wf');
      id = await createWorkflow(page, name, [
        node('n1', 'inputCsv', { path: `/tmp/uat-run-missing-${Date.now()}.csv` }, '读取'),
        node('n2', 'browser', {}, '浏览一', 320),
        node('n3', 'browser', {}, '浏览二', 640),
      ], [edge('n1', 'n2'), edge('n2', 'n3')]);
      const run = await startRun(page, id);
      const detail = await waitRun(page, run.runId);
      expect(detail.run.status).toBe('error');
      expect(String(detail.run.error)).toMatch(/CSV 文件不存在/);
      expect(detail.nodes.find((x: any) => x.node_id === 'n1').status).toBe('error');
      for (const next of ['n2', 'n3']) {
        const item = detail.nodes.find((x: any) => x.node_id === next);
        expect(item, `节点 ${next} 有结果记录`).toBeTruthy();
        expect(['skipped', 'pending']).toContain(item.status);
      }
      await page.goto(`/runs/${run.runId}`);
      await page.waitForLoadState('networkidle');
      await expect(page.getByText('错误：')).toBeVisible();
      await expect(page.getByText('失败').first()).toBeVisible();
    } finally {
      await removeWorkflow(page, id);
    }
  });

  test('UAT-RUN-005 失败自动重试', async ({ page }) => {
    const name = uniq('005');
    let id: string | null = null;
    try {
      await login(page, 'wf');
      id = await createWorkflow(page, name, [
        node('n1', 'inputCsv', { path: `/tmp/uat-run-retry-${Date.now()}.csv` }, '读取'),
        node('n2', 'browser', {}, '浏览', 320),
      ], [edge('n1', 'n2')]);
      const run = await startRun(page, id);
      const detail = await waitRun(page, run.runId, 40_000);
      expect(detail.run.status).toBe('error');
      expect(String(detail.run.error)).toMatch(/CSV 文件不存在/);
      // RUN_MAX_RETRIES=1：每次尝试都会记录一条「工作流…开始执行」，出现两次即证明发生重试。
      const logs = await call(page, 'get', `/api/runs/${run.runId}/logs?limit=2000`);
      expect(logs.status).toBe(200);
      const starts = logs.body.items.filter((x: any) => String(x.message).includes('开始执行'));
      expect(starts.length).toBeGreaterThanOrEqual(2);
    } finally {
      await removeWorkflow(page, id);
    }
  });

  test('UAT-RUN-006 取消运行', async ({ page }) => {
    const s = seed();
    await login(page, 'admin');
    const run = await startRun(page, s.workflowId);
    const detail = await waitRun(page, run.runId);
    expect(detail.run.status).toBe('success');
    const res = await call(page, 'post', `/api/runs/${run.runId}/cancel`);
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('RUN_NOT_CANCELABLE');
    expect(res.body.error).toBe('当前运行不可取消');
    const after = await getRun(page, run.runId);
    expect(after.run.status).toBe('success');
  });

  test('UAT-RUN-007 运行至此', async ({ page }) => {
    const s = seed();
    await login(page, 'admin');
    const run = await startRun(page, s.workflowId, { targetNodeId: 'n2' });
    const detail = await waitRun(page, run.runId);
    expect(detail.run.status).toBe('success');
    expect(detail.nodes.map((x: any) => x.node_id).sort()).toEqual(['n1', 'n2']);
    expect(detail.nodes.every((x: any) => x.status === 'success')).toBe(true);
    const logs = await call(page, 'get', `/api/runs/${run.runId}/logs?limit=2000`);
    expect(logs.body.items.some((x: any) => String(x.message).includes('运行至此'))).toBe(true);
    const ui = await call(page, 'get', `/api/runs/${run.runId}`);
    expect(ui.status).toBe(200);
  });

  test('UAT-RUN-008 缓存与复用', async ({ page }) => {
    const s = seed();
    await login(page, 'admin');
    const frozen = await startRun(page, s.workflowId, { targetNodeId: 'n2', freeze: true });
    expect(frozen.cacheToken).toBeTruthy();
    expect(frozen.cachedNodeIds?.sort()).toEqual(['n1', 'n2']);
    const first = await waitRun(page, frozen.runId);
    expect(first.run.status).toBe('success');

    const reused = await startRun(page, s.workflowId, { cacheToken: frozen.cacheToken });
    const second = await waitRun(page, reused.runId);
    expect(second.run.status).toBe('success');
    expect(second.nodes.every((x: any) => x.status === 'success')).toBe(true);
    expect(second.nodes.find((x: any) => x.node_id === 'n3').row_count).toBe(40);
    await call(page, 'delete', `/api/runs/cache/${frozen.cacheToken}`);
  });

  test('UAT-RUN-009 缓存过期', async ({ page }) => {
    const s = seed();
    await login(page, 'admin');
    const frozen = await startRun(page, s.workflowId, { targetNodeId: 'n2', freeze: true });
    const first = await waitRun(page, frozen.runId);
    expect(first.run.status).toBe('success');
    const unpinned = await call(page, 'delete', `/api/runs/cache/${frozen.cacheToken}`);
    expect(unpinned.status).toBe(200);
    expect(unpinned.body.ok).toBe(true);
    const expired = await call(page, 'post', `/api/workflows/${s.workflowId}/runs`, { cacheToken: frozen.cacheToken });
    expect(expired.status).toBe(400);
    expect(expired.body.code).toBe('CACHE_EXPIRED');
    expect(expired.body.error).toBe('缓存已失效');
  });

  test('UAT-RUN-010 节点数据预览', async ({ page }, info) => {
    const s = seed();
    await login(page, 'admin');
    const run = await startRun(page, s.workflowId);
    const detail = await waitRun(page, run.runId);
    expect(detail.run.status).toBe('success');
    const full = await preview(page, run.runId, 'n1', undefined, 5);
    expect(full.totalRows).toBe(40);
    expect(full.rows).toHaveLength(5);
    expect(full.truncated).toBe(true);
    expect(full.columns).toHaveLength(9);
    const missing = await call(page, 'get', `/api/runs/${run.runId}/preview`);
    expect(missing.status).toBe(400);
    expect(missing.body.error).toBe('缺少 nodeId 参数');
    await page.goto(`/runs/${run.runId}`);
    await page.waitForLoadState('networkidle');
    await expect(page.getByText('节点结果')).toBeVisible();
    await shot(page, info, 'UAT-RUN-010', '预览与节点结果');
  });

  test('UAT-RUN-011 运行日志', async ({ page }) => {
    const s = seed();
    await login(page, 'admin');
    const run = await startRun(page, s.workflowId);
    const detail = await waitRun(page, run.runId);
    expect(detail.run.status).toBe('success');
    const logs = await call(page, 'get', `/api/runs/${run.runId}/logs?limit=5000`);
    expect(logs.status).toBe(200);
    expect(logs.body.items.length).toBeGreaterThan(0);
    expect(logs.body.items.length).toBeLessThanOrEqual(2000);
    expect(logs.body.items.some((x: any) => x.level === 'success' || x.level === 'info')).toBe(true);
    await page.goto(`/runs/${run.runId}`);
    await page.waitForLoadState('networkidle');
    await expect(page.getByText('执行日志')).toBeVisible();
    await expect(page.getByText(/\d+ 条/)).toBeVisible();
  });

  test('UAT-RUN-012 运行历史', async ({ page }, info) => {
    const s = seed();
    await login(page, 'admin', `/workflows/${s.workflowId}`);
    await expect(page.getByText('运行历史')).toBeVisible();
    await expect(page.getByText('最近 20 次运行；点击「查看日志」进入节点级详情。')).toBeVisible();
    const a = await startRun(page, s.workflowId);
    await waitRun(page, a.runId);
    const b = await startRun(page, s.workflowId);
    await waitRun(page, b.runId);
    await page.reload();
    await page.waitForLoadState('networkidle');
    const history = await call(page, 'get', `/api/workflows/${s.workflowId}/runs?limit=20`);
    expect(history.status).toBe(200);
    expect(history.body.total).toBeGreaterThanOrEqual(2);
    expect(history.body.items[0].trigger_type).toBe('manual');
    await expect(page.getByRole('cell', { name: '手动' }).first()).toBeVisible();
    await expect(page.getByRole('link', { name: '查看日志', exact: true }).first()).toBeVisible();
    await shot(page, info, 'UAT-RUN-012', '运行历史');
  });

  test('UAT-RUN-013 并发限制', async ({ page }) => {
    const s = seed();
    await login(page, 'admin');
    const ids = [
      (await startRun(page, s.workflowId)).runId,
      (await startRun(page, s.workflowId)).runId,
      (await startRun(page, s.workflowId)).runId,
    ];
    let maxRunning = 0;
    for (let i = 0; i < 12; i += 1) {
      const statuses = await Promise.all(ids.map(async (id) => (await getRun(page, id)).run.status));
      maxRunning = Math.max(maxRunning, statuses.filter((x) => x === 'running' || x === 'pending').length);
      await page.waitForTimeout(250);
    }
    expect(maxRunning).toBeLessThanOrEqual(2);
    for (const id of ids) {
      const detail = await waitRun(page, id);
      expect(detail.run.status).toBe('success');
    }
    const history = await call(page, 'get', `/api/workflows/${s.workflowId}/runs?limit=20`);
    expect(history.body.total).toBeGreaterThanOrEqual(3);
  });

  test('UAT-RUN-014 运行详情结构', async ({ page }) => {
    const s = seed();
    await login(page, 'admin');
    const run = await startRun(page, s.workflowId);
    const detail = await waitRun(page, run.runId);
    expect(detail.run).toMatchObject({
      id: run.runId,
      workflow_id: s.workflowId,
      trigger_type: 'manual',
      status: 'success',
    });
    expect(detail.run.created_at).toBeGreaterThan(0);
    expect(detail.run.duration_ms).toBeGreaterThanOrEqual(0);
    expect(Array.isArray(detail.nodes)).toBe(true);
    await page.goto(`/runs/${run.runId}`);
    await page.waitForLoadState('networkidle');
    await expect(page.getByRole('heading', { name: '运行详情' })).toBeVisible();
    await expect(page.getByText(`运行 ID：${run.runId}`)).toBeVisible();
    await expect(page.getByText('节点结果')).toBeVisible();
    await expect(page.getByText('执行日志')).toBeVisible();
    await expect(page.getByRole('link', { name: '返回工作流', exact: true })).toBeVisible();
  });

  test('UAT-RUN-015 越权查看运行', async ({ page }) => {
    const s = seed();
    await login(page, 'admin');
    const run = await startRun(page, s.workflowId);
    await waitRun(page, run.runId);
    await login(page, 'dash');
    const res = await call(page, 'get', `/api/runs/${run.runId}`);
    expect([403, 404]).toContain(res.status);
    await page.goto(`/runs/${run.runId}`);
    await page.waitForLoadState('networkidle');
    await expect(page.getByText('无权访问。')).toBeVisible();
  });

  // seed 工作流的 dataModel 节点会创建 uat_sales_flow 模型，清理以避免污染后续
  // 测试（如仪表板 AI 智能体的模型自动识别）。
  test.afterAll(async ({ browser }) => {
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    await login(page, 'admin');
    await call(page, 'delete', '/api/models/uat_sales_flow');
    await ctx.close();
  });
});
