import { expect, test, type Page } from '@playwright/test';
import { call, login, shot } from '../support/ui.js';
import { seed } from '../support/seed.js';

/**
 * 模块 04：工作流设计器（UAT-WF-001 ~ 044）
 * 说明：设计器 UI 交互（拖拽、连线、右键、快捷键、保存）走页面；
 * 24 类节点的数据处理语义通过「接口建图 + 运行 + 预览接口」验证，避免脆弱表单操作。
 * SQL Server / Excel 相关用例依赖 seed 未提供的环境，按规则 skip。
 */

const IS_MAC = process.platform === 'darwin';
const MOD = IS_MAC ? 'Meta' : 'Control';
const SHIFT = 'Shift';
const uniq = (tag: string): string => `UAT-WF-${tag}-${Date.now()}-${Math.floor(Math.random() * 1000)}`;

interface N {
  id: string;
  kind: string;
  name: string;
  position: { x: number; y: number };
  config: Record<string, unknown>;
  disabled?: boolean;
}

/** 构造引擎节点。 */
function n(id: string, kind: string, config: Record<string, unknown>, name = id, x = 0, y = 0): N {
  return { id, kind, name, position: { x, y }, config };
}

function e(source: string, target: string, id = `e-${source}-${target}`, sourceHandle = 'out', targetHandle = 'in') {
  return { id, source, target, sourceHandle, targetHandle };
}

let seq = 0;
function workflow(name: string, nodes: N[], edges: Array<Record<string, unknown>> = []) {
  seq += 1;
  return { id: `wf-${Date.now()}-${seq}`, name, nodes, edges, createdAt: 0, updatedAt: 0 };
}

async function createWorkflow(page: Page, name: string, nodes: N[], edges: Array<Record<string, unknown>> = []): Promise<string> {
  const res = await call(page, 'post', '/api/workflows', { name, workflow: workflow(name, nodes, edges), mappings: [] });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.id as string;
}

async function removeWorkflow(page: Page, id: string | null | undefined): Promise<void> {
  if (!id) return;
  await call(page, 'delete', `/api/workflows/${id}`);
}

async function putWorkflow(page: Page, id: string, name: string, nodes: N[], edges: Array<Record<string, unknown>>) {
  const res = await call(page, 'put', `/api/workflows/${id}`, { name, workflow: workflow(name, nodes, edges) });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
}

async function getWorkflow(page: Page, id: string): Promise<any> {
  const res = await call(page, 'get', `/api/workflows/${id}`);
  expect(res.status).toBe(200);
  return res.body;
}

async function startRun(page: Page, id: string, body: Record<string, unknown> = {}) {
  const res = await call(page, 'post', `/api/workflows/${id}/runs`, body);
  expect(res.status, JSON.stringify(res.body)).toBe(202);
  return res.body as { runId: string; cacheToken?: string; cachedNodeIds?: string[] };
}

/** 轮询运行直到终态。 */
async function waitRun(page: Page, runId: string, timeout = 25_000): Promise<any> {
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

async function preview(page: Page, runId: string, nodeId: string, handle?: string): Promise<any> {
  const qs = `nodeId=${encodeURIComponent(nodeId)}${handle ? `&handle=${encodeURIComponent(handle)}` : ''}`;
  const res = await call(page, 'get', `/api/runs/${runId}/preview?${qs}`);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body;
}

/** 从 Ribbon 拖拽节点到画布（工作流设计器的 palette 节点只支持拖拽，无点击添加）。 */
async function dragNode(page: Page, titlePrefix: string, dx = 320, dy = 280): Promise<void> {
  await page.waitForTimeout(100);
  await page.evaluate(
    ({ prefix, dx, dy }) => {
      const pane = document.querySelector('.react-flow__pane');
      if (!pane) throw new Error('画布尚未就绪');
      const items = Array.from(document.querySelectorAll('div[title]')) as HTMLElement[];
      const item = items.find((el) => el.title.startsWith(prefix));
      if (!item) throw new Error(`未找到节点：${prefix}`);
      const rect = pane.getBoundingClientRect();
      const clientX = rect.left + dx;
      const clientY = rect.top + dy;
      const dt = new DataTransfer();
      item.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt }));
      pane.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt, clientX, clientY }));
      pane.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt, clientX, clientY }));
      item.dispatchEvent(new DragEvent('dragend', { bubbles: true, cancelable: true, dataTransfer: dt }));
    },
    { prefix: titlePrefix, dx, dy },
  );
  await page.waitForTimeout(200);
}

/** 已保存工作流打开设计器。 */
async function openDesigner(page: Page, id: string): Promise<void> {
  await page.goto(`/workflows/${id}/designer`);
  await page.waitForLoadState('networkidle');
  await expect(page.locator('.react-flow__pane')).toBeVisible();
}

const csvTitle = 'CSV — 从本地 CSV 文件读取数据';
const csvOutTitle = 'CSV — 写出 CSV 文件';

test.describe('04 工作流设计器', () => {
  // 统一以工作流作者身份进入，避免用例中遗漏登录导致 401；
  // 需要其他角色的用例会在内部再次登录覆盖会话。
  test.beforeEach(async ({ page }) => {
    await login(page, 'wf');
  });

  test('UAT-WF-001 工作流列表', async ({ page }, info) => {
    const name = uniq('001');
    await login(page, 'wf');
    let id: string | null = null;
    try {
      id = await createWorkflow(page, name, [n('n1', 'inputCsv', { path: 'sales.csv' })]);
      await page.reload();
      await page.waitForLoadState('networkidle');
      await expect(page.getByRole('heading', { name: '工作流' })).toBeVisible();
      await expect(page.getByText('托管 HUSTERYX 工作流，或直接在浏览器里拖拽搭建。')).toBeVisible();
      await expect(page.getByRole('link', { name: '上传工作流', exact: true })).toBeVisible();
      await expect(page.getByRole('link', { name: '新建画布', exact: true })).toBeVisible();
      await expect(page.getByRole('columnheader', { name: '名称' })).toBeVisible();
      await expect(page.getByRole('columnheader', { name: '更新时间' })).toBeVisible();
      await expect(page.getByRole('columnheader', { name: '操作' })).toBeVisible();
      await expect(page.getByRole('link', { name, exact: true })).toBeVisible();
      await expect(page.getByRole('link', { name: '编辑画布', exact: true }).first()).toBeVisible();
      await expect(page.getByRole('button', { name: '删除', exact: true }).first()).toBeVisible();
      await expect(page.getByText(/共 \d+ 个工作流/)).toBeVisible();
      const list = await call(page, 'get', '/api/workflows');
      expect(list.status).toBe(200);
      expect(list.body.some((w: { name: string }) => w.name === name)).toBe(true);
      await shot(page, info, 'UAT-WF-001', '工作流列表');
    } finally {
      await removeWorkflow(page, id);
    }
  });

  test('UAT-WF-002 上传工作流成功', async ({ page }, info) => {
    const name = uniq('002');
    const payload = {
      name,
      nodes: [
        n('n1', 'inputCsv', { path: 'sales.csv' }, '读取销售明细'),
        n('n2', 'outputCsv', { path: 'uat_out.csv' }, '写出结果', 320),
      ],
      edges: [e('n1', 'n2')],
      createdAt: 0,
      updatedAt: 0,
    };
    let created: string | null = null;
    try {
      await login(page, 'wf', '/workflows/new');
      await page.locator('input[type="file"]').first().setInputFiles({
        name: 'uat.htyx',
        mimeType: 'application/json',
        buffer: Buffer.from(JSON.stringify(payload)),
      });
      await expect(page.getByRole('heading', { name: '配置输入绑定' })).toBeVisible();
      await expect(page.getByText('1 个输入')).toBeVisible();
      await expect(page.getByText('1 个输出')).toBeVisible();
      await expect(page.getByRole('button', { name: '创建工作流', exact: true })).toBeVisible();
      await page.getByRole('button', { name: '创建工作流', exact: true }).click();
      // 等创建接口返回并以响应中的 id 为准；/workflows/new 与详情页 URL 同构，
      // 若从地址栏提取会在导航完成前误取到字面量 'new'
      const createRes = await page.waitForResponse(
        (res) => res.url().endsWith('/api/workflows') && res.request().method() === 'POST',
      );
      expect(createRes.status(), '创建工作流').toBe(201);
      created = ((await createRes.json()) as { id: string }).id;
      await expect(page).toHaveURL(new RegExp(`/workflows/${created}$`));
      await expect(page.getByRole('heading', { name })).toBeVisible();
      await expect(page.getByText('暂无运行记录')).toBeVisible();
      const detail = await getWorkflow(page, created!);
      expect(detail.name).toBe(name);
      expect(detail.workflow.nodes).toHaveLength(2);
      expect(detail.workflow.nodes[0].kind).toBe('inputCsv');
      await shot(page, info, 'UAT-WF-002', '上传并创建');
    } finally {
      await removeWorkflow(page, created);
    }
  });

  test('UAT-WF-003 上传非法文件', async ({ page }) => {
    await login(page, 'wf', '/workflows/new');
    await page.locator('input[type="file"]').first().setInputFiles({
      name: 'broken.htyx',
      mimeType: 'application/json',
      buffer: Buffer.from('{not-json'),
    });
    await expect(page.getByText(/工作流不是合法 JSON/)).toBeVisible();
    await expect(page.getByRole('heading', { name: '上传工作流' })).toBeVisible();
  });

  test('UAT-WF-004 未选择文件时不提交', async ({ page }) => {
    await login(page, 'wf', '/workflows/new');
    let uploads = 0;
    page.on('request', (req) => {
      if (req.url().includes('/api/workflows/upload')) uploads += 1;
    });
    await expect(page.getByRole('heading', { name: '上传工作流' })).toBeVisible();
    await expect(page.getByText('选择 HUSTERYX 导出的工作流文件')).toBeVisible();
    await expect(page.getByText('支持 .htyx / .json 格式。')).toBeVisible();
    await expect(page.getByRole('button', { name: '创建工作流', exact: true })).toHaveCount(0);
    await page.waitForTimeout(800);
    expect(uploads).toBe(0);
  });

  test('UAT-WF-005 四种输入绑定方式', async ({ page }) => {
    const name = uniq('005');
    const payload = {
      name,
      nodes: [
        n('n1', 'inputCsv', { path: 'a.csv' }, 'CSV A'),
        n('n2', 'inputCsv', { path: 'b.csv' }, 'CSV B'),
        n('n3', 'inputCsv', { path: 'c.csv' }, 'CSV C'),
        n('n4', 'inputSqlServer', { connectionId: '', query: 'SELECT 1' }, 'SQL D'),
      ],
      edges: [],
      createdAt: 0,
      updatedAt: 0,
    };
    await login(page, 'wf', '/workflows/new');
    await page.locator('input[type="file"]').first().setInputFiles({
      name: 'bindings.htyx',
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify(payload)),
    });
    await expect(page.getByText('4 个输入')).toBeVisible();
    const rowA = page.locator('tbody tr').filter({ hasText: 'CSV A' });
    await expect(rowA.locator('input[placeholder="/absolute/path/data.csv"]')).toBeVisible();
    await rowA.getByRole('button', { name: '上传的数据文件', exact: true }).click();
    await expect(rowA.locator('input[type="file"]')).toBeVisible();
    await rowA.getByRole('button', { name: '资源库文件', exact: true }).click();
    await expect(rowA.locator('select option', { hasText: '请选择资源库文件…' })).toHaveCount(1);
    const rowD = page.locator('tbody tr').filter({ hasText: 'SQL D' });
    await rowD.getByRole('button', { name: '连接', exact: true }).click();
    await expect(rowD.locator('select option', { hasText: '请选择连接…' })).toHaveCount(1);
    const rowB = page.locator('tbody tr').filter({ hasText: 'CSV B' });
    await expect(rowB.getByRole('button', { name: '服务端路径', exact: true })).toBeVisible();
  });

  test('UAT-WF-006 新建空白画布', async ({ page }) => {
    await login(page, 'wf', '/workflows/new/designer');
    await expect(page.getByPlaceholder('工作流名称')).toHaveValue('未命名工作流');
    await expect(page.getByText('从左侧节点库拖拽节点到画布')).toBeVisible();
    await expect(page.getByText('依次连接「输入 → 转换 → 输出」，即可构建 ETL 工作流')).toBeVisible();
    await expect(page.getByRole('button', { name: '保存', exact: true })).toBeVisible();
    const run = page.getByRole('button', { name: '运行', exact: true });
    await expect(run).toBeDisabled();
    await expect(run).toHaveAttribute('title', '请先保存工作流');
    await expect(page.locator('.react-flow__node')).toHaveCount(0);
  });

  test('UAT-WF-007 拖拽添加节点', async ({ page }) => {
    await login(page, 'wf', '/workflows/new/designer');
    await dragNode(page, csvTitle);
    await expect(page.locator('.react-flow__node')).toHaveCount(1);
    await expect(page.getByText('CSV · n1')).toBeVisible();
    await expect(page.getByText('CSV 文件')).toBeVisible();
    await expect(page.getByText('未保存')).toBeVisible();
  });

  test('UAT-WF-008 搜索节点并添加到画布', async ({ page }) => {
    await login(page, 'wf', '/workflows/new/designer');
    await page.getByRole('textbox', { name: '搜索节点' }).fill('Filter');
    await expect(page.getByText('搜索结果 1 个')).toBeVisible();
    const filterTitle = 'Filter — 按 SQL 布尔表达式过滤行；T 输出命中行，F 输出其余行';
    await expect(page.locator(`[title="${filterTitle}"]`)).toBeVisible();
    // 当前设计器仅支持拖拽添加，搜索后同样通过拖拽落到画布
    await dragNode(page, 'Filter —');
    await expect(page.locator('.react-flow__node')).toHaveCount(1);
    await expect(page.getByText('Filter · n1')).toBeVisible();
  });

  test('UAT-WF-009 节点分类展示（24 类）', async ({ page }, info) => {
    await login(page, 'wf', '/workflows/new/designer');
    await expect(page.getByRole('tablist', { name: '节点类别' })).toBeVisible();
    await expect(page.getByRole('tab', { name: '输入', exact: true })).toBeVisible();
    await expect(page.getByRole('tab', { name: '转换', exact: true })).toBeVisible();
    await expect(page.getByRole('tab', { name: '输出', exact: true })).toBeVisible();
    const panel = page.locator('[role="tabpanel"]');
    await expect(panel.locator('[title]')).toHaveCount(4);
    await expect(panel.getByText('文件', { exact: true })).toBeVisible();
    await page.getByRole('tab', { name: '转换', exact: true }).click();
    await expect(panel.locator('[title]')).toHaveCount(15);
    for (const group of ['选择', '组合', '汇总', '数据准备', '拆分重组']) {
      await expect(panel.getByText(group, { exact: true })).toBeVisible();
    }
    await page.getByRole('tab', { name: '输出', exact: true }).click();
    await expect(panel.locator('[title]')).toHaveCount(5);
    for (const group of ['数据模型', '文件', '数据库', '浏览']) {
      await expect(panel.getByText(group, { exact: true }).first()).toBeVisible();
    }
    await shot(page, info, 'UAT-WF-009', '输出分类');
  });

  test('UAT-WF-010 连线', async ({ page }) => {
    const name = uniq('010');
    const s = seed();
    const nodes = [
      n('n1', 'inputCsv', { path: s.resourceAbsPath }, '读取'),
      n('n2', 'outputCsv', { path: `${uniq('out')}.csv` }, '写出', 360),
    ];
    let id: string | null = null;
    try {
      id = await createWorkflow(page, name, nodes, []);
      await openDesigner(page, id);
      await expect(page.locator('.react-flow__edge')).toHaveCount(0);
      const src = page.locator('.react-flow__node[data-id="n1"] .react-flow__handle-right');
      const tgtBox = await page.locator('.react-flow__node[data-id="n2"] .react-flow__handle-left').boundingBox();
      expect(tgtBox).not.toBeNull();
      await src.hover();
      await page.mouse.down();
      await page.mouse.move(tgtBox!.x + tgtBox!.width / 2, tgtBox!.y + tgtBox!.height / 2, { steps: 12 });
      await page.mouse.up();
      await expect(page.locator('.react-flow__edge')).toHaveCount(1);
      await page.getByRole('button', { name: '保存', exact: true }).click();
      await expect
        .poll(async () => (await getWorkflow(page, id!)).workflow.edges.length, { timeout: 10_000 })
        .toBe(1);
      const saved = await getWorkflow(page, id);
      expect(saved.workflow.edges[0].source).toBe('n1');
      expect(saved.workflow.edges[0].target).toBe('n2');
    } finally {
      await removeWorkflow(page, id);
    }
  });

  test('UAT-WF-011 非法连线（自连）', async ({ page }) => {
    const name = uniq('011');
    let id: string | null = null;
    try {
      // 自连需要节点同时有输入/输出端口；inputCsv 只有输出、outputCsv 只有输入，
      // 因此用 select（转换节点，左进右出）验证「从自己的输出拖回自己的输入」被拒绝
      id = await createWorkflow(page, name, [n('n1', 'select', {}, '选择')]);
      await openDesigner(page, id);
      const handle = page.locator('.react-flow__node[data-id="n1"] .react-flow__handle-right');
      const target = await page.locator('.react-flow__node[data-id="n1"] .react-flow__handle-left').boundingBox();
      expect(target).not.toBeNull();
      await handle.hover();
      await page.mouse.down();
      await page.mouse.move(target!.x + target!.width / 2, target!.y + target!.height / 2, { steps: 10 });
      await page.mouse.up();
      await expect(page.locator('.react-flow__edge')).toHaveCount(0);
      expect((await getWorkflow(page, id)).workflow.edges).toHaveLength(0);
    } finally {
      await removeWorkflow(page, id);
    }
  });

  test('UAT-WF-012 删除节点与连线', async ({ page }) => {
    const name = uniq('012');
    let id: string | null = null;
    try {
      id = await createWorkflow(page, name, [
        n('n1', 'inputCsv', { path: 'sales.csv' }, '读取'),
        n('n2', 'browser', {}, '浏览', 360),
      ], [e('n1', 'n2')]);
      await openDesigner(page, id);
      await expect(page.locator('.react-flow__edge')).toHaveCount(1);
      await page.locator('.react-flow__node[data-id="n1"]').click();
      await expect(page.getByText('CSV · n1')).toBeVisible();
      await page.getByTitle('删除节点').click();
      await expect(page.locator('.react-flow__node')).toHaveCount(1);
      await expect(page.locator('.react-flow__edge')).toHaveCount(0);
      await page.locator('.react-flow__node[data-id="n2"]').click();
      await page.getByTitle('删除节点').click();
      await expect(page.locator('.react-flow__node')).toHaveCount(0);
      await expect(page.getByText('从左侧节点库拖拽节点到画布')).toBeVisible();
    } finally {
      await removeWorkflow(page, id);
    }
  });

  test('UAT-WF-013 节点配置缺失提示', async ({ page }) => {
    const name = uniq('013');
    let id: string | null = null;
    try {
      id = await createWorkflow(page, name, [
        n('n1', 'inputCsv', { path: '' }, '读取'),
        n('n2', 'dataModel', { modelName: '', onDuplicate: 'overwrite' }, '输出模型', 360),
      ], [e('n1', 'n2')]);
      await openDesigner(page, id);
      const issues = page.locator('[title^="配置未完成"]');
      await expect(issues).toHaveCount(2);
      await expect(page.locator('[title="配置未完成：未选择 CSV 文件"]')).toBeVisible();
      await expect(page.locator('[title="配置未完成：未填写数据模型名称"]')).toBeVisible();
    } finally {
      await removeWorkflow(page, id);
    }
  });

  test('UAT-WF-014 画布快捷键', async ({ page }) => {
    await login(page, 'wf', '/workflows/new/designer');
    await dragNode(page, csvTitle);
    await expect(page.locator('.react-flow__node')).toHaveCount(1);
    await page.locator('.react-flow__node[data-id="n1"]').click();
    await page.keyboard.press(`${MOD}+D`);
    await expect(page.locator('.react-flow__node')).toHaveCount(2);
    await page.keyboard.press(`${MOD}+Z`);
    await expect(page.locator('.react-flow__node')).toHaveCount(1);
    await page.keyboard.press(`${SHIFT}+${MOD}+Z`);
    await expect(page.locator('.react-flow__node')).toHaveCount(2);
    await page.keyboard.press(`${MOD}+C`);
    await page.keyboard.press(`${MOD}+V`);
    await expect(page.locator('.react-flow__node')).toHaveCount(3);
    await page.keyboard.press(`${MOD}+Z`);
    await expect(page.locator('.react-flow__node')).toHaveCount(2);
  });

  test('UAT-WF-015 节点右键菜单', async ({ page }) => {
    const name = uniq('015');
    let id: string | null = null;
    try {
      id = await createWorkflow(page, name, [
        n('n1', 'inputCsv', { path: 'sales.csv' }, '读取'),
        n('n2', 'browser', {}, '浏览', 360),
      ], [e('n1', 'n2')]);
      await openDesigner(page, id);
      await page.locator('.react-flow__node[data-id="n1"]').click({ button: 'right' });
      await expect(page.getByRole('button', { name: '运行至此' })).toBeVisible();
      await expect(page.getByRole('button', { name: '缓存至此' })).toBeVisible();
      await expect(page.getByRole('button', { name: '复制节点' })).toBeVisible();
      await expect(page.getByRole('button', { name: '禁用节点' })).toBeVisible();
      await expect(page.getByRole('button', { name: '取消缓存' })).toHaveCount(0);
      await page.keyboard.press('Escape');
      await expect(page.getByRole('button', { name: '运行至此' })).toHaveCount(0);
    } finally {
      await removeWorkflow(page, id);
    }
  });

  test('UAT-WF-016 禁用节点（输入透传）', async ({ page }) => {
    const name = uniq('016');
    const s = seed();
    const nodes = [
      n('n1', 'inputCsv', { path: s.resourceAbsPath }, '读取'),
      n('n2', 'filter', { expression: 'Amount > 99999' }, '过滤', 320),
      n('n3', 'outputCsv', { path: `${uniq('bypass')}.csv` }, '写出', 640),
    ];
    let id: string | null = null;
    try {
      id = await createWorkflow(page, name, nodes, [e('n1', 'n2'), e('n2', 'n3')]);
      await openDesigner(page, id);
      await page.locator('.react-flow__node[data-id="n2"]').click({ button: 'right' });
      await page.getByRole('button', { name: '禁用节点' }).click();
      await expect(page.locator('[title="节点已禁用：运行时跳过，输入直接透传到输出"]')).toBeVisible();
      await page.getByRole('button', { name: '保存', exact: true }).click();
      await expect.poll(async () => (await getWorkflow(page, id!)).workflow.nodes.find((x: N) => x.id === 'n2').disabled).toBe(true);
      const run = await startRun(page, id);
      const detail = await waitRun(page, run.runId);
      expect(detail.run.status).toBe('success');
      const n3 = detail.nodes.find((x: any) => x.node_id === 'n3' || x.nodeId === 'n3');
      expect(n3).toBeTruthy();
      expect(n3.row_count ?? n3.rowCount).toBe(40);
    } finally {
      await removeWorkflow(page, id);
    }
  });

  test('UAT-WF-017 保存工作流不写入明文密码', async ({ page }, info) => {
    const name = uniq('017');
    const secret = 'PWD_SECRET_017';
    let id: string | null = null;
    try {
      id = await createWorkflow(page, name, [
        n('n1', 'inputSqlServer', {
          connectionId: 'conn-x',
          connection: { server: '127.0.0.1', port: 1433, database: 'db', user: 'sa', password: secret },
          query: 'SELECT 1',
        }, 'SQL 输入'),
        n('n2', 'browser', {}, '浏览', 360),
      ], [e('n1', 'n2')]);
      await openDesigner(page, id);
      await page.getByPlaceholder('工作流名称').fill(`${name}-renamed`);
      await page.getByRole('button', { name: '保存', exact: true }).click();
      await expect.poll(async () => (await getWorkflow(page, id!)).name, { timeout: 10_000 }).toBe(`${name}-renamed`);
      const saved = await getWorkflow(page, id);
      expect(JSON.stringify(saved)).not.toContain(secret);
      expect(saved.workflow.nodes[0].config.connection).toBeUndefined();
      await shot(page, info, 'UAT-WF-017', '保存后');
    } finally {
      await removeWorkflow(page, id);
    }
  });

  test('UAT-WF-018 未保存离开确认', async ({ page }, info) => {
    const s = seed();
    await login(page, 'admin');
    await openDesigner(page, s.workflowId);
    await page.getByPlaceholder('工作流名称').fill(`${s.workflowName}-dirty`);
    await expect(page.getByText('未保存')).toBeVisible();
    await page.getByRole('button', { name: '返回', exact: true }).click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await expect(page.getByRole('heading', { name: '未保存的更改' })).toBeVisible();
    await expect(page.getByText('当前工作流有未保存的更改，离开后将丢失。是否保存？')).toBeVisible();
    await expect(page.getByRole('button', { name: '不保存离开' })).toBeVisible();
    await expect(page.getByRole('button', { name: '保存并离开' })).toBeVisible();
    await page.getByRole('button', { name: '取消', exact: true }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await shot(page, info, 'UAT-WF-018', '离开确认');
    await page.getByRole('button', { name: '返回', exact: true }).click();
    await page.getByRole('button', { name: '不保存离开' }).click();
    // 既有工作流返回其详情页（新建画布才回到列表）。
    await expect(page).toHaveURL(new RegExp(`/workflows/${s.workflowId}$`));
    const detail = await getWorkflow(page, s.workflowId);
    expect(detail.name).toBe(s.workflowName);
  });

  test('UAT-WF-019 运行中锁定画布', async ({ page }, info) => {
    const s = seed();
    await login(page, 'admin');
    await page.route('**/api/workflows/*/runs', async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 1600));
      await route.continue();
    });
    try {
      await openDesigner(page, s.workflowId);
      await page.getByRole('button', { name: '运行', exact: true }).click();
      await expect(page.getByText('运行中，画布与配置已锁定。')).toBeVisible({ timeout: 5_000 });
      await expect(page.locator('[title="运行中，暂不可添加节点"]').first()).toBeVisible();
      await expect(page.getByRole('button', { name: '停止', exact: true })).toBeVisible();
      await shot(page, info, 'UAT-WF-019', '运行中锁定');
      await expect(page.getByText('运行成功')).toBeVisible({ timeout: 25_000 });
    } finally {
      await page.unroute('**/api/workflows/*/runs');
    }
  });

  test('UAT-WF-020 CSV 输入（40 行与错误路径）', async ({ page }) => {
    const s = seed();
    const good = uniq('020-good');
    const bad = uniq('020-bad');
    let id1: string | null = null;
    let id2: string | null = null;
    try {
      id1 = await createWorkflow(page, good, [
        n('n1', 'inputCsv', { path: s.resourceAbsPath }, '读取'),
        n('n2', 'browser', {}, '浏览', 360),
      ], [e('n1', 'n2')]);
      const r1 = await waitRun(page, (await startRun(page, id1)).runId);
      expect(r1.run.status).toBe('success');
      expect(r1.nodes.find((x: any) => x.node_id === 'n1').row_count).toBe(40);
      const p = await preview(page, r1.run.id, 'n2');
      expect(p.totalRows).toBe(40);
      expect(p.columns.map((c: any) => c.name)).toContain('OrderID');

      id2 = await createWorkflow(page, bad, [
        n('n1', 'inputCsv', { path: `/tmp/uat-missing-${Date.now()}.csv` }, '读取'),
        n('n2', 'browser', {}, '浏览', 360),
      ], [e('n1', 'n2')]);
      const r2 = await waitRun(page, (await startRun(page, id2)).runId);
      expect(r2.run.status).toBe('error');
      expect(String(r2.run.error)).toMatch(/CSV 文件不存在/);
    } finally {
      await removeWorkflow(page, id1);
      await removeWorkflow(page, id2);
    }
  });

  test('UAT-WF-021 Excel 输入', async ({ page }) => {
    test.skip(true, 'fixtures 中没有 xlsx 样例，无法构造 Excel 输入数据');
    await login(page, 'wf', '/workflows');
  });

  test('UAT-WF-022 SQL Server 输入', async ({ page }) => {
    test.skip(true, 'seed 未创建 SQL Server 连接，无法执行 SQL Server 输入节点');
    await login(page, 'wf', '/workflows');
  });

  test('UAT-WF-023 文本输入', async ({ page }) => {
    const name = uniq('023');
    let id: string | null = null;
    try {
      id = await createWorkflow(page, name, [
        n('n1', 'textInput', {
          fields: [{ name: 'Code', type: 'VARCHAR' }, { name: 'Amount', type: 'BIGINT' }],
          rows: [['A', '10'], ['B', '20']],
        }, '手工数据'),
        n('n2', 'browser', {}, '浏览', 360),
      ], [e('n1', 'n2')]);
      const detail = await waitRun(page, (await startRun(page, id)).runId);
      expect(detail.run.status).toBe('success');
      const p = await preview(page, detail.run.id, 'n2');
      expect(p.columns.map((c: any) => c.name)).toEqual(['Code', 'Amount']);
      expect(p.rows.map((r: any) => r.Code)).toEqual(['A', 'B']);
    } finally {
      await removeWorkflow(page, id);
    }
  });

  test('UAT-WF-024 选择列', async ({ page }) => {
    const name = uniq('024');
    let id: string | null = null;
    try {
      id = await createWorkflow(page, name, [
        n('n1', 'textInput', {
          fields: [{ name: 'Region', type: 'VARCHAR' }, { name: 'Amount', type: 'BIGINT' }, { name: 'OrderID', type: 'VARCHAR' }],
          rows: [['东', '10', 'A'], ['西', '20', 'B'], ['南', '30', 'C']],
        }, '手工数据'),
        n('n2', 'select', {
          fields: [
            { source: 'Region', alias: '区域', include: true, order: 0 },
            { source: 'Amount', alias: '销售额', include: true, order: 1 },
            { source: 'OrderID', alias: 'OrderID', include: false, order: 2 },
          ],
        }, '选择', 320),
        n('n3', 'browser', {}, '浏览', 640),
      ], [e('n1', 'n2'), e('n2', 'n3')]);
      const detail = await waitRun(page, (await startRun(page, id)).runId);
      expect(detail.run.status).toBe('success');
      const p = await preview(page, detail.run.id, 'n3');
      expect(p.columns.map((c: any) => c.name)).toEqual(['区域', '销售额']);
      expect(p.rows[0]['区域']).toBe('东');
    } finally {
      await removeWorkflow(page, id);
    }
  });

  test('UAT-WF-025 过滤双输出', async ({ page }) => {
    const name = uniq('025');
    let id: string | null = null;
    try {
      id = await createWorkflow(page, name, [
        n('n1', 'textInput', {
          fields: [{ name: 'Code', type: 'VARCHAR' }, { name: 'Amount', type: 'BIGINT' }],
          rows: [['A', '150'], ['B', '50'], ['C', '200']],
        }, '手工数据'),
        n('n2', 'filter', { expression: 'Amount > 100' }, '过滤', 320),
        n('n3', 'browser', {}, 'T 浏览', 640),
        n('n4', 'browser', {}, 'F 浏览', 640, 160),
      ], [e('n1', 'n2'), e('n2', 'n3', 'e-t', 'out'), e('n2', 'n4', 'e-f', 'f')]);
      const detail = await waitRun(page, (await startRun(page, id)).runId);
      expect(detail.run.status).toBe('success');
      expect((await preview(page, detail.run.id, 'n2', 'out')).totalRows).toBe(2);
      // F 副输出表的数据行以 rows 为准（接口 totalRows 取主输出的 rowCount，不随 handle 变化）
      const fOut = await preview(page, detail.run.id, 'n2', 'f');
      expect(fOut.rows).toHaveLength(1);
      expect(fOut.rows[0].Code).toBe('B');
      expect((await preview(page, detail.run.id, 'n3')).totalRows).toBe(2);
      expect((await preview(page, detail.run.id, 'n4')).totalRows).toBe(1);
    } finally {
      await removeWorkflow(page, id);
    }
  });

  test('UAT-WF-026 联接', async ({ page }) => {
    const name = uniq('026');
    let id: string | null = null;
    try {
      id = await createWorkflow(page, name, [
        n('n1', 'textInput', {
          fields: [{ name: 'CustomerID', type: 'VARCHAR' }, { name: 'Region', type: 'VARCHAR' }],
          rows: [['C1', '东'], ['C2', '西']],
        }, '左表'),
        n('n2', 'textInput', {
          fields: [{ name: 'CustomerID', type: 'VARCHAR' }, { name: 'Segment', type: 'VARCHAR' }],
          rows: [['C1', 'VIP'], ['C3', '普通']],
        }, '右表', 0, 180),
        n('n3', 'join', { joinType: 'inner', leftKey: 'CustomerID', rightKey: 'CustomerID', selectFields: [] }, '联接', 320),
        n('n4', 'browser', {}, '浏览', 640),
      ], [e('n1', 'n3', 'e-l', 'out', 'left'), e('n2', 'n3', 'e-r', 'out', 'right'), e('n3', 'n4')]);
      const detail = await waitRun(page, (await startRun(page, id)).runId);
      expect(detail.run.status).toBe('success');
      const p = await preview(page, detail.run.id, 'n4');
      expect(p.totalRows).toBe(1);
      expect(p.columns.map((c: any) => c.name)).toContain('Segment');
      expect(p.rows[0].Region).toBe('东');
    } finally {
      await removeWorkflow(page, id);
    }
  });

  test('UAT-WF-027 并集', async ({ page }) => {
    const name = uniq('027');
    let id: string | null = null;
    try {
      id = await createWorkflow(page, name, [
        n('n1', 'textInput', {
          fields: [{ name: 'Region', type: 'VARCHAR' }, { name: 'Amount', type: 'BIGINT' }],
          rows: [['东', '10'], ['西', '20']],
        }, '输入一'),
        n('n2', 'textInput', {
          fields: [{ name: 'Region', type: 'VARCHAR' }, { name: 'Amount', type: 'BIGINT' }],
          rows: [['南', '30'], ['北', '40']],
        }, '输入二', 0, 180),
        n('n3', 'union', { matchMode: 'name', dedup: false, selectFields: [] }, '并集', 320),
        n('n4', 'browser', {}, '浏览', 640),
      ], [e('n1', 'n3', 'u1'), e('n2', 'n3', 'u2'), e('n3', 'n4')]);
      const detail = await waitRun(page, (await startRun(page, id)).runId);
      expect(detail.run.status).toBe('success');
      const p = await preview(page, detail.run.id, 'n4');
      expect(p.totalRows).toBe(4);
      expect(p.columns.map((c: any) => c.name)).toEqual(['Region', 'Amount']);
    } finally {
      await removeWorkflow(page, id);
    }
  });

  test('UAT-WF-028 汇总', async ({ page }) => {
    const name = uniq('028');
    let id: string | null = null;
    try {
      id = await createWorkflow(page, name, [
        n('n1', 'textInput', {
          fields: [{ name: 'Region', type: 'VARCHAR' }, { name: 'Amount', type: 'BIGINT' }],
          rows: [['东', '10'], ['东', '20'], ['西', '30']],
        }, '手工数据'),
        n('n2', 'aggregation', { groupBy: ['Region'], aggregations: [{ field: 'Amount', fn: 'sum', alias: '总销售额' }] }, '汇总', 320),
        n('n3', 'browser', {}, '浏览', 640),
      ], [e('n1', 'n2'), e('n2', 'n3')]);
      const detail = await waitRun(page, (await startRun(page, id)).runId);
      expect(detail.run.status).toBe('success');
      const p = await preview(page, detail.run.id, 'n3');
      expect(p.totalRows).toBe(2);
      const east = p.rows.find((r: any) => r.Region === '东');
      expect(Number(east['总销售额'])).toBe(30);
    } finally {
      await removeWorkflow(page, id);
    }
  });

  test('UAT-WF-029 排序', async ({ page }) => {
    const name = uniq('029');
    let id: string | null = null;
    try {
      id = await createWorkflow(page, name, [
        n('n1', 'textInput', {
          fields: [{ name: 'Code', type: 'VARCHAR' }, { name: 'Amount', type: 'BIGINT' }],
          rows: [['A', '10'], ['B', '30'], ['C', '20']],
        }, '手工数据'),
        n('n2', 'sort', { sorts: [{ field: 'Amount', direction: 'desc' }] }, '排序', 320),
        n('n3', 'browser', {}, '浏览', 640),
      ], [e('n1', 'n2'), e('n2', 'n3')]);
      const detail = await waitRun(page, (await startRun(page, id)).runId);
      expect(detail.run.status).toBe('success');
      const p = await preview(page, detail.run.id, 'n3');
      expect(p.rows.map((r: any) => Number(r.Amount))).toEqual([30, 20, 10]);
    } finally {
      await removeWorkflow(page, id);
    }
  });

  test('UAT-WF-030 公式', async ({ page }) => {
    const name = uniq('030');
    let id: string | null = null;
    try {
      id = await createWorkflow(page, name, [
        n('n1', 'textInput', {
          fields: [{ name: 'Amount', type: 'DOUBLE' }],
          rows: [['10'], ['20']],
        }, '手工数据'),
        n('n2', 'formula', { formulas: [{ field: 'AmountWithTax', dataType: 'DOUBLE', expression: '"Amount" * 1.1' }] }, '公式', 320),
        n('n3', 'browser', {}, '浏览', 640),
      ], [e('n1', 'n2'), e('n2', 'n3')]);
      const detail = await waitRun(page, (await startRun(page, id)).runId);
      expect(detail.run.status).toBe('success');
      const p = await preview(page, detail.run.id, 'n3');
      expect(p.columns.map((c: any) => c.name)).toContain('AmountWithTax');
      expect(Number(p.rows[0].AmountWithTax)).toBeCloseTo(11, 5);
    } finally {
      await removeWorkflow(page, id);
    }
  });

  test('UAT-WF-031 查找替换', async ({ page }) => {
    const name = uniq('031');
    let id: string | null = null;
    try {
      id = await createWorkflow(page, name, [
        n('n1', 'textInput', {
          fields: [{ name: 'Region', type: 'VARCHAR' }],
          rows: [['东'], ['西']],
        }, '数据表'),
        n('n2', 'textInput', {
          fields: [{ name: 'Find', type: 'VARCHAR' }, { name: 'Replace', type: 'VARCHAR' }],
          rows: [['东', 'East'], ['西', 'West']],
        }, '查找表', 0, 180),
        n('n3', 'findReplace', { field: 'Region', findField: 'Find', replaceField: 'Replace', mode: 'replace', matchCase: true }, '查找替换', 320),
        n('n4', 'browser', {}, '浏览', 640),
      ], [e('n1', 'n3', 'f-in', 'out', 'in'), e('n2', 'n3', 'f-lk', 'out', 'lookup'), e('n3', 'n4')]);
      const detail = await waitRun(page, (await startRun(page, id)).runId);
      expect(detail.run.status).toBe('success');
      const p = await preview(page, detail.run.id, 'n4');
      expect(p.rows.map((r: any) => r.Region)).toEqual(['East', 'West']);
    } finally {
      await removeWorkflow(page, id);
    }
  });

  test('UAT-WF-032 唯一值双输出', async ({ page }) => {
    const name = uniq('032');
    let id: string | null = null;
    try {
      id = await createWorkflow(page, name, [
        n('n1', 'textInput', {
          fields: [{ name: 'Region', type: 'VARCHAR' }],
          rows: [['东'], ['东'], ['西']],
        }, '手工数据'),
        n('n2', 'unique', { fields: ['Region'] }, '唯一值', 320),
        n('n3', 'browser', {}, 'U 浏览', 640),
        n('n4', 'browser', {}, 'D 浏览', 640, 160),
      ], [e('n1', 'n2'), e('n2', 'n3', 'u-out', 'out'), e('n2', 'n4', 'u-d', 'd')]);
      const detail = await waitRun(page, (await startRun(page, id)).runId);
      expect(detail.run.status).toBe('success');
      expect((await preview(page, detail.run.id, 'n2', 'out')).totalRows).toBe(2);
      // D 副输出表的数据行以 rows 为准（接口 totalRows 取主输出的 rowCount，不随 handle 变化）
      const dOut = await preview(page, detail.run.id, 'n2', 'd');
      expect(dOut.rows).toHaveLength(1);
      expect(dOut.rows[0].Region).toBe('东');
    } finally {
      await removeWorkflow(page, id);
    }
  });

  test('UAT-WF-033 抽样各模式', async ({ page }) => {
    const name = uniq('033');
    const fields = [{ name: 'Amount', type: 'BIGINT' }];
    const rows = Array.from({ length: 10 }, (_, i) => [String(i + 1)]);
    const nodes = [
      n('n1', 'textInput', { fields, rows }, '手工数据'),
      n('n2', 'sample', { mode: 'first', n: 3, groupBy: [] }, '抽样', 320),
      n('n3', 'browser', {}, '浏览', 640),
    ];
    const edges = [e('n1', 'n2'), e('n2', 'n3')];
    let id: string | null = null;
    try {
      id = await createWorkflow(page, name, nodes, edges);
      const first = await waitRun(page, (await startRun(page, id)).runId);
      expect(first.run.status).toBe('success');
      expect((await preview(page, first.run.id, 'n3')).totalRows).toBe(3);

      nodes[1]!.config = { mode: 'last', n: 2, groupBy: [] };
      await putWorkflow(page, id, name, nodes, edges);
      const last = await waitRun(page, (await startRun(page, id)).runId);
      expect(last.run.status).toBe('success');
      expect((await preview(page, last.run.id, 'n3')).totalRows).toBe(2);
      expect((await preview(page, last.run.id, 'n3')).rows.map((r: any) => Number(r.Amount))).toEqual([9, 10]);

      nodes[1]!.config = { mode: 'every', n: 2, groupBy: [] };
      await putWorkflow(page, id, name, nodes, edges);
      const every = await waitRun(page, (await startRun(page, id)).runId);
      expect(every.run.status).toBe('success');
      expect((await preview(page, every.run.id, 'n3')).totalRows).toBe(5);
    } finally {
      await removeWorkflow(page, id);
    }
  });

  test('UAT-WF-034 数据清洗', async ({ page }) => {
    const name = uniq('034');
    let id: string | null = null;
    try {
      id = await createWorkflow(page, name, [
        n('n1', 'textInput', {
          fields: [{ name: 'Region', type: 'VARCHAR' }],
          rows: [['  a  '], ['  b  ']],
        }, '手工数据'),
        n('n2', 'cleansing', { fields: ['Region'], trimWhitespace: true, caseMode: 'upper' }, '清洗', 320),
        n('n3', 'browser', {}, '浏览', 640),
      ], [e('n1', 'n2'), e('n2', 'n3')]);
      const detail = await waitRun(page, (await startRun(page, id)).runId);
      expect(detail.run.status).toBe('success');
      const p = await preview(page, detail.run.id, 'n3');
      expect(p.rows.map((r: any) => r.Region)).toEqual(['A', 'B']);
    } finally {
      await removeWorkflow(page, id);
    }
  });

  test('UAT-WF-035 累计值', async ({ page }) => {
    const name = uniq('035');
    let id: string | null = null;
    try {
      id = await createWorkflow(page, name, [
        n('n1', 'textInput', {
          fields: [{ name: 'Amount', type: 'BIGINT' }],
          rows: [['1'], ['2'], ['3']],
        }, '手工数据'),
        n('n2', 'runningTotal', { groupBy: [], items: [{ field: 'Amount' }] }, '累计', 320),
        n('n3', 'browser', {}, '浏览', 640),
      ], [e('n1', 'n2'), e('n2', 'n3')]);
      const detail = await waitRun(page, (await startRun(page, id)).runId);
      expect(detail.run.status).toBe('success');
      const p = await preview(page, detail.run.id, 'n3');
      expect(p.columns.map((c: any) => c.name)).toContain('RunningTotal_Amount');
      expect(p.rows.map((r: any) => Number(r.RunningTotal_Amount))).toEqual([1, 3, 6]);
    } finally {
      await removeWorkflow(page, id);
    }
  });

  test('UAT-WF-036 分列', async ({ page }) => {
    const name = uniq('036');
    let id: string | null = null;
    try {
      id = await createWorkflow(page, name, [
        n('n1', 'textInput', {
          fields: [{ name: 'Raw', type: 'VARCHAR' }],
          rows: [['a,b,c'], ['d,e,f']],
        }, '手工数据'),
        n('n2', 'textToColumns', { field: 'Raw', delimiter: ',', mode: 'columns', rootName: 'Part', skipEmpty: false, maxColumns: 0 }, '分列', 320),
        n('n3', 'browser', {}, '浏览', 640),
      ], [e('n1', 'n2'), e('n2', 'n3')]);
      const detail = await waitRun(page, (await startRun(page, id)).runId);
      expect(detail.run.status).toBe('success');
      const p = await preview(page, detail.run.id, 'n3');
      expect(p.columns.map((c: any) => c.name)).toEqual(['Part1', 'Part2', 'Part3']);
      expect(p.rows[0].Part2).toBe('b');
    } finally {
      await removeWorkflow(page, id);
    }
  });

  test('UAT-WF-037 交叉表', async ({ page }) => {
    const name = uniq('037');
    let id: string | null = null;
    try {
      id = await createWorkflow(page, name, [
        n('n1', 'textInput', {
          fields: [{ name: 'Region', type: 'VARCHAR' }, { name: 'Product', type: 'VARCHAR' }, { name: 'Amount', type: 'BIGINT' }],
          rows: [['东', 'A', '10'], ['东', 'B', '20'], ['西', 'A', '30']],
        }, '手工数据'),
        n('n2', 'crossTab', { groupBy: ['Region'], headerField: 'Product', valueField: 'Amount', method: 'sum', prefix: '' }, '交叉表', 320),
        n('n3', 'browser', {}, '浏览', 640),
      ], [e('n1', 'n2'), e('n2', 'n3')]);
      const detail = await waitRun(page, (await startRun(page, id)).runId);
      expect(detail.run.status).toBe('success');
      const p = await preview(page, detail.run.id, 'n3');
      expect(p.totalRows).toBe(2);
      expect(p.columns.map((c: any) => c.name)).toEqual(['Region', 'A', 'B']);
      const east = p.rows.find((r: any) => r.Region === '东');
      expect(Number(east.A)).toBe(10);
      expect(Number(east.B)).toBe(20);
    } finally {
      await removeWorkflow(page, id);
    }
  });

  test('UAT-WF-038 转置', async ({ page }) => {
    const name = uniq('038');
    let id: string | null = null;
    try {
      id = await createWorkflow(page, name, [
        n('n1', 'textInput', {
          fields: [{ name: 'Region', type: 'VARCHAR' }, { name: 'Q1', type: 'BIGINT' }, { name: 'Q2', type: 'BIGINT' }],
          rows: [['东', '10', '20'], ['西', '30', '40']],
        }, '手工数据'),
        n('n2', 'transpose', { keyFields: ['Region'], dataFields: ['Q1', 'Q2'] }, '转置', 320),
        n('n3', 'browser', {}, '浏览', 640),
      ], [e('n1', 'n2'), e('n2', 'n3')]);
      const detail = await waitRun(page, (await startRun(page, id)).runId);
      expect(detail.run.status).toBe('success');
      const p = await preview(page, detail.run.id, 'n3');
      expect(p.totalRows).toBe(4);
      expect(p.columns.map((c: any) => c.name)).toEqual(['Region', 'Name', 'Value']);
      // 转置后每行是「数据列名-值」，行序由引擎按数据列优先排列，这里只校验集合
      expect(p.rows.map((r: any) => r.Name).sort()).toEqual(['Q1', 'Q1', 'Q2', 'Q2']);
    } finally {
      await removeWorkflow(page, id);
    }
  });

  test('UAT-WF-039 数据模型输出（非法名阻止运行）', async ({ page }) => {
    const badName = uniq('039-bad');
    const goodModel = `uat_wf_model_${Date.now()}`;
    let id1: string | null = null;
    let id2: string | null = null;
    try {
      id1 = await createWorkflow(page, badName, [
        n('n1', 'textInput', { fields: [{ name: 'v', type: 'VARCHAR' }], rows: [['x']] }, '手工数据'),
        n('n2', 'dataModel', { modelName: 'bad name!', onDuplicate: 'overwrite' }, '模型', 360),
      ], [e('n1', 'n2')]);
      const badRun = await waitRun(page, (await startRun(page, id1)).runId);
      expect(badRun.run.status).toBe('error');
      expect(String(badRun.run.error)).toMatch(/数据模型名称不合法/);

      id2 = await createWorkflow(page, uniq('039-good'), [
        n('n1', 'textInput', { fields: [{ name: 'v', type: 'VARCHAR' }], rows: [['x']] }, '手工数据'),
        n('n2', 'dataModel', { modelName: goodModel, onDuplicate: 'overwrite' }, '模型', 360),
      ], [e('n1', 'n2')]);
      const goodRun = await waitRun(page, (await startRun(page, id2)).runId);
      expect(goodRun.run.status).toBe('success');
      // GET /api/models 需要 dashboard.view，工作流作者无该能力，改用管理员会话查询
      await login(page, 'admin');
      const models = await call(page, 'get', '/api/models');
      expect(models.status).toBe(200);
      const list = models.body.items ?? models.body;
      expect(list.some((m: any) => m.name === goodModel || m.modelName === goodModel)).toBe(true);
    } finally {
      await removeWorkflow(page, id1);
      await removeWorkflow(page, id2);
      await call(page, 'delete', `/api/models/${goodModel}`);
    }
  });

  test('UAT-WF-040 模型同名冲突（覆盖与报错）', async ({ page }) => {
    const modelName = `uat_wf_conflict_${Date.now()}`;
    const s = seed();
    const created = await call(page, 'post', '/api/models', {
      source: 'file', resourcePath: s.resourcePath, format: 'csv', modelName,
    });
    expect(created.status).toBe(201);
    let id1: string | null = null;
    let id2: string | null = null;
    try {
      const nodes = [
        n('n1', 'textInput', { fields: [{ name: 'v', type: 'VARCHAR' }], rows: [['y']] }, '手工数据'),
        n('n2', 'dataModel', { modelName, onDuplicate: 'overwrite' }, '模型', 360),
      ];
      id1 = await createWorkflow(page, uniq('040-overwrite'), nodes, [e('n1', 'n2')]);
      const overwrite = await waitRun(page, (await startRun(page, id1)).runId);
      expect(overwrite.run.status).toBe('success');

      nodes[1]!.config = { modelName, onDuplicate: 'error' };
      id2 = await createWorkflow(page, uniq('040-error'), nodes, [e('n1', 'n2')]);
      const errored = await waitRun(page, (await startRun(page, id2)).runId);
      expect(errored.run.status).toBe('error');
      expect(String(errored.run.error).length).toBeGreaterThan(0);
    } finally {
      await removeWorkflow(page, id1);
      await removeWorkflow(page, id2);
      await call(page, 'delete', `/api/models/${modelName}`);
    }
  });

  test('UAT-WF-041 CSV 与 Excel 输出', async ({ page }) => {
    const name = uniq('041');
    let id: string | null = null;
    try {
      id = await createWorkflow(page, name, [
        n('n1', 'textInput', { fields: [{ name: 'v', type: 'VARCHAR' }], rows: [['x'], ['y']] }, '手工数据'),
        n('n2', 'outputCsv', { path: `${uniq('csv-out')}.csv`, delimiter: ',', hasHeader: true }, 'CSV 输出', 320),
        n('n3', 'outputExcel', { path: `${uniq('xlsx-out')}.xlsx`, sheet: 'Sheet1' }, 'Excel 输出', 320, 180),
      ], [e('n1', 'n2'), e('n1', 'n3')]);
      const detail = await waitRun(page, (await startRun(page, id)).runId);
      expect(detail.run.status).toBe('success');
      const csvNode = detail.nodes.find((x: any) => x.node_id === 'n2');
      const excelNode = detail.nodes.find((x: any) => x.node_id === 'n3');
      expect(csvNode.row_count).toBe(2);
      expect(excelNode.row_count).toBe(2);
      expect(csvNode.status).toBe('success');
      expect(excelNode.status).toBe('success');
    } finally {
      await removeWorkflow(page, id);
    }
  });

  test('UAT-WF-042 SQL Server 输出', async ({ page }) => {
    test.skip(true, 'seed 未创建 SQL Server 连接，无法执行 SQL Server 输出节点');
    await login(page, 'wf', '/workflows');
  });

  test('UAT-WF-043 浏览输出', async ({ page }, info) => {
    const name = uniq('043');
    let id: string | null = null;
    try {
      id = await createWorkflow(page, name, [
        n('n1', 'textInput', {
          fields: [{ name: 'Region', type: 'VARCHAR' }, { name: 'Amount', type: 'BIGINT' }],
          rows: [['东', '10'], ['西', '20']],
        }, '手工数据'),
        n('n2', 'browser', {}, '浏览', 360),
      ], [e('n1', 'n2')]);
      const run = await startRun(page, id);
      const detail = await waitRun(page, run.runId);
      expect(detail.run.status).toBe('success');
      const p = await preview(page, run.runId, 'n2');
      expect(p.totalRows).toBe(2);
      expect(p.columns.map((c: any) => c.name)).toEqual(['Region', 'Amount']);

      await page.goto(`/runs/${run.runId}`);
      await page.waitForLoadState('networkidle');
      await expect(page.getByRole('heading', { name: '运行详情' })).toBeVisible();
      await expect(page.getByText('节点结果')).toBeVisible();
      await expect(page.getByText('成功').first()).toBeVisible();
      await shot(page, info, 'UAT-WF-043', '浏览输出运行详情');
    } finally {
      await removeWorkflow(page, id);
    }
  });

  test('UAT-WF-044 无工作流权限', async ({ page }) => {
    const s = seed();
    await login(page, 'dash', `/workflows/${s.workflowId}/designer`);
    await expect(page.getByText('无权访问。')).toBeVisible();
    const res = await call(page, 'get', `/api/workflows/${s.workflowId}`);
    expect([403, 404]).toContain(res.status);
  });
});
