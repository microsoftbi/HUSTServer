import { expect, test, type Locator, type Page } from '@playwright/test';
import { call, login, open, shot } from '../support/ui.js';
import { seed } from '../support/seed.js';

/**
 * 模块 09：仪表板基础与页面（UAT-DASH-001 ~ 029）
 * 说明：
 * - 列表 / 新建 / 重命名 / 删除走页面，保存与布局等通过接口读取 payload 交叉核对。
 * - 需要落库的用例创建临时仪表板（唯一名称），结束时删除，避免污染共享数据。
 * - 无法自动化的用例（需要 SQL Server 连接）在文件内以 test.skip 标注。
 */

interface WidgetDef {
  id: string;
  type: string;
  title: string;
  datasetId: string;
  encoding: Record<string, unknown>;
  layout: { x: number; y: number; w: number; h: number };
}

interface PageDef {
  id: string;
  name: string;
  widgets: WidgetDef[];
  page?: Record<string, unknown>;
}

interface SavedDatasetDef {
  id: string;
  name: string;
  def: Record<string, unknown>;
  formats?: Record<string, unknown>;
}

interface DashPayload {
  version: 2;
  dashboards: PageDef[];
  activeId: string;
  datasets: SavedDatasetDef[];
  filters: unknown[];
  syncSlicers: boolean;
}

/** 模型数据集（种子阶段创建的 uat_sales，40 行 9 列） */
const MODEL_DATASET: SavedDatasetDef = {
  id: 'ds-a',
  name: 'uat_sales',
  def: { kind: 'model', modelName: 'uat_sales' },
};

function unique(): string {
  return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

function barWidget(
  id: string,
  title: string,
  layout: { x: number; y: number; w: number; h: number },
  datasetId = 'ds-a',
): WidgetDef {
  return {
    id,
    type: 'bar',
    title,
    datasetId,
    encoding: { dimension: 'Region', measures: [{ field: 'Amount', agg: 'sum' }] },
    layout,
  };
}

function makePayload(
  pages: PageDef[],
  datasets: SavedDatasetDef[] = [MODEL_DATASET],
): DashPayload {
  return {
    version: 2,
    dashboards: pages,
    activeId: pages[0].id,
    datasets,
    filters: [],
    syncSlicers: false,
  };
}

/** 以当前登录用户创建临时仪表板，返回 id 与名称。 */
async function createScratch(
  page: Page,
  tag: string,
  payload: DashPayload,
): Promise<{ id: string; name: string }> {
  const name = `UAT-DASH-${tag}-${unique()}`;
  const res = await call(page, 'post', '/api/dashboards', { name, payload });
  expect(res.status, `创建临时仪表板 ${name}`).toBe(201);
  return { id: res.body.id as string, name };
}

async function removeScratch(page: Page, id: string | null): Promise<void> {
  if (!id) return;
  await call(page, 'delete', `/api/dashboards/${id}`);
}

async function dashboardPayload(page: Page, id: string): Promise<DashPayload> {
  const res = await call(page, 'get', `/api/dashboards/${id}`);
  expect(res.status, '读取仪表板').toBe(200);
  return res.body.payload as DashPayload;
}

async function openEditor(page: Page, id: string): Promise<void> {
  await open(page, `/dashboards/${id}`);
}

/** 点击会弹出原生对话框的控件，并断言对话框文案。 */
async function clickExpectDialog(
  page: Page,
  target: Locator,
  mode: 'accept' | 'dismiss',
  contains: string,
): Promise<void> {
  let message = '';
  page.once('dialog', async (dialog) => {
    message = dialog.message();
    if (mode === 'accept') await dialog.accept();
    else await dialog.dismiss();
  });
  await target.click();
  await expect
    .poll(() => message, { timeout: 10_000, message: `等待原生对话框：${contains}` })
    .toContain(contains);
}

/** 点击保存并等待 PUT 落库成功（自动接受「保存成功」提示）。 */
async function saveEditor(page: Page, id: string): Promise<void> {
  const putPromise = page.waitForResponse(
    (res) => res.url().includes(`/api/dashboards/${id}`) && res.request().method() === 'PUT',
  );
  await clickExpectDialog(
    page,
    page.getByRole('button', { name: '保存', exact: true }),
    'accept',
    '保存成功',
  );
  expect((await putPromise).status(), '保存接口返回 200').toBe(200);
}

/** 画布视觉对象外层容器（由标题文本向上取父节点）。 */
function widgetByTitle(page: Page, title: string): Locator {
  return page.getByText(title, { exact: true }).first().locator('xpath=..');
}

/** 数据视图：通过数据模型添加数据集（uat_sales）。 */
async function addModelDataset(page: Page): Promise<void> {
  // 空数据集时列表头与空态都提供「添加数据集」，取 Ribbon/侧栏的图标按钮（第一个）
  await page.getByRole('button', { name: '添加数据集', exact: true }).first().click();
  await page.getByRole('menuitem', { name: '从数据模型（DuckDB）', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByText('从数据模型添加数据集', { exact: true })).toBeVisible();
  await dialog.getByRole('combobox').click();
  await page.getByRole('option', { name: 'uat_sales（40 行 · 9 列）', exact: true }).click();
  await dialog.getByRole('button', { name: '载入', exact: true }).click();
  await expect(dialog.getByText('共 40 行 · 9 列', { exact: true })).toBeVisible();
  await dialog.getByRole('button', { name: '存为数据集', exact: true }).click();
  await expect(dialog).toHaveCount(0);
}

/** 拖动视觉对象（位移超过 3px 阈值）。 */
async function dragWidgetBy(
  page: Page,
  widget: Locator,
  dx: number,
  dy: number,
): Promise<{
  before: { x: number; y: number; width: number; height: number };
  after: { x: number; y: number; width: number; height: number };
}> {
  const before = await widget.boundingBox();
  expect(before, '视觉对象可见').toBeTruthy();
  await page.mouse.move(before!.x + 40, before!.y + 40);
  await page.mouse.down();
  await page.mouse.move(before!.x + 40 + dx, before!.y + 40 + dy, { steps: 12 });
  await page.mouse.up();
  const after = await widget.boundingBox();
  expect(after, '视觉对象仍可见').toBeTruthy();
  return { before: before!, after: after! };
}

/** 通过原生 setter 设置 color 输入，确保 React 受控组件收到变更。 */
async function setColorInput(page: Page, id: string, value: string): Promise<void> {
  await page.locator(`#${id}`).evaluate((el, v) => {
    const input = el as HTMLInputElement;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    setter?.call(input, v);
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  }, value);
}

test.describe('09 仪表板基础与页面', () => {
  test.describe.configure({ timeout: 90_000 });
  test('UAT-DASH-001 仪表板列表', async ({ page }, info) => {
    const manifest = seed();
    await login(page, 'dash', '/dashboards');
    await expect(page.getByRole('heading', { name: '仪表板', exact: true })).toBeVisible();
    await expect(page.getByRole('columnheader', { name: '名称', exact: true })).toBeVisible();
    await expect(page.getByRole('columnheader', { name: '更新时间', exact: true })).toBeVisible();
    await expect(page.getByRole('columnheader', { name: '操作', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: '新建仪表板', exact: true })).toBeVisible();
    await expect(page.getByRole('link', { name: manifest.dashboardName, exact: true })).toBeVisible();

    const row = page.locator('tr').filter({ hasText: manifest.dashboardName });
    await expect(row.getByRole('link', { name: '编辑', exact: true })).toBeVisible();
    await expect(row.getByRole('button', { name: '重命名', exact: true })).toBeVisible();
    await expect(row.getByRole('button', { name: '删除', exact: true })).toBeVisible();
    // 更新时间列由 toLocaleString 渲染，形如「2026/10/31 10:00:00」
    await expect(row.locator('td').nth(1)).toHaveText(/\d{1,2}:\d{2}/);
    await shot(page, info, 'UAT-DASH-001', '仪表板列表');
  });

  test('UAT-DASH-002 新建仪表板', async ({ page }, info) => {
    const name = `UAT 销售分析 ${unique()}`;
    let id: string | null = null;
    await login(page, 'dash', '/dashboards');
    try {
      await page.getByRole('button', { name: '新建仪表板', exact: true }).click();
      // 列表页的创建弹窗为轻量 Modal（无 role=dialog），标题为 h2
      await expect(page.getByRole('heading', { name: '新建仪表板', exact: true })).toBeVisible();
      await expect(page.getByLabel('名称')).toHaveValue('');
      await expect(page.getByRole('button', { name: '创建', exact: true })).toBeDisabled();

      await page.getByLabel('名称').fill(name);
      await expect(page.getByRole('button', { name: '创建', exact: true })).toBeEnabled();
      await page.getByLabel('名称').press('Enter');
      await page.waitForURL(/\/dashboards\/[^/]+$/);
      id = page.url().split('/').pop() ?? null;

      await expect(page.getByRole('tab', { name: '开始', exact: true })).toBeVisible();
      await expect(page.getByText(name, { exact: true })).toBeVisible();
      await expect(page.getByRole('button', { name: '保存', exact: true })).toBeVisible();
      await shot(page, info, 'UAT-DASH-002', '新建后进入编辑器');
    } finally {
      await removeScratch(page, id);
    }
  });

  test('UAT-DASH-003 预览与编辑入口', async ({ page }) => {
    const manifest = seed();
    await login(page, 'dash', '/dashboards');
    await page.getByRole('link', { name: manifest.dashboardName, exact: true }).click();
    await page.waitForURL(/\/dashboards\/[^/]+\/preview$/);

    await expect(page.getByRole('link', { name: '返回列表', exact: true })).toBeVisible();
    await expect(page.getByRole('tab', { name: '开始', exact: true })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'PNG', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'PDF', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: '复制图像', exact: true })).toBeVisible();

    await page.getByRole('link', { name: '返回列表', exact: true }).click();
    await page.waitForURL(/\/dashboards$/);
    const row = page.locator('tr').filter({ hasText: manifest.dashboardName });
    await row.getByRole('link', { name: '编辑', exact: true }).click();
    await page.waitForURL(new RegExp(`/dashboards/${manifest.dashboardId}$`));
    await expect(page.getByRole('tab', { name: '开始', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: '保存', exact: true })).toBeVisible();
  });

  test('UAT-DASH-004 重命名', async ({ page }) => {
    const newName = `UAT 改名 ${unique()}`;
    await login(page, 'dash', '/dashboards');
    const created = await createScratch(
      page,
      '004',
      makePayload([{ id: 'p1', name: '页面 1', widgets: [] }], []),
    );
    try {
      await page.reload();
      await page.waitForLoadState('networkidle');
      const row = page.locator('tr').filter({ hasText: created.name });
      await row.getByRole('button', { name: '重命名', exact: true }).click();
      await expect(page.getByRole('heading', { name: '重命名仪表板', exact: true })).toBeVisible();
      await expect(page.getByLabel('名称')).toHaveValue(created.name);
      await page.getByLabel('名称').fill(newName);
      await clickExpectDialog(
        page,
        page.getByRole('button', { name: '保存', exact: true }),
        'accept',
        '保存成功',
      );

      await expect(page.getByRole('link', { name: newName, exact: true })).toBeVisible();
      await expect(page.getByRole('link', { name: created.name, exact: true })).toHaveCount(0);
      await page.reload();
      await page.waitForLoadState('networkidle');
      await expect(page.getByRole('link', { name: newName, exact: true })).toBeVisible();
    } finally {
      await removeScratch(page, created.id);
    }
  });

  test('UAT-DASH-005 删除仪表板', async ({ page }) => {
    await login(page, 'dash', '/dashboards');
    const created = await createScratch(
      page,
      '005',
      makePayload([{ id: 'p1', name: '页面 1', widgets: [] }], []),
    );
    try {
      await page.reload();
      await page.waitForLoadState('networkidle');
      const row = page.locator('tr').filter({ hasText: created.name });
      const removeButton = row.getByRole('button', { name: '删除', exact: true });

      await clickExpectDialog(page, removeButton, 'dismiss', '确定删除仪表板');
      await expect(page.getByRole('link', { name: created.name, exact: true })).toBeVisible();

      await clickExpectDialog(page, removeButton, 'accept', '确定删除仪表板');
      await expect(page.getByRole('link', { name: created.name, exact: true })).toHaveCount(0);
      expect((await call(page, 'get', `/api/dashboards/${created.id}`)).status).toBe(404);
    } finally {
      await removeScratch(page, created.id);
    }
  });

  test('UAT-DASH-006 编辑器头部信息', async ({ page }, info) => {
    await login(page, 'dash', '/dashboards');
    const created = await createScratch(
      page,
      '006',
      makePayload([{ id: 'p1', name: '页面 1', widgets: [barWidget('w1', '图表 A', { x: 24, y: 24, w: 560, h: 360 })] }]),
    );
    try {
      await openEditor(page, created.id);
      await expect(page.getByText('图表 A', { exact: true })).toBeVisible();
      await expect(page.getByRole('link', { name: '返回列表', exact: true })).toBeVisible();
      await expect(page.getByText(created.name, { exact: true })).toBeVisible();
      await expect(page.getByRole('button', { name: '刷新', exact: true })).toBeVisible();
      await expect(page.getByLabel('自动刷新间隔')).toBeVisible();
      await expect(page.getByRole('link', { name: '预览', exact: true })).toBeVisible();
      await expect(page.getByRole('button', { name: 'AI 生成', exact: true })).toBeVisible();
      await expect(page.getByRole('button', { name: '保存', exact: true })).toBeVisible();
      await expect(page.getByText(/数据更新于/)).toBeVisible();
      await expect(page.getByText('未保存', { exact: true })).toHaveCount(0);

      await page.getByRole('tab', { name: '视图', exact: true }).click();
      await page.getByLabel('网格线', { exact: true }).check();
      await expect(page.getByText('未保存', { exact: true })).toBeVisible();
      await shot(page, info, 'UAT-DASH-006', '编辑器头部与未保存标记');
    } finally {
      await removeScratch(page, created.id);
    }
  });

  test('UAT-DASH-007 自动刷新设置', async ({ page }) => {
    await login(page, 'dash', '/dashboards');
    const created = await createScratch(
      page,
      '007',
      makePayload([{ id: 'p1', name: '页面 1', widgets: [] }], []),
    );
    try {
      await openEditor(page, created.id);
      const select = page.getByLabel('自动刷新间隔');
      await expect(select.locator('option')).toHaveText([
        '不自动刷新',
        '每 1 分钟',
        '每 5 分钟',
        '每 15 分钟',
      ]);
      await select.selectOption('5');
      await expect(select).toHaveValue('5');
      await expect
        .poll(() =>
          page.evaluate((id) => window.localStorage.getItem(`hustserver.dashboard.refresh.${id}`), created.id),
        )
        .toBe('5');

      await page.reload();
      await page.waitForLoadState('networkidle');
      await expect(page.getByLabel('自动刷新间隔')).toHaveValue('5');
    } finally {
      await removeScratch(page, created.id);
    }
  });

  test('UAT-DASH-008 保存', async ({ page }) => {
    await login(page, 'dash', '/dashboards');
    const created = await createScratch(
      page,
      '008',
      makePayload([{ id: 'p1', name: '页面 1', widgets: [barWidget('w1', '图表 A', { x: 24, y: 24, w: 560, h: 360 })] }]),
    );
    try {
      await openEditor(page, created.id);
      await page.getByRole('tab', { name: '视图', exact: true }).click();
      await page.getByLabel('网格线', { exact: true }).check();
      await expect(page.getByText('未保存', { exact: true })).toBeVisible();

      await saveEditor(page, created.id);
      await expect(page.getByText('未保存', { exact: true })).toHaveCount(0);
      await expect(page.getByText(/已保存于/)).toBeVisible();
      expect((await dashboardPayload(page, created.id)).dashboards[0].page?.gridlines).toBe(true);

      await page.reload();
      await page.waitForLoadState('networkidle');
      await expect(page.getByText('图表 A', { exact: true })).toBeVisible();
      await page.getByRole('tab', { name: '视图', exact: true }).click();
      await expect(page.getByLabel('网格线', { exact: true })).toBeChecked();

      // ⌘/Ctrl + S：解除网格线后保存
      await page.getByLabel('网格线', { exact: true }).uncheck();
      let message = '';
      page.once('dialog', async (dialog) => {
        message = dialog.message();
        await dialog.accept();
      });
      const putPromise = page.waitForResponse(
        (res) =>
          res.url().includes(`/api/dashboards/${created.id}`) && res.request().method() === 'PUT',
      );
      await page.keyboard.press('Meta+S');
      await expect.poll(() => message, { timeout: 10_000 }).toContain('保存成功');
      expect((await putPromise).status()).toBe(200);
      expect((await dashboardPayload(page, created.id)).dashboards[0].page?.gridlines).toBe(false);
    } finally {
      await removeScratch(page, created.id);
    }
  });

  test('UAT-DASH-009 未保存离开', async ({ page }) => {
    await login(page, 'dash', '/dashboards');
    const created = await createScratch(
      page,
      '009',
      makePayload([{ id: 'p1', name: '页面 1', widgets: [barWidget('w1', '图表 A', { x: 24, y: 24, w: 560, h: 360 })] }]),
    );
    try {
      await openEditor(page, created.id);
      await page.getByRole('tab', { name: '视图', exact: true }).click();
      await page.getByLabel('网格线', { exact: true }).check();

      await page.getByRole('link', { name: '返回列表', exact: true }).click();
      await expect(page.getByText('未保存的更改', { exact: true })).toBeVisible();
      await expect(page.getByText('当前更改尚未保存，离开后将丢失。是否保存？', { exact: true })).toBeVisible();
      await expect(page.getByRole('button', { name: '取消', exact: true })).toBeVisible();
      await expect(page.getByRole('button', { name: '不保存离开', exact: true })).toBeVisible();
      await expect(page.getByRole('button', { name: '保存并离开', exact: true })).toBeVisible();

      await page.getByRole('button', { name: '取消', exact: true }).click();
      await expect(page.getByText('未保存的更改', { exact: true })).toHaveCount(0);
      expect(page.url()).toContain(`/dashboards/${created.id}`);
      await expect(page.getByText('未保存', { exact: true })).toBeVisible();

      await page.getByRole('link', { name: '返回列表', exact: true }).click();
      await page.getByRole('button', { name: '不保存离开', exact: true }).click();
      await page.waitForURL(/\/dashboards$/);
      expect((await dashboardPayload(page, created.id)).dashboards[0].page?.gridlines).toBeFalsy();
    } finally {
      await removeScratch(page, created.id);
    }
  });

  test('UAT-DASH-010 数据集加载失败', async ({ page }, info) => {
    const missingModel = `uat_miss_${unique()}`;
    await login(page, 'admin', '/dashboards');
    const created = await createScratch(
      page,
      '010',
      makePayload(
        [{ id: 'p1', name: '页面 1', widgets: [barWidget('w1', '图表 A', { x: 24, y: 24, w: 560, h: 360 })] }],
        [{ id: 'ds-a', name: 'uat_loss', def: { kind: 'model', modelName: missingModel } }],
      ),
    );
    let modelCreated = false;
    try {
      await openEditor(page, created.id);
      await expect(page.getByText(/数据集「uat_loss」不可用/)).toBeVisible();
      await expect(page.getByRole('button', { name: '重试', exact: true })).toBeVisible();
      await shot(page, info, 'UAT-DASH-010', '数据集失败横幅');

      const res = await call(page, 'post', '/api/models', {
        source: 'file',
        resourcePath: seed().resourcePath,
        format: 'csv',
        modelName: missingModel,
      });
      expect(res.status, '补建缺失的模型').toBe(201);
      modelCreated = true;

      await page.getByRole('button', { name: '重试', exact: true }).click();
      await expect(page.getByText(/数据集「uat_loss」不可用/)).toHaveCount(0);
      await expect(page.getByText(/已重新取数/)).toBeVisible();
    } finally {
      if (modelCreated) {
        await call(page, 'delete', `/api/models/${encodeURIComponent(missingModel)}`);
      }
      await removeScratch(page, created.id);
    }
  });

  test('UAT-DASH-011 左侧视图切换', async ({ page }) => {
    await login(page, 'dash', '/dashboards');
    const created = await createScratch(
      page,
      '011',
      makePayload([{ id: 'p1', name: '页面 1', widgets: [barWidget('w1', '图表 A', { x: 24, y: 24, w: 560, h: 360 })] }]),
    );
    try {
      await openEditor(page, created.id);
      await expect(page.getByText('图表 A', { exact: true })).toBeVisible();
      await page.getByRole('button', { name: '数据', exact: true }).click();
      await expect(page.getByText('数据集', { exact: true })).toBeVisible();
      await expect(page.getByText('uat_sales', { exact: true }).first()).toBeVisible();
      await expect(page.getByText('40 行 · 9 列', { exact: true })).toBeVisible();

      await page.getByRole('button', { name: '仪表板', exact: true }).click();
      await expect(page.getByText('图表 A', { exact: true })).toBeVisible();
      await expect(page.getByText('40 行 · 9 列', { exact: true })).toHaveCount(0);
    } finally {
      await removeScratch(page, created.id);
    }
  });

  test('UAT-DASH-012 添加资源 CSV 数据集', async ({ page }, info) => {
    await login(page, 'dash', '/dashboards');
    const created = await createScratch(
      page,
      '012',
      makePayload([{ id: 'p1', name: '页面 1', widgets: [] }], []),
    );
    try {
      await openEditor(page, created.id);
      await page.getByRole('button', { name: '数据', exact: true }).click();
      await page.getByRole('button', { name: '添加数据集', exact: true }).first().click();
      await page.getByRole('menuitem', { name: '从资源库文件（CSV/Excel）', exact: true }).click();

      const dialog = page.getByRole('dialog');
      await expect(dialog.getByText('从资源库文件添加数据集', { exact: true })).toBeVisible();
      await dialog.getByRole('combobox').click();
      // Radix Select 的选项渲染在 body portal，不在 dialog 内
      await page.getByRole('option', { name: 'sales.csv', exact: true }).first().click();
      await dialog.getByRole('button', { name: '载入', exact: true }).click();
      await expect(dialog.getByText('共 40 行 · 9 列', { exact: true })).toBeVisible();
      await expect(dialog.getByText('Amount', { exact: true })).toBeVisible();
      await expect(dialog.getByText('number', { exact: true }).first()).toBeVisible();

      await dialog.getByRole('button', { name: '存为数据集', exact: true }).click();
      await expect(page.getByText('已添加数据集「sales.csv」')).toBeVisible();
      await expect(page.getByText('sales.csv', { exact: true }).first()).toBeVisible();
      await expect(page.getByText('40 行 · 9 列', { exact: true })).toBeVisible();
      await expect(page.getByText('CSV', { exact: true }).first()).toBeVisible();
      await shot(page, info, 'UAT-DASH-012', '资源 CSV 数据集');
    } finally {
      await removeScratch(page, created.id);
    }
  });

  test.skip('UAT-DASH-013 添加数据库表数据集（环境未提供 SQL Server 连接）', async () => {});

  test('UAT-DASH-014 添加数据模型数据集', async ({ page }) => {
    await login(page, 'dash', '/dashboards');
    const created = await createScratch(
      page,
      '014',
      makePayload([{ id: 'p1', name: '页面 1', widgets: [] }], []),
    );
    try {
      await openEditor(page, created.id);
      await page.getByRole('button', { name: '数据', exact: true }).click();
      await addModelDataset(page);
      await expect(page.getByText('已添加数据集「uat_sales」')).toBeVisible();
      await expect(page.getByText('uat_sales', { exact: true }).first()).toBeVisible();
      await expect(page.getByText('模型', { exact: true }).first()).toBeVisible();
      await expect(page.getByText('40 行 · 9 列', { exact: true })).toBeVisible();
    } finally {
      await removeScratch(page, created.id);
    }
  });

  test('UAT-DASH-015 字段格式设置', async ({ page }) => {
    await login(page, 'dash', '/dashboards');
    const created = await createScratch(page, '015', makePayload([{ id: 'p1', name: '页面 1', widgets: [] }]));
    try {
      await openEditor(page, created.id);
      await page.getByRole('button', { name: '数据', exact: true }).click();
      await page.getByRole('button', { name: '字段格式', exact: true }).click();

      const dialog = page.getByRole('dialog');
      await expect(dialog.getByText('字段格式 · uat_sales', { exact: true })).toBeVisible();
      await dialog.getByRole('button', { name: 'Amount', exact: true }).click();
      const preview = dialog.locator('.tabular-nums');
      const before = (await preview.innerText()).trim();

      await dialog.getByRole('combobox').nth(0).click();
      await page.getByRole('option', { name: '2', exact: true }).click();
      await dialog.getByRole('combobox').nth(1).click();
      await page.getByRole('option', { name: '千', exact: true }).click();
      const thousands = dialog.locator('#field-thousands');
      await expect(thousands).toHaveAttribute('aria-checked', 'false');
      await thousands.click();
      await expect(thousands).toHaveAttribute('aria-checked', 'true');

      await expect.poll(async () => (await preview.innerText()).trim()).not.toBe(before);
      await expect(dialog.getByText('已设置', { exact: true })).toBeVisible();
      await dialog.getByRole('button', { name: '完成', exact: true }).click();
      await saveEditor(page, created.id);
      const formats = (await dashboardPayload(page, created.id)).datasets[0].formats as Record<
        string,
        Record<string, unknown>
      >;
      expect(formats.Amount).toMatchObject({ decimals: 2, unit: 'thousand', thousands: true });

      // 恢复默认：移除该字段格式
      await page.getByRole('button', { name: '字段格式', exact: true }).click();
      const again = page.getByRole('dialog');
      // 字段按钮此时带「已设置」徽标（accessible name 含徽标文本），用 hasText 匹配；
      // force 跳过 fonts.ready 检查（弹窗内偶发字体挂起）
      await again
        .locator('aside button')
        .filter({ hasText: 'Amount' })
        .click({ force: true });
      await expect(again.getByText('已设置', { exact: true })).toBeVisible();
      await again.getByRole('button', { name: '恢复默认', exact: true }).click();
      await expect(again.getByText('已设置', { exact: true })).toHaveCount(0);
      await expect(again.getByRole('button', { name: '恢复默认', exact: true })).toBeDisabled();
      await again.getByRole('button', { name: '完成', exact: true }).click();
      await saveEditor(page, created.id);
      const cleared = (await dashboardPayload(page, created.id)).datasets[0].formats as Record<
        string,
        unknown
      >;
      expect(cleared?.Amount).toBeUndefined();
    } finally {
      await removeScratch(page, created.id);
    }
  });

  test('UAT-DASH-016 保存数据集', async ({ page }) => {
    await login(page, 'dash', '/dashboards');
    const created = await createScratch(
      page,
      '016',
      makePayload([{ id: 'p1', name: '页面 1', widgets: [] }], []),
    );
    try {
      await openEditor(page, created.id);
      await page.getByRole('button', { name: '数据', exact: true }).click();
      await addModelDataset(page);
      await saveEditor(page, created.id);

      const saved = await dashboardPayload(page, created.id);
      expect(saved.datasets).toHaveLength(1);
      expect(saved.datasets[0].def).toMatchObject({ kind: 'model', modelName: 'uat_sales' });

      await page.reload();
      await page.waitForLoadState('networkidle');
      await page.getByRole('button', { name: '数据', exact: true }).click();
      await expect(page.getByText('uat_sales', { exact: true }).first()).toBeVisible();
      await expect(page.getByText('40 行 · 9 列', { exact: true })).toBeVisible();
    } finally {
      await removeScratch(page, created.id);
    }
  });

  test('UAT-DASH-017 Ribbon 页签', async ({ page }) => {
    await login(page, 'dash', '/dashboards');
    const created = await createScratch(
      page,
      '017',
      makePayload([{ id: 'p1', name: '页面 1', widgets: [] }], []),
    );
    try {
      await openEditor(page, created.id);
      await expect(page.getByRole('tab', { name: '开始', exact: true })).toBeVisible();
      await expect(page.getByRole('tab', { name: '插入', exact: true })).toBeVisible();
      await expect(page.getByRole('tab', { name: '视图', exact: true })).toBeVisible();

      // 功能区内容位于 role="tabpanel" 容器内，避免与右侧视觉对象面板的同名按钮冲突
      const ribbon = page.getByRole('tabpanel');
      for (const label of ['新建图表', '演示', '页面设置', '重命名', '删除页面', '导出 PNG', '导出 PDF', '复制图像', '导出 Excel', '导出 CSV', '导入主题']) {
        await expect(ribbon.getByRole('button', { name: label, exact: true })).toBeVisible();
      }

      await page.getByRole('tab', { name: '插入', exact: true }).click();
      for (const label of ['新建视觉对象', '分解树', '文本框', '按钮', '形状', '图像']) {
        await expect(ribbon.getByRole('button', { name: label, exact: true }).first()).toBeVisible();
      }

      await page.getByRole('tab', { name: '视图', exact: true }).click();
      await expect(ribbon.getByRole('button', { name: '页面视图', exact: true })).toBeVisible();
      for (const label of ['网格线', '锁定对象', '同步切片器']) {
        await expect(page.getByLabel(label, { exact: true })).toBeVisible();
      }
      for (const label of ['筛选器', '选择', '书签']) {
        await expect(ribbon.getByRole('button', { name: label, exact: true })).toBeVisible();
      }
    } finally {
      await removeScratch(page, created.id);
    }
  });

  test('UAT-DASH-018 新建页面', async ({ page }) => {
    await login(page, 'dash', '/dashboards');
    const created = await createScratch(
      page,
      '018',
      makePayload([{ id: 'p1', name: '页面 1', widgets: [barWidget('w1', '图表 A', { x: 24, y: 24, w: 560, h: 360 })] }]),
    );
    try {
      await openEditor(page, created.id);
      await expect(page.getByText('图表 A', { exact: true })).toBeVisible();
      await page.getByRole('button', { name: '新建仪表盘', exact: true }).click();
      await expect(page.getByRole('button', { name: '仪表盘 2', exact: true })).toBeVisible();
      await expect(
        page.getByText('点击「新建图表」，或从右侧数据窗格拖入字段', { exact: true }),
      ).toBeVisible();

      await page.getByRole('button', { name: '页面 1', exact: true }).click();
      await expect(page.getByText('图表 A', { exact: true })).toBeVisible();

      await saveEditor(page, created.id);
      const saved = await dashboardPayload(page, created.id);
      expect(saved.dashboards).toHaveLength(2);
      expect(saved.dashboards[0].widgets).toHaveLength(1);
      expect(saved.dashboards[1].name).toBe('仪表盘 2');
    } finally {
      await removeScratch(page, created.id);
    }
  });

  test('UAT-DASH-019 页面重命名/删除', async ({ page }) => {
    await login(page, 'dash', '/dashboards');
    const created = await createScratch(
      page,
      '019',
      makePayload([{ id: 'p1', name: '页面 1', widgets: [barWidget('w1', '图表 A', { x: 24, y: 24, w: 560, h: 360 })] }]),
    );
    try {
      await openEditor(page, created.id);
      await page.getByRole('button', { name: '新建仪表盘', exact: true }).click();
      await expect(page.getByRole('button', { name: '仪表盘 2', exact: true })).toBeVisible();

      await page.getByRole('button', { name: '重命名', exact: true }).click();
      await expect(page.getByText('重命名仪表盘', { exact: true })).toBeVisible();
      await page.locator('#dash-name').fill('分析页');
      await clickExpectDialog(
        page,
        page.getByRole('dialog').getByRole('button', { name: '保存', exact: true }),
        'accept',
        '保存成功',
      );
      await expect(page.getByRole('button', { name: '分析页', exact: true })).toBeVisible();
      await expect(page.getByRole('button', { name: '仪表盘 2', exact: true })).toHaveCount(0);

      await page.getByRole('button', { name: '删除页面', exact: true }).click();
      await expect(page.getByRole('button', { name: '分析页', exact: true })).toHaveCount(0);
      await expect(page.getByText('图表 A', { exact: true })).toBeVisible();
      await expect(page.getByRole('button', { name: '删除页面', exact: true })).toBeDisabled();

      await saveEditor(page, created.id);
      const saved = await dashboardPayload(page, created.id);
      expect(saved.dashboards).toHaveLength(1);
      expect(saved.dashboards[0].name).toBe('页面 1');
    } finally {
      await removeScratch(page, created.id);
    }
  });

  test('UAT-DASH-020 页面设置预设尺寸', async ({ page }) => {
    await login(page, 'dash', '/dashboards');
    const created = await createScratch(
      page,
      '020',
      makePayload([{ id: 'p1', name: '页面 1', widgets: [barWidget('w1', '图表 A', { x: 24, y: 24, w: 560, h: 360 })] }]),
    );
    try {
      await openEditor(page, created.id);
      await page.getByRole('button', { name: '页面设置', exact: true }).click();
      await expect(
        page.getByRole('dialog').getByText('页面设置', { exact: true }),
      ).toBeVisible();
      await page.locator('#page-preset').click();
      await page.getByRole('option', { name: '16:9（1280 × 720）', exact: true }).click();
      await expect(page.locator('#page-w')).toHaveValue('1280');
      await expect(page.locator('#page-h')).toHaveValue('720');
      await page.getByRole('button', { name: '完成', exact: true }).click();

      expect(await page.locator('.origin-top-left').evaluate((el) => el.style.width)).toBe('1280px');
      await saveEditor(page, created.id);
      const page0 = (await dashboardPayload(page, created.id)).dashboards[0];
      expect(page0.page).toMatchObject({ width: 1280, height: 720 });
    } finally {
      await removeScratch(page, created.id);
    }
  });

  test('UAT-DASH-021 页面自定义尺寸', async ({ page }) => {
    await login(page, 'dash', '/dashboards');
    const created = await createScratch(
      page,
      '021',
      makePayload([{ id: 'p1', name: '页面 1', widgets: [] }], []),
    );
    try {
      await openEditor(page, created.id);
      await page.getByRole('button', { name: '页面设置', exact: true }).click();
      await page.locator('#page-w').fill('1000');
      await page.locator('#page-h').fill('800');
      await page.getByRole('button', { name: '完成', exact: true }).click();
      expect(await page.locator('.origin-top-left').evaluate((el) => el.style.width)).toBe('1000px');
      await saveEditor(page, created.id);
      expect((await dashboardPayload(page, created.id)).dashboards[0].page).toMatchObject({
        width: 1000,
        height: 800,
      });

      // 0 = 自适应：宽度回退到默认页面宽度
      await page.getByRole('button', { name: '页面设置', exact: true }).click();
      await page.locator('#page-w').fill('0');
      await page.locator('#page-h').fill('0');
      await page.getByRole('button', { name: '完成', exact: true }).click();
      expect(await page.locator('.origin-top-left').evaluate((el) => el.style.width)).toBe('1280px');
      await saveEditor(page, created.id);
      expect((await dashboardPayload(page, created.id)).dashboards[0].page).toMatchObject({
        width: 0,
        height: 0,
      });
    } finally {
      await removeScratch(page, created.id);
    }
  });

  test('UAT-DASH-022 页面背景与壁纸', async ({ page }) => {
    await login(page, 'dash', '/dashboards');
    const created = await createScratch(
      page,
      '022',
      makePayload([{ id: 'p1', name: '页面 1', widgets: [] }], []),
    );
    try {
      await openEditor(page, created.id);
      await page.getByRole('button', { name: '页面设置', exact: true }).click();
      await setColorInput(page, 'page-bg', '#ff0000');
      await setColorInput(page, 'page-wallpaper', '#0080ff');
      await page.locator('#page-bg-image').fill('https://example.invalid/bg.png');

      const card = page.locator('.origin-top-left');
      await expect(card).toHaveCSS('background-color', 'rgb(255, 0, 0)');
      await expect(page.locator('.vbi-scroll')).toHaveCSS('background-color', 'rgb(0, 128, 255)');
      expect(await card.evaluate((el) => el.style.backgroundImage)).toContain(
        'https://example.invalid/bg.png',
      );

      await page.getByRole('button', { name: '恢复默认壁纸', exact: true }).click();
      expect(
        await page.locator('.vbi-scroll').evaluate((el) => el.style.backgroundColor),
      ).toBe('');
      await page.getByRole('button', { name: '完成', exact: true }).click();

      await saveEditor(page, created.id);
      const page0 = (await dashboardPayload(page, created.id)).dashboards[0];
      expect(page0.page).toMatchObject({
        background: '#ff0000',
        wallpaper: '',
        backgroundImage: 'https://example.invalid/bg.png',
      });
    } finally {
      await removeScratch(page, created.id);
    }
  });

  test('UAT-DASH-023 演示模式', async ({ page }, info) => {
    await login(page, 'dash', '/dashboards');
    const created = await createScratch(
      page,
      '023',
      makePayload([
        { id: 'p1', name: '页面 1', widgets: [barWidget('w1', '图表 A', { x: 24, y: 24, w: 560, h: 360 })] },
        { id: 'p2', name: '页面 2', widgets: [] },
      ]),
    );
    try {
      await openEditor(page, created.id);
      await page.getByRole('button', { name: '演示', exact: true }).click();
      await expect(page.getByRole('button', { name: '退出演示（Esc）', exact: true })).toBeVisible();
      await expect(page.locator('.fixed.inset-0.z-50')).toBeVisible();
      await shot(page, info, 'UAT-DASH-023', '演示模式');

      await page.keyboard.press('Escape');
      await expect(page.getByRole('button', { name: '退出演示（Esc）', exact: true })).toHaveCount(0);
      await expect(page.getByRole('tab', { name: '开始', exact: true })).toBeVisible();
    } finally {
      await removeScratch(page, created.id);
    }
  });

  test('UAT-DASH-024 拖拽与缩放视觉对象', async ({ page }, info) => {
    await login(page, 'dash', '/dashboards');
    const created = await createScratch(
      page,
      '024',
      makePayload([{ id: 'p1', name: '页面 1', widgets: [barWidget('w1', '图表 A', { x: 24, y: 24, w: 560, h: 360 })] }]),
    );
    try {
      await openEditor(page, created.id);
      const widget = widgetByTitle(page, '图表 A');
      await widget.click({ position: { x: 12, y: 12 } });
      await expect(page.locator('.vbi-handle[data-dir="se"]')).toHaveCount(1);
      await expect(page.locator('[class*="ring-2"][class*="ring-[#2563eb]"]')).toHaveCount(1);

      const moved = await dragWidgetBy(page, widget, 120, 80);
      expect(moved.after.x - moved.before.x).toBeGreaterThan(80);
      expect(moved.after.y - moved.before.y).toBeGreaterThan(40);

      const handle = page.locator('.vbi-handle[data-dir="se"]');
      const hb = await handle.boundingBox();
      expect(hb, '缩放手柄可见').toBeTruthy();
      const sizeBefore = await widget.boundingBox();
      await page.mouse.move(hb!.x + hb!.width / 2, hb!.y + hb!.height / 2);
      await page.mouse.down();
      await page.mouse.move(hb!.x + hb!.width / 2 + 120, hb!.y + hb!.height / 2 + 80, { steps: 12 });
      await page.mouse.up();
      const sizeAfter = await widget.boundingBox();
      expect(sizeAfter!.width - sizeBefore!.width).toBeGreaterThan(60);
      expect(sizeAfter!.height - sizeBefore!.height).toBeGreaterThan(40);
      await shot(page, info, 'UAT-DASH-024', '拖动与缩放后');

      await saveEditor(page, created.id);
      const layout = (await dashboardPayload(page, created.id)).dashboards[0].widgets[0].layout;
      expect(layout.x).toBeGreaterThan(100);
      expect(layout.y).toBeGreaterThan(70);
      expect(layout.w).toBeGreaterThan(600);
      expect(layout.h).toBeGreaterThan(400);
    } finally {
      await removeScratch(page, created.id);
    }
  });

  test('UAT-DASH-025 网格线与锁定', async ({ page }) => {
    await login(page, 'dash', '/dashboards');
    const created = await createScratch(
      page,
      '025',
      makePayload([{ id: 'p1', name: '页面 1', widgets: [barWidget('w1', '图表 A', { x: 24, y: 24, w: 560, h: 360 })] }]),
    );
    try {
      await openEditor(page, created.id);
      await page.getByRole('tab', { name: '视图', exact: true }).click();
      const gridlines = page.getByLabel('网格线', { exact: true });
      const lock = page.getByLabel('锁定对象', { exact: true });
      await expect(gridlines).not.toBeChecked();
      await gridlines.check();
      await expect(gridlines).toBeChecked();
      const overlay = page.locator('[aria-hidden="true"][data-export-hide]');
      await expect(overlay).toHaveCount(1);
      expect(await overlay.evaluate((el) => el.style.backgroundImage)).toContain('radial-gradient');

      const widget = widgetByTitle(page, '图表 A');
      await lock.check();
      await expect(lock).toBeChecked();
      const locked = await dragWidgetBy(page, widget, 120, 80);
      expect(Math.abs(locked.after.x - locked.before.x)).toBeLessThanOrEqual(2);
      expect(Math.abs(locked.after.y - locked.before.y)).toBeLessThanOrEqual(2);

      await lock.uncheck();
      await expect(lock).not.toBeChecked();
      const unlocked = await dragWidgetBy(page, widget, 120, 80);
      expect(unlocked.after.x - unlocked.before.x).toBeGreaterThan(60);
      expect(unlocked.after.y - unlocked.before.y).toBeGreaterThan(40);
    } finally {
      await removeScratch(page, created.id);
    }
  });

  test('UAT-DASH-026 多选与对齐分布', async ({ page }) => {
    await login(page, 'dash', '/dashboards');
    const created = await createScratch(
      page,
      '026',
      makePayload([
        {
          id: 'p1',
          name: '页面 1',
          widgets: [
            barWidget('w1', '图表 A', { x: 24, y: 24, w: 300, h: 220 }),
            barWidget('w2', '图表 B', { x: 240, y: 300, w: 300, h: 220 }),
            barWidget('w3', '图表 C', { x: 700, y: 580, w: 300, h: 220 }),
          ],
        },
      ]),
    );
    try {
      await openEditor(page, created.id);
      await expect(page.getByText('图表 A', { exact: true })).toBeVisible();
      await expect(page.getByText('图表 B', { exact: true })).toBeVisible();
      await expect(page.getByText('图表 C', { exact: true })).toBeVisible();

      await widgetByTitle(page, '图表 A').click({ position: { x: 12, y: 12 } });
      await widgetByTitle(page, '图表 B').click({ position: { x: 12, y: 12 }, modifiers: ['Shift'] });
      await widgetByTitle(page, '图表 C').click({ position: { x: 12, y: 12 }, modifiers: ['Shift'] });
      await expect(page.locator('.vbi-handle[data-dir="se"]')).toHaveCount(3);

      const distribute = page.getByRole('button', { name: '水平分布', exact: true });
      const equalWidth = page.getByRole('button', { name: '等宽', exact: true });
      await expect(distribute).toBeEnabled();
      await distribute.click();
      await equalWidth.click();
      await saveEditor(page, created.id);

      let widgets = [...(await dashboardPayload(page, created.id)).dashboards[0].widgets].sort(
        (a, b) => a.layout.x - b.layout.x,
      );
      expect(widgets.map((w) => w.layout.w)).toEqual([300, 300, 300]);
      const gap1 = widgets[1].layout.x - (widgets[0].layout.x + widgets[0].layout.w);
      const gap2 = widgets[2].layout.x - (widgets[1].layout.x + widgets[1].layout.w);
      expect(gap1).toBeCloseTo(gap2, 0);

      const alignLeft = page.getByRole('button', { name: '左对齐', exact: true });
      await expect(alignLeft).toBeEnabled();
      await alignLeft.click();
      await saveEditor(page, created.id);
      widgets = (await dashboardPayload(page, created.id)).dashboards[0].widgets;
      expect(new Set(widgets.map((w) => w.layout.x)).size).toBe(1);
      expect(widgets[0].layout.x).toBe(24);
    } finally {
      await removeScratch(page, created.id);
    }
  });

  test('UAT-DASH-027 对象右键菜单', async ({ page }) => {
    await login(page, 'dash', '/dashboards');
    const created = await createScratch(
      page,
      '027',
      makePayload([{ id: 'p1', name: '页面 1', widgets: [barWidget('w1', '图表 A', { x: 24, y: 24, w: 560, h: 360 })] }]),
    );
    try {
      await openEditor(page, created.id);
      const widget = widgetByTitle(page, '图表 A');
      await widget.click({ button: 'right', position: { x: 40, y: 40 } });
      for (const label of ['进入焦点模式', '查看数据', '导出数据（CSV）', '导出数据（Excel）']) {
        await expect(page.getByRole('button', { name: label, exact: true })).toBeVisible();
      }

      await page.getByRole('button', { name: '查看数据', exact: true }).click();
      const dialog = page.getByRole('dialog');
      await expect(dialog.getByText('图表 A · 数据', { exact: true })).toBeVisible();
      await expect(dialog.getByRole('button', { name: '导出 CSV', exact: true })).toBeVisible();
      await expect(dialog.getByRole('button', { name: '导出 Excel', exact: true })).toBeVisible();
      await page.getByRole('button', { name: '关闭', exact: true }).click();
      await expect(page.getByRole('dialog')).toHaveCount(0);
    } finally {
      await removeScratch(page, created.id);
    }
  });

  test('UAT-DASH-028 只读模式', async ({ page }) => {
    const manifest = seed();
    await login(page, 'view', `/dashboards/${manifest.dashboardId}/preview`);
    await expect(page.getByText('各区域销售额', { exact: true })).toBeVisible();

    await expect(page.getByRole('tab', { name: '开始', exact: true })).toHaveCount(0);
    await expect(page.getByRole('button', { name: '保存', exact: true })).toHaveCount(0);
    await expect(page.getByRole('button', { name: '新建图表', exact: true })).toHaveCount(0);
    await expect(page.getByRole('button', { name: '数据', exact: true })).toHaveCount(0);
    await expect(page.locator('.vbi-handle')).toHaveCount(0);
    for (const label of ['复制图像', 'PNG', 'PDF', 'Excel', 'CSV']) {
      await expect(page.getByRole('button', { name: label, exact: true })).toBeVisible();
    }

    await widgetByTitle(page, '各区域销售额').click({ position: { x: 12, y: 12 } });
    await expect(page.locator('.vbi-handle')).toHaveCount(0);

    const payload = await dashboardPayload(page, manifest.dashboardId);
    expect(
      (await call(page, 'put', `/api/dashboards/${manifest.dashboardId}`, { payload })).status,
      '只读用户无权保存',
    ).toBe(403);
  });

  test('UAT-DASH-029 AI 生成入口', async ({ page }) => {
    await login(page, 'dash', '/dashboards');
    const created = await createScratch(
      page,
      '029',
      makePayload([{ id: 'p1', name: '页面 1', widgets: [] }], []),
    );
    try {
      await openEditor(page, created.id);
      await page.getByRole('button', { name: 'AI 生成', exact: true }).click();
      await expect(page.getByText('AI 生成仪表板', { exact: true })).toBeVisible();
      await expect(
        page.getByPlaceholder(
          '用销售模型做一个仪表板：按国家和日期分析销售额，给我几个关键指标和数据卡片',
          { exact: true },
        ),
      ).toBeVisible();
      await expect(page.getByRole('button', { name: '开始解析需求', exact: true })).toBeDisabled();
      await expect(page.getByRole('button', { name: '关闭', exact: true })).toBeVisible();

      await page.getByRole('button', { name: '关闭', exact: true }).click();
      await expect(page.getByText('AI 生成仪表板', { exact: true })).toHaveCount(0);
      await expect(page.getByRole('button', { name: 'AI 生成', exact: true })).toBeVisible();
    } finally {
      await removeScratch(page, created.id);
    }
  });
});
