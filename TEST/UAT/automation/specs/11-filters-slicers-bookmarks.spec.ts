import { expect, test, type Dialog, type Page } from '@playwright/test';
import { call, login, shot } from '../support/ui.js';
import { seed } from '../support/seed.js';

/**
 * 模块 11：筛选器 / 切片器 / 书签 / 选择窗格（UAT-FILT-001 ~ 027）
 *
 * 约定：
 * - 每条用例基于 seed 看板创建独立副本（GET 取 payload → POST 复制），结束时删除副本；
 * - 筛选与切片器状态通过 UI 操作后保存，再用 GET 回读 payload 核对落库结果；
 * - 页面侧断言依赖真实渲染结果（表格行、KPI 数值、切片器选项、窗格列表等）。
 */

type Json = any;

const DEFAULT_SLICER_STATE = () => ({
  selections: {} as Record<string, string[]>,
  ranges: {} as Record<string, { min?: string; max?: string }>,
  relative: { direction: 'last', count: 30, unit: 'day' },
});

/** 读取仪表板完整 payload。 */
async function getPayload(page: Page, id: string): Promise<Json> {
  const res = await call(page, 'get', `/api/dashboards/${id}`);
  expect(res.status, '读取仪表板').toBe(200);
  return res.body.payload;
}

/** 复制 seed 看板：GET 原 payload → 深拷贝并按需改写 → POST 新看板（201）。 */
async function createCopy(
  page: Page,
  tag: string,
  mutate?: (payload: Json, datasetId: string) => void,
): Promise<string> {
  const base = await getPayload(page, seed().dashboardId);
  const payload: Json = JSON.parse(JSON.stringify(base));
  const datasetId: string = payload.datasets[0].id;
  if (mutate) mutate(payload, datasetId);
  const created = await call(page, 'post', '/api/dashboards', {
    name: `UAT-${tag}-${Date.now()}`,
    payload,
  });
  expect(created.status, '复制种子看板').toBe(201);
  return created.body.id as string;
}

let widgetSeq = 0;
function nextId(prefix: string): string {
  widgetSeq += 1;
  return `${prefix}-${widgetSeq}`;
}

/** 列表 / 下拉等切片器视觉对象。 */
function makeSlicer(
  datasetId: string,
  fields: string[],
  slicer: Json = {},
  overrides: Json = {},
): Json {
  return {
    id: nextId('w-filt'),
    type: 'filter',
    title: '切片器',
    datasetId,
    encoding: { measures: [] },
    layout: { x: 24, y: 24, w: 260, h: 220 },
    filterFields: fields,
    slicer: {
      type: 'list',
      selectionMode: 'multi',
      showSelectAll: true,
      searchable: true,
      showHeader: true,
      horizontal: false,
      showBorder: true,
      accentColor: '#2563eb',
      backgroundColor: '#ffffff',
      fontColor: '#201f1e',
      fontSize: 12,
      state: DEFAULT_SLICER_STATE(),
      ...slicer,
    },
    ...overrides,
  };
}

/** 表格视觉对象：维度 × 求和(Amount)。 */
function makeTable(
  datasetId: string,
  title: string,
  dimension: string,
  overrides: Json = {},
): Json {
  return {
    id: nextId('w-filt'),
    type: 'table',
    title,
    datasetId,
    encoding: { dimension, measures: [{ field: 'Amount', agg: 'sum' }] },
    layout: { x: 24, y: 24, w: 420, h: 320 },
    ...overrides,
  };
}

/** KPI 视觉对象：行数（count(Amount)）。 */
function makeKpi(datasetId: string, overrides: Json = {}): Json {
  return {
    id: nextId('w-filt'),
    type: 'kpi',
    title: '行数',
    datasetId,
    encoding: { measures: [{ field: 'Amount', agg: 'count' }] },
    layout: { x: 320, y: 24, w: 300, h: 160 },
    ...overrides,
  };
}

/** 筛选器条件卡片。 */
function makeCond(
  datasetId: string,
  field: string,
  patch: Json = {},
): Json {
  return { id: nextId('cond'), datasetId, field, values: [], ...patch };
}

async function openEditor(page: Page, id: string): Promise<void> {
  await page.goto(`/dashboards/${id}`);
  await page.waitForLoadState('networkidle');
}

async function openPreview(page: Page, id: string): Promise<void> {
  await page.goto(`/dashboards/${id}/preview`);
  await page.waitForLoadState('networkidle');
}

/** 点击「保存」并等待 PUT 完成（接受原生弹窗）。 */
async function saveViaUi(page: Page, id: string): Promise<void> {
  const accept = (dialog: Dialog) => void dialog.accept();
  page.on('dialog', accept);
  try {
    const put = page.waitForResponse(
      (res) => res.url().includes(`/api/dashboards/${id}`) && res.request().method() === 'PUT',
    );
    await page.getByRole('button', { name: '保存', exact: true }).click();
    expect((await put).status(), '保存接口返回 200').toBe(200);
  } finally {
    page.off('dialog', accept);
  }
}

/** 视觉对象容器（标题所在容器），用于限定文本断言范围。 */
function widgetCard(page: Page, title: string) {
  return page.getByText(title, { exact: true }).first().locator('xpath=..');
}

/** 画布上的视觉对象外层容器（选择窗格使用）。 */
function canvasWidget(page: Page, title: string) {
  return page.locator('div.group.absolute').filter({ hasText: title }).first();
}

/** 通过切片器标题选中切片器（标题 span 的 title 为 headerText / 字段名）。 */
async function selectSlicer(page: Page, header: string): Promise<void> {
  await page.getByTitle(header, { exact: true }).first().click();
}

/** 右侧可视化窗格中切片器的「筛选字段」拖放区。 */
function filterWell(page: Page) {
  return page
    .getByText('筛选字段', { exact: true })
    .locator('xpath=..')
    .locator('div.border-dashed')
    .first();
}

/** 以原生 DragEvent 模拟字段拖放（Playwright 无法携带 HTML5 dataTransfer）。 */
async function dropFieldIntoWell(page: Page, field: string): Promise<void> {
  const well = filterWell(page);
  await well.evaluate((el, name) => {
    const dt = new DataTransfer();
    dt.setData('application/x-bi-field', name);
    el.dispatchEvent(new DragEvent('dragover', { bubbles: true, dataTransfer: dt }));
    el.dispatchEvent(new DragEvent('drop', { bubbles: true, dataTransfer: dt }));
  }, field);
}

/** 打开「视图 → 筛选器」窗格。 */
async function openFiltersPane(page: Page): Promise<void> {
  await page.getByRole('tab', { name: '视图', exact: true }).click();
  await page.getByRole('button', { name: '筛选器', exact: true }).click();
}

function filtersPane(page: Page) {
  // 右侧面板外层还有一个包裹所有窗格的总 <aside>，.first() 会命中外层容器；
  // 从筛选器窗格专属按钮向上取最近的 aside，保证定位到窗格自身
  return page.locator('button[aria-label="关闭筛选器窗格"]').locator('xpath=ancestor::aside[1]');
}

/** 打开「视图 → 书签」窗格。 */
async function openBookmarksPane(page: Page): Promise<void> {
  await page.getByRole('tab', { name: '视图', exact: true }).click();
  await page.getByRole('button', { name: '书签', exact: true }).click();
}

function bookmarksPane(page: Page) {
  // 从书签窗格专属按钮向上取最近的 aside（外层总 <aside> 会包含其他窗格的按钮/输入框）
  return page
    .locator('button[title="添加书签（捕获当前页面状态）"]')
    .locator('xpath=ancestor::aside[1]');
}

/** 打开「视图 → 选择」窗格。 */
async function openSelectionPane(page: Page): Promise<void> {
  await page.getByRole('tab', { name: '视图', exact: true }).click();
  await page.getByRole('button', { name: '选择', exact: true }).click();
}

function selectionPane(page: Page) {
  // 图层模式的「置于顶层」与 Tab 模式的「上移 Tab 顺序」仅选择窗格才有；
  // 从该按钮向上取最近的 aside，避免命中外层总容器（其内含数据窗格字段列表）
  return page
    .locator('button[title="置于顶层"], button[title="上移 Tab 顺序"]')
    .first()
    .locator('xpath=ancestor::aside[1]');
}

/** 选择窗格「图层」列表的显示顺序（顶部为最前层）。 */
async function layerOrder(page: Page): Promise<string[]> {
  return (await selectionPane(page).locator('span.truncate').allTextContents()).map((s) => s.trim());
}

/** 选择窗格中点击某个对象行。 */
async function selectLayerRow(page: Page, title: string): Promise<void> {
  await selectionPane(page).getByText(title, { exact: true }).click();
}

/** 以程序方式写入颜色输入框并触发 React onChange（须用原生 setter，避免 value tracker 去重）。 */
async function setColorInput(page: Page, id: string, value: string): Promise<void> {
  await page.locator(`#${id}`).evaluate((el, next) => {
    const input = el as HTMLInputElement;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    setter?.call(input, next);
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  }, value);
}

/** 选择 Radix Select（按控件 id）的选项。 */
async function selectOptionById(page: Page, id: string, option: string): Promise<void> {
  await page.locator(`#${id}`).click();
  await page.getByRole('option', { name: option, exact: true }).click();
}

test.describe('11 筛选器 / 切片器 / 书签 / 选择窗格', () => {
  test.describe.configure({ timeout: 90_000 });
  let createdId: string | null = null;

  test.beforeEach(async ({ page }) => {
    createdId = null;
    await login(page, 'dash', '/dashboards');
  });

  test.afterEach(async ({ page }) => {
    if (createdId) {
      await call(page, 'delete', `/api/dashboards/${createdId}`);
      createdId = null;
    }
  });

  test('UAT-FILT-001 插入切片器', async ({ page }, info) => {
    const id = await createCopy(page, 'FILT-001', (payload) => {
      payload.dashboards[0].widgets = [];
    });
    createdId = id;
    await openEditor(page, id);

    await page.getByRole('button', { name: '切片器', exact: true }).click();
    await expect(page.getByText('已新建切片器，可在右侧「字段」中拖入数据列')).toBeVisible();
    await expect(page.getByText('把数据列拖入右侧「字段」区', { exact: true })).toBeVisible();
    await expect(page.getByText('筛选字段', { exact: true })).toBeVisible();
    await expect(
      page.getByText('将字段拖到此处，或点击数据窗格中的字段添加', { exact: true }),
    ).toBeVisible();
    await shot(page, info, 'UAT-FILT-001', '插入切片器');

    await saveViaUi(page, id);
    const widget = (await getPayload(page, id)).dashboards[0].widgets[0];
    expect(widget.type).toBe('filter');
    expect(widget.filterFields).toEqual([]);
    expect(widget.slicer.type).toBe('list');
    expect(widget.slicer.selectionMode).toBe('multi');
    expect(widget.slicer.showSelectAll).toBe(true);
    expect(widget.slicer.searchable).toBe(true);
  });

  test('UAT-FILT-002 列表切片器', async ({ page }, info) => {
    const id = await createCopy(page, 'FILT-002', (payload, dsId) => {
      payload.dashboards[0].widgets = [
        makeSlicer(dsId, ['Region'], { state: DEFAULT_SLICER_STATE() }),
        makeKpi(dsId),
      ];
    });
    createdId = id;
    await openEditor(page, id);

    const item = page.getByRole('button', { name: '华东', exact: true });
    await item.click();
    await expect(widgetCard(page, '行数').getByText('10', { exact: true })).toBeVisible();
    // 选中项以强调色勾选，并出现清除按钮
    await expect(item.locator('span').first()).toHaveCSS('border-color', 'rgb(37, 99, 235)');
    await expect(page.getByRole('button', { name: '清除筛选', exact: true })).toBeVisible();
    await shot(page, info, 'UAT-FILT-002', '列表切片器选中华东');

    await saveViaUi(page, id);
    const slicer = (await getPayload(page, id)).dashboards[0].widgets[0];
    expect(slicer.slicer.state.selections.Region).toEqual(['华东']);
  });

  test('UAT-FILT-003 下拉切片器', async ({ page }) => {
    const id = await createCopy(page, 'FILT-003', (payload, dsId) => {
      payload.dashboards[0].widgets = [
        makeSlicer(dsId, ['Region'], { type: 'dropdown', state: DEFAULT_SLICER_STATE() }),
        makeKpi(dsId),
      ];
    });
    createdId = id;
    await openEditor(page, id);

    await page.getByTitle('全部', { exact: true }).click();
    const popover = page.locator('[data-slicer-popover]');
    await expect(popover).toBeVisible();
    for (const value of ['华东', '华北', '华南', '西南']) {
      await expect(popover.getByRole('button', { name: value, exact: true })).toBeVisible();
    }
    await popover.getByRole('button', { name: '华东', exact: true }).click();
    await expect(page.getByTitle('华东', { exact: true }).first()).toBeVisible();
    await expect(widgetCard(page, '行数').getByText('10', { exact: true })).toBeVisible();

    await saveViaUi(page, id);
    const slicer = (await getPayload(page, id)).dashboards[0].widgets[0];
    expect(slicer.slicer.type).toBe('dropdown');
    expect(slicer.slicer.state.selections.Region).toEqual(['华东']);
  });

  test('UAT-FILT-004 介于切片器', async ({ page }) => {
    const id = await createCopy(page, 'FILT-004', (payload, dsId) => {
      payload.dashboards[0].widgets = [
        makeSlicer(dsId, ['OrderDate'], { type: 'between', searchable: false, showSelectAll: false }),
        makeKpi(dsId),
      ];
    });
    createdId = id;
    await openEditor(page, id);

    await page.getByLabel('起始日期', { exact: true }).fill('2024-01-01');
    await page.getByLabel('结束日期', { exact: true }).fill('2024-03-31');
    // 夹具中 Q1（2024-01-01 ~ 03-31）共 8 行
    await expect(widgetCard(page, '行数').getByText('8', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: '清除筛选', exact: true })).toBeVisible();

    await saveViaUi(page, id);
    const slicer = (await getPayload(page, id)).dashboards[0].widgets[0];
    expect(slicer.slicer.type).toBe('between');
    expect(slicer.slicer.state.ranges.OrderDate).toEqual({
      min: '2024-01-01',
      max: '2024-03-31',
    });
  });

  test('UAT-FILT-005 之前/之后切片器', async ({ page }) => {
    const id = await createCopy(page, 'FILT-005', (payload, dsId) => {
      payload.dashboards = [
        {
          id: 'page-before',
          name: '之前页',
          widgets: [
            makeSlicer(dsId, ['OrderDate'], { type: 'before', searchable: false, showSelectAll: false }),
            makeKpi(dsId),
          ],
        },
        {
          id: 'page-after',
          name: '之后页',
          widgets: [
            makeSlicer(dsId, ['OrderDate'], { type: 'after', searchable: false, showSelectAll: false }),
            makeKpi(dsId),
          ],
        },
      ];
      payload.activeId = 'page-before';
    });
    createdId = id;
    await openEditor(page, id);

    // 之前：仅保留 2024-02-01 之前的两行
    await page.getByLabel('结束日期', { exact: true }).fill('2024-02-01');
    await expect(widgetCard(page, '行数').getByText('2', { exact: true })).toBeVisible();

    await page.getByRole('button', { name: '之后页', exact: true }).click();
    await page.getByLabel('起始日期', { exact: true }).fill('2024-12-01');
    await expect(widgetCard(page, '行数').getByText('5', { exact: true })).toBeVisible();

    await saveViaUi(page, id);
    const pages = (await getPayload(page, id)).dashboards;
    expect(pages[0].widgets[0].slicer.type).toBe('before');
    expect(pages[0].widgets[0].slicer.state.ranges.OrderDate).toEqual({ max: '2024-02-01' });
    expect(pages[1].widgets[0].slicer.type).toBe('after');
    expect(pages[1].widgets[0].slicer.state.ranges.OrderDate).toEqual({ min: '2024-12-01' });
  });

  test('UAT-FILT-006 相对日期切片器', async ({ page }) => {
    const id = await createCopy(page, 'FILT-006', (payload, dsId) => {
      payload.dashboards[0].widgets = [
        makeSlicer(dsId, ['OrderDate'], {
          type: 'relativeDate',
          state: {
            ...DEFAULT_SLICER_STATE(),
            relative: { direction: 'last', count: 30, unit: 'day' },
          },
        }),
        makeKpi(dsId),
      ];
    });
    createdId = id;
    await openEditor(page, id);

    // 最近 30 天不覆盖 2024 年数据 → 无数据
    await expect(widgetCard(page, '行数').getByText('无数据', { exact: true })).toBeVisible();
    await expect(page.getByText('全部日期（不筛选）', { exact: true })).toHaveCount(0);

    await page.getByLabel('启用相对日期筛选', { exact: true }).uncheck();
    await expect(page.getByText('全部日期（不筛选）', { exact: true })).toBeVisible();
    await expect(widgetCard(page, '行数').getByText('40', { exact: true })).toBeVisible();

    await saveViaUi(page, id);
    const slicer = (await getPayload(page, id)).dashboards[0].widgets[0];
    expect(slicer.slicer.state.relative.enabled).toBe(false);
  });

  test('UAT-FILT-007 日期字段默认类型', async ({ page }) => {
    const id = await createCopy(page, 'FILT-007', (payload) => {
      payload.dashboards[0].widgets = [];
    });
    createdId = id;
    await openEditor(page, id);

    await page.getByRole('button', { name: '切片器', exact: true }).click();
    await dropFieldIntoWell(page, 'OrderDate');

    // 拖入日期列后自动落为「介于」，显示起止日期输入而非长列表
    await expect(page.getByLabel('起始日期', { exact: true })).toBeVisible();
    await expect(page.getByLabel('结束日期', { exact: true })).toBeVisible();
    await expect(page.getByLabel('搜索切片器值', { exact: true })).toHaveCount(0);

    await selectSlicer(page, 'OrderDate');
    await page.getByRole('button', { name: '设置视觉对象格式', exact: true }).click();
    await expect(page.locator('#slicer-type')).toContainText('介于');

    await saveViaUi(page, id);
    const slicer = (await getPayload(page, id)).dashboards[0].widgets[0];
    expect(slicer.filterFields).toEqual(['OrderDate']);
    expect(slicer.slicer.type).toBe('between');
    expect(slicer.slicer.searchable).toBe(false);
  });

  test('UAT-FILT-008 层次结构切片器', async ({ page }) => {
    const id = await createCopy(page, 'FILT-008', (payload, dsId) => {
      payload.dashboards[0].widgets = [makeKpi(dsId)];
    });
    createdId = id;
    await openEditor(page, id);

    await page.getByRole('button', { name: '切片器', exact: true }).click();
    await dropFieldIntoWell(page, 'Region');
    await expect(page.getByText('Region', { exact: true }).first()).toBeVisible();

    // 拖入第二个字段 → 自动切换为层次结构
    await dropFieldIntoWell(page, 'Product');
    await expect(page.getByTitle('Region / Product', { exact: true })).toBeVisible();
    await selectSlicer(page, 'Region / Product');
    await page.getByRole('button', { name: '设置视觉对象格式', exact: true }).click();
    await expect(page.locator('#slicer-type')).toContainText('层次结构');

    // 逐层展开：华东 → 办公类商品
    await page.getByRole('button', { name: '展开', exact: true }).first().click();
    await expect(page.getByRole('button', { name: 'A4 纸', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'A4 纸', exact: true }).click();
    await expect(widgetCard(page, '行数').getByText('9', { exact: true })).toBeVisible();

    // 移除到只剩一个字段 → 回落为列表（筛选项在「生成视觉对象」页签下）
    await page.getByRole('button', { name: '生成视觉对象', exact: true }).click();
    const chip = filterWell(page).locator('div.bg-secondary').filter({ hasText: 'Product' });
    await chip.getByRole('button', { name: '移除筛选字段', exact: true }).click();
    await expect(page.getByTitle('Region', { exact: true }).first()).toBeVisible();
    await page.getByRole('button', { name: '设置视觉对象格式', exact: true }).click();
    await expect(page.locator('#slicer-type')).toContainText('列表');
    await page.getByRole('button', { name: '生成视觉对象', exact: true }).click();
    await expect(page.getByLabel('搜索切片器值', { exact: true })).toBeVisible();

    await saveViaUi(page, id);
    const widgets = (await getPayload(page, id)).dashboards[0].widgets;
    const slicer = widgets.find((w: Json) => w.type === 'filter');
    expect(slicer?.filterFields).toEqual(['Region']);
    expect(slicer?.slicer.type).toBe('list');
  });

  test('UAT-FILT-009 单/多选与全选', async ({ page }) => {
    const id = await createCopy(page, 'FILT-009', (payload, dsId) => {
      payload.dashboards[0].widgets = [
        makeSlicer(dsId, ['Region'], { state: DEFAULT_SLICER_STATE() }),
        makeKpi(dsId),
        makeTable(dsId, '区域表', 'Region', { layout: { x: 24, y: 280, w: 420, h: 320 } }),
      ];
    });
    createdId = id;
    await openEditor(page, id);

    // 多选：普通点击替换，⌘/Ctrl 追加
    await page.getByRole('button', { name: '华东', exact: true }).click();
    await expect(widgetCard(page, '行数').getByText('10', { exact: true })).toBeVisible();
    // macOS 上 Ctrl+Click 等价右键，追加选择需用 Meta
    await page
      .getByRole('button', { name: '华北', exact: true })
      .click({ modifiers: [process.platform === 'darwin' ? 'Meta' : 'Control'] });
    await expect(widgetCard(page, '行数').getByText('20', { exact: true })).toBeVisible();
    const table = widgetCard(page, '区域表');
    await expect(table.getByText('华东', { exact: true })).toBeVisible();
    await expect(table.getByText('华北', { exact: true })).toBeVisible();

    // 全选恢复全部
    await page.getByRole('button', { name: '全选', exact: true }).click();
    await expect(widgetCard(page, '行数').getByText('40', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: '清除筛选', exact: true })).toHaveCount(0);

    // 取消部分选项：多选语义为点击=替换、⌘/Ctrl=叠加/移除；
    // 先叠加华北+华东，再 ⌘ 取消华北，观察筛选随选择变化
    const mod = process.platform === 'darwin' ? 'Meta' : 'Control';
    await page.getByRole('button', { name: '华北', exact: true }).click({ modifiers: [mod] });
    await expect(widgetCard(page, '行数').getByText('10', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: '华东', exact: true }).click({ modifiers: [mod] });
    await expect(widgetCard(page, '行数').getByText('20', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: '华北', exact: true }).click({ modifiers: [mod] });
    await expect(widgetCard(page, '行数').getByText('10', { exact: true })).toBeVisible();

    // 切换单选后点击华北 → 仅保留华北
    await selectSlicer(page, 'Region');
    await page.getByRole('button', { name: '设置视觉对象格式', exact: true }).click();
    await selectOptionById(page, 'slicer-mode', '单选');
    await page.getByRole('button', { name: '华北', exact: true }).click();
    await expect(widgetCard(page, '行数').getByText('10', { exact: true })).toBeVisible();
    await expect(table.getByText('华北', { exact: true })).toBeVisible();
    await expect(table.getByText('华东', { exact: true })).toHaveCount(0);

    await saveViaUi(page, id);
    const slicer = (await getPayload(page, id)).dashboards[0].widgets[0];
    expect(slicer.slicer.selectionMode).toBe('single');
    expect(slicer.slicer.state.selections.Region).toEqual(['华北']);
  });

  test('UAT-FILT-010 切片器搜索', async ({ page }) => {
    const id = await createCopy(page, 'FILT-010', (payload, dsId) => {
      payload.dashboards[0].widgets = [
        makeSlicer(dsId, ['Product'], { state: DEFAULT_SLICER_STATE() }),
        makeKpi(dsId),
        makeTable(dsId, '商品表', 'Product', { layout: { x: 24, y: 280, w: 420, h: 320 } }),
      ];
    });
    createdId = id;
    await openEditor(page, id);

    const search = page.getByLabel('搜索切片器值', { exact: true });
    await search.fill('A4');
    await expect(page.getByRole('button', { name: 'A4 纸', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: '鼠标', exact: true })).toHaveCount(0);

    await search.fill('');
    await expect(page.getByRole('button', { name: '鼠标', exact: true })).toBeVisible();

    await search.fill('A4');
    await page.getByRole('button', { name: 'A4 纸', exact: true }).click();
    await expect(widgetCard(page, '行数').getByText('9', { exact: true })).toBeVisible();
    await expect(widgetCard(page, '商品表').getByText('鼠标', { exact: true })).toHaveCount(0);
  });

  test('UAT-FILT-011 清除选择', async ({ page }) => {
    const id = await createCopy(page, 'FILT-011', (payload, dsId) => {
      payload.dashboards[0].widgets = [
        makeSlicer(dsId, ['Region'], { state: DEFAULT_SLICER_STATE() }),
        makeKpi(dsId),
        makeTable(dsId, '区域表', 'Region', { layout: { x: 24, y: 280, w: 420, h: 320 } }),
      ];
    });
    createdId = id;
    await openEditor(page, id);

    await page.getByRole('button', { name: '华东', exact: true }).click();
    await expect(widgetCard(page, '行数').getByText('10', { exact: true })).toBeVisible();
    // 卡片右上角悬浮工具条（含删除按钮）覆盖了筛选条上的清除按钮，指针点击会被拦截；
    // 用 dispatchEvent 直接触发按钮 onClick，验证清除逻辑本身
    await page.getByRole('button', { name: '清除筛选', exact: true }).dispatchEvent('click');
    await expect(widgetCard(page, '行数').getByText('40', { exact: true })).toBeVisible();
    await expect(widgetCard(page, '区域表').getByText('华北', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: '清除筛选', exact: true })).toHaveCount(0);

    await saveViaUi(page, id);
    const slicer = (await getPayload(page, id)).dashboards[0].widgets[0];
    expect(slicer.slicer.state.selections).toEqual({});
  });

  test('UAT-FILT-012 外观配置', async ({ page }) => {
    const id = await createCopy(page, 'FILT-012', (payload, dsId) => {
      payload.dashboards[0].widgets = [
        makeSlicer(dsId, ['Region'], { state: DEFAULT_SLICER_STATE() }),
        makeKpi(dsId),
      ];
    });
    createdId = id;
    await openEditor(page, id);

    await selectSlicer(page, 'Region');
    await page.getByRole('button', { name: '设置视觉对象格式', exact: true }).click();

    await page.getByLabel('显示「全选」', { exact: true }).click();
    await expect(page.getByRole('button', { name: '全选', exact: true })).toHaveCount(0);
    await page.getByLabel('显示搜索框', { exact: true }).click();
    await expect(page.getByLabel('搜索切片器值', { exact: true })).toHaveCount(0);
    await page.getByLabel('水平排列', { exact: true }).click();

    await setColorInput(page, 'slicer-accent', '#16a34a');
    await setColorInput(page, 'slicer-bg', '#fef3c7');
    // 选中后复选框边框才使用强调色
    await page.getByRole('button', { name: '华东', exact: true }).click();
    await expect(
      page.getByRole('button', { name: '华东', exact: true }).locator('span').first(),
    ).toHaveCSS('border-color', 'rgb(22, 163, 74)');

    await saveViaUi(page, id);
    const slicer = (await getPayload(page, id)).dashboards[0].widgets[0].slicer;
    expect(slicer.showSelectAll).toBe(false);
    expect(slicer.searchable).toBe(false);
    expect(slicer.horizontal).toBe(true);
    expect(slicer.accentColor).toBe('#16a34a');
    expect(slicer.backgroundColor).toBe('#fef3c7');
  });

  test('UAT-FILT-013 切片器持久化', async ({ page }) => {
    const id = await createCopy(page, 'FILT-013', (payload, dsId) => {
      payload.dashboards[0].widgets = [
        makeSlicer(dsId, ['Region'], { state: DEFAULT_SLICER_STATE() }),
        makeKpi(dsId),
      ];
    });
    createdId = id;
    await openEditor(page, id);

    await page.getByRole('button', { name: '华东', exact: true }).click();
    await expect(widgetCard(page, '行数').getByText('10', { exact: true })).toBeVisible();
    await saveViaUi(page, id);

    const stored = (await getPayload(page, id)).dashboards[0].widgets[0].slicer;
    expect(stored.type).toBe('list');
    expect(stored.state.selections.Region).toEqual(['华东']);

    // 刷新后类型、配置与当前选择均从落库数据恢复
    await page.reload();
    await page.waitForLoadState('networkidle');
    await expect(page.getByTitle('Region', { exact: true })).toBeVisible();
    await expect(widgetCard(page, '行数').getByText('10', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: '清除筛选', exact: true })).toBeVisible();
  });

  test('UAT-FILT-014 三个作用域', async ({ page }, info) => {
    const id = await createCopy(page, 'FILT-014', (payload, dsId) => {
      payload.filters = [makeCond(dsId, 'Region', { values: ['华东'] })];
      payload.dashboards = [
        {
          id: 'page-a',
          name: 'A 页',
          filters: [makeCond(dsId, 'Category', { values: ['办公', '数码'] })],
          widgets: [
            makeTable(dsId, 'A区域表', 'Region', {
              layout: { x: 24, y: 24, w: 300, h: 260 },
            }),
            makeTable(dsId, 'A类别表', 'Category', {
              layout: { x: 340, y: 24, w: 300, h: 260 },
            }),
            makeTable(dsId, 'A商品表', 'Product', {
              layout: { x: 24, y: 300, w: 300, h: 260 },
              filters: [makeCond(dsId, 'Product', { values: ['A4 纸'] })],
            }),
            makeTable(dsId, 'A商品对比表', 'Product', {
              layout: { x: 340, y: 300, w: 300, h: 260 },
            }),
          ],
        },
        {
          id: 'page-b',
          name: 'B 页',
          widgets: [
            makeTable(dsId, 'B区域表', 'Region', {
              layout: { x: 24, y: 24, w: 340, h: 300 },
            }),
            makeTable(dsId, 'B类别表', 'Category', {
              layout: { x: 380, y: 24, w: 340, h: 300 },
            }),
          ],
        },
      ];
      payload.activeId = 'page-a';
    });
    createdId = id;
    await openEditor(page, id);

    // 报表级（Region 华东）：A 页两个表格均只剩华东
    const aRegion = widgetCard(page, 'A区域表');
    await expect(aRegion.getByText('华东', { exact: true })).toBeVisible();
    await expect(aRegion.getByText('华北', { exact: true })).toHaveCount(0);

    // 页级（Category 办公 / 数码）：A 页类别表不再出现家具
    const aCategory = widgetCard(page, 'A类别表');
    await expect(aCategory.getByText('办公', { exact: true })).toBeVisible();
    await expect(aCategory.getByText('数码', { exact: true })).toBeVisible();
    await expect(aCategory.getByText('家具', { exact: true })).toHaveCount(0);

    // 视觉对象级（Product A4 纸）：仅 A商品表受影响，对比表仍保留其它商品
    const aProduct = widgetCard(page, 'A商品表');
    await expect(aProduct.getByText('A4 纸', { exact: true })).toBeVisible();
    await expect(aProduct.getByText('鼠标', { exact: true })).toHaveCount(0);
    const aCompare = widgetCard(page, 'A商品对比表');
    await expect(aCompare.getByText('A4 纸', { exact: true })).toBeVisible();
    await expect(aCompare.getByText('鼠标', { exact: true })).toBeVisible();
    await expect(aCompare.getByText('笔记本', { exact: true })).toBeVisible();

    // B 页仅受报表级筛选影响：类别仍包含家具 / 数码
    await page.getByRole('button', { name: 'B 页', exact: true }).click();
    const bRegion = widgetCard(page, 'B区域表');
    await expect(bRegion.getByText('华东', { exact: true })).toBeVisible();
    await expect(bRegion.getByText('华北', { exact: true })).toHaveCount(0);
    const bCategory = widgetCard(page, 'B类别表');
    for (const label of ['办公', '家具', '数码']) {
      await expect(bCategory.getByText(label, { exact: true })).toBeVisible();
    }
    await shot(page, info, 'UAT-FILT-014', '三个筛选作用域');

    const stored = await getPayload(page, id);
    expect(stored.filters[0]).toMatchObject({ field: 'Region', values: ['华东'] });
    expect(stored.dashboards[0].filters[0]).toMatchObject({ field: 'Category', values: ['办公', '数码'] });
    expect(stored.dashboards[0].widgets[2].filters[0]).toMatchObject({
      field: 'Product',
      values: ['A4 纸'],
    });
    expect(stored.dashboards[1].filters).toBeUndefined();
  });

  test('UAT-FILT-015 基本/区间筛选', async ({ page }) => {
    const id = await createCopy(page, 'FILT-015', (payload, dsId) => {
      payload.dashboards[0].widgets = [makeKpi(dsId, { layout: { x: 24, y: 24, w: 320, h: 160 } })];
      payload.dashboards[0].filters = [
        makeCond(dsId, 'Amount', { mode: 'basic', values: ['1299', '2598'] }),
      ];
    });
    createdId = id;
    await openEditor(page, id);

    // 基本筛选：仅保留金额为 1299 / 2598 的 6 行
    await expect(widgetCard(page, '行数').getByText('6', { exact: true })).toBeVisible();

    await openFiltersPane(page);
    const card = filtersPane(page).locator('span[title="Amount"]').first().locator('xpath=../..');
    await card.getByLabel('筛选方式').selectOption('range');
    await card.getByPlaceholder('最小值').fill('1000');
    await card.getByPlaceholder('最大值').fill('5000');

    // 区间边界包含：1000 ≤ Amount ≤ 5000 共 18 行
    await expect(widgetCard(page, '行数').getByText('18', { exact: true })).toBeVisible();

    await saveViaUi(page, id);
    const stored = (await getPayload(page, id)).dashboards[0].filters[0];
    expect(stored.mode).toBe('range');
    expect(stored.min).toBe('1000');
    expect(stored.max).toBe('5000');
  });

  test('UAT-FILT-016 前 N 筛选', async ({ page }) => {
    const id = await createCopy(page, 'FILT-016', (payload, dsId) => {
      payload.dashboards[0].widgets = [
        makeTable(dsId, '商品表', 'Product', { layout: { x: 24, y: 24, w: 480, h: 400 } }),
      ];
      payload.dashboards[0].filters = [makeCond(dsId, 'Product', { values: [] })];
    });
    createdId = id;
    await openEditor(page, id);

    await openFiltersPane(page);
    const card = filtersPane(page).locator('span[title="Product"]').first().locator('xpath=../..');
    await card.getByLabel('筛选方式').selectOption('topN');
    await card.locator('input[type="number"]').fill('3');

    // 按行数取前 3：A4 纸 / 鼠标 / 办公椅
    const table = widgetCard(page, '商品表');
    await expect(table.locator('tbody tr')).toHaveCount(3);
    for (const label of ['A4 纸', '鼠标', '办公椅']) {
      await expect(table.getByText(label, { exact: true })).toBeVisible();
    }
    await expect(table.getByText('笔记本', { exact: true })).toHaveCount(0);

    await saveViaUi(page, id);
    const stored = (await getPayload(page, id)).dashboards[0].filters[0];
    expect(stored.mode).toBe('topN');
    expect(stored.n).toBe(3);
  });

  test('UAT-FILT-017 锁定与隐藏', async ({ page }) => {
    const id = await createCopy(page, 'FILT-017', (payload, dsId) => {
      payload.dashboards[0].widgets = [
        makeKpi(dsId),
        makeTable(dsId, '区域表', 'Region', { layout: { x: 24, y: 280, w: 420, h: 320 } }),
      ];
      payload.dashboards[0].filters = [
        makeCond(dsId, 'Region', { values: ['华东'], locked: true, hidden: true }),
      ];
    });
    createdId = id;
    await openEditor(page, id);

    // 隐藏的筛选器仍生效，但默认不在窗格中展示
    await expect(widgetCard(page, '行数').getByText('10', { exact: true })).toBeVisible();
    await openFiltersPane(page);
    await expect(filtersPane(page).locator('span[title="Region"]')).toHaveCount(0);

    await page.getByRole('button', { name: '显示已隐藏的筛选器', exact: true }).click();
    // 本用例仅一个筛选器，直接在窗格内断言（避免卡片容器层级定位的脆弱性）
    await expect(filtersPane(page).locator('span[title="Region"]').first()).toBeVisible();
    await expect(filtersPane(page).getByLabel('筛选方式')).toBeDisabled();
    // 锁定态下按钮名切换为「解锁筛选器」，aria-pressed 表达锁定状态
    await expect(filtersPane(page).getByRole('button', { name: '解锁筛选器', exact: true })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await expect(
      filtersPane(page).getByRole('button', { name: '移除Region筛选器', exact: true }),
    ).toBeDisabled();
    await expect(filtersPane(page).getByRole('button', { name: '清除Region的筛选', exact: true })).toHaveCount(0);

    await saveViaUi(page, id);
    const stored = (await getPayload(page, id)).dashboards[0].filters[0];
    expect(stored.locked).toBe(true);
    expect(stored.hidden).toBe(true);
    expect(stored.values).toEqual(['华东']);
  });

  test('UAT-FILT-018 清除全部', async ({ page }) => {
    const id = await createCopy(page, 'FILT-018', (payload, dsId) => {
      payload.dashboards[0].widgets = [makeKpi(dsId)];
      payload.dashboards[0].filters = [
        makeCond(dsId, 'Region', { values: ['华东'] }),
        makeCond(dsId, 'Product', { values: ['A4 纸'] }),
      ];
    });
    createdId = id;
    await openEditor(page, id);

    // 华东 + A4 纸 = 3 行
    await expect(widgetCard(page, '行数').getByText('3', { exact: true })).toBeVisible();
    await openFiltersPane(page);
    await page.getByRole('button', { name: '清除所有筛选器', exact: true }).click();
    await expect(widgetCard(page, '行数').getByText('40', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: '清除所有筛选器', exact: true })).toHaveCount(0);

    await saveViaUi(page, id);
    const stored = (await getPayload(page, id)).dashboards[0].filters;
    expect(stored.map((f: Json) => f.values)).toEqual([[], []]);
  });

  test('UAT-FILT-019 同步切片器', async ({ page }) => {
    const id = await createCopy(page, 'FILT-019', (payload, dsId) => {
      payload.syncSlicers = true;
      payload.dashboards = [
        {
          id: 'page-a',
          name: 'A 页',
          widgets: [
            makeSlicer(dsId, ['Region'], { state: DEFAULT_SLICER_STATE() }, { id: 'sl-a' }),
            makeKpi(dsId),
          ],
        },
        {
          id: 'page-b',
          name: 'B 页',
          widgets: [
            makeSlicer(dsId, ['Region'], { state: DEFAULT_SLICER_STATE() }, { id: 'sl-b' }),
            makeKpi(dsId),
          ],
        },
      ];
      payload.activeId = 'page-a';
    });
    createdId = id;
    await openEditor(page, id);

    await page.getByRole('button', { name: '华东', exact: true }).click();
    await expect(widgetCard(page, '行数').getByText('10', { exact: true })).toBeVisible();

    // 切到 B 页：同字段切片器已同步选择，筛选结果一致
    await page.getByRole('button', { name: 'B 页', exact: true }).click();
    await expect(widgetCard(page, '行数').getByText('10', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: '清除筛选', exact: true })).toBeVisible();

    await saveViaUi(page, id);
    const pages = (await getPayload(page, id)).dashboards;
    expect(pages[0].widgets[0].slicer.state.selections.Region).toEqual(['华东']);
    expect(pages[1].widgets[0].slicer.state.selections.Region).toEqual(['华东']);
  });

  test('UAT-FILT-020 添加书签', async ({ page }) => {
    const id = await createCopy(page, 'FILT-020', (payload, dsId) => {
      const hiddenWidget = makeTable(dsId, '隐藏对象', 'Region', {
        layout: { x: 24, y: 280, w: 420, h: 320 },
      });
      hiddenWidget.hidden = true;
      payload.dashboards[0].widgets = [
        makeSlicer(dsId, ['Region'], {
          state: {
            ...DEFAULT_SLICER_STATE(),
            selections: { Region: ['华东'] },
          },
        }),
        makeTable(dsId, '书签表格', 'Region'),
        hiddenWidget,
      ];
      payload.dashboards[0].filters = [makeCond(dsId, 'Category', { values: ['办公'] })];
    });
    createdId = id;
    await openEditor(page, id);

    await openBookmarksPane(page);
    await page.getByTitle('添加书签（捕获当前页面状态）', { exact: true }).click();
    await expect(page.getByText('已添加书签「书签 1」').first()).toBeVisible();
    await expect(bookmarksPane(page).getByText('书签 1', { exact: true })).toBeVisible();

    await saveViaUi(page, id);
    const dashboard = (await getPayload(page, id)).dashboards[0];
    expect(dashboard.bookmarks).toHaveLength(1);
    const state = dashboard.bookmarks[0].state;
    expect(state.filters[0]).toMatchObject({ field: 'Category', values: ['办公'] });
    const hidden = state.widgets.find((w: Json) => w.id === '隐藏对象' || w.hidden === true);
    expect(hidden?.hidden).toBe(true);
    expect(state.slicers['w-filt-1'] ?? Object.values(state.slicers)[0]).toMatchObject({
      selections: { Region: ['华东'] },
    });
  });

  test('UAT-FILT-021 应用书签', async ({ page }) => {
    const id = await createCopy(page, 'FILT-021', (payload, dsId) => {
      const before = makeSlicer(dsId, ['Region'], {
        state: DEFAULT_SLICER_STATE(),
      });
      payload.dashboards[0].widgets = [before, makeKpi(dsId)];
      payload.dashboards[0].filters = [makeCond(dsId, 'Region', { values: ['华东'] })];
      payload.dashboards[0].bookmarks = [
        {
          id: 'bm-south',
          name: '华南视图',
          state: {
            filters: [makeCond(dsId, 'Region', { values: ['华南'] })],
            widgets: payload.dashboards[0].widgets.map((w: Json) => ({
              id: w.id,
              hidden: w.hidden,
              tabOrder: w.tabOrder,
            })),
            // 书签中的切片器状态以 widget.id 为键（applyBookmark 按 widget.id 查找）
            slicers: {
              [before.id]: {
                ...DEFAULT_SLICER_STATE(),
                selections: { Region: ['华南'] },
              },
            },
          },
        },
      ];
    });
    createdId = id;
    await openEditor(page, id);

    await expect(widgetCard(page, '行数').getByText('10', { exact: true })).toBeVisible();
    await openBookmarksPane(page);
    await bookmarksPane(page).getByText('华南视图', { exact: true }).click();
    await expect(page.getByText('已应用书签「华南视图」').first()).toBeVisible();
    await expect(widgetCard(page, '行数').getByText('9', { exact: true })).toBeVisible();
    const table = widgetCard(page, '行数');
    await expect(table.getByText('9', { exact: true })).toBeVisible();

    await saveViaUi(page, id);
    const dashboard = (await getPayload(page, id)).dashboards[0];
    expect(dashboard.filters[0].values).toEqual(['华南']);
    expect(dashboard.widgets[0].slicer.state.selections.Region).toEqual(['华南']);
  });

  test('UAT-FILT-022 更新/重命名/删除书签', async ({ page }) => {
    const id = await createCopy(page, 'FILT-022', (payload, dsId) => {
      payload.dashboards[0].widgets = [makeKpi(dsId)];
      payload.dashboards[0].filters = [makeCond(dsId, 'Region', { values: ['华南'] })];
      payload.dashboards[0].bookmarks = [
        {
          id: 'bm-update',
          name: '初始书签',
          state: {
            filters: [makeCond(dsId, 'Region', { values: ['华东'] })],
            widgets: payload.dashboards[0].widgets.map((w: Json) => ({ id: w.id })),
            slicers: {},
          },
        },
      ];
    });
    createdId = id;
    await openEditor(page, id);
    await openBookmarksPane(page);

    // 更新：用当前页面状态（华南）覆盖书签快照
    await page.getByRole('button', { name: '书签初始书签的更多操作', exact: true }).click();
    await page.getByRole('menuitem', { name: '更新', exact: true }).click();
    await expect(page.getByText('已更新书签「初始书签」').first()).toBeVisible();
    await saveViaUi(page, id);
    expect((await getPayload(page, id)).dashboards[0].bookmarks[0].state.filters[0].values).toEqual([
      '华南',
    ]);

    // 重命名
    await page.getByRole('button', { name: '书签初始书签的更多操作', exact: true }).click();
    await page.getByRole('menuitem', { name: '重命名', exact: true }).click();
    const input = bookmarksPane(page).locator('input').first();
    await input.fill('更新后的书签');
    await input.press('Enter');
    await expect(bookmarksPane(page).getByText('更新后的书签', { exact: true })).toBeVisible();
    await saveViaUi(page, id);
    expect((await getPayload(page, id)).dashboards[0].bookmarks[0].name).toBe('更新后的书签');

    // 删除
    await page.getByRole('button', { name: '书签更新后的书签的更多操作', exact: true }).click();
    await page.getByRole('menuitem', { name: '删除', exact: true }).click();
    await expect(bookmarksPane(page).getByText('更新后的书签', { exact: true })).toHaveCount(0);
    await saveViaUi(page, id);
    expect((await getPayload(page, id)).dashboards[0].bookmarks).toHaveLength(0);
  });

  test('UAT-FILT-023 书签窗格折叠', async ({ page }) => {
    const id = await createCopy(page, 'FILT-023', (payload, dsId) => {
      payload.dashboards[0].widgets = [makeKpi(dsId)];
    });
    createdId = id;
    await openEditor(page, id);
    await openBookmarksPane(page);

    await expect(page.getByTitle('添加书签（捕获当前页面状态）', { exact: true })).toBeVisible();
    // 折叠按钮在多个窗格都有，必须定位书签窗格自己的
    await bookmarksPane(page).getByRole('button', { name: '折叠', exact: true }).click();
    await expect(page.getByRole('button', { name: '展开书签窗格', exact: true })).toBeVisible();
    await expect(page.getByTitle('添加书签（捕获当前页面状态）', { exact: true })).toHaveCount(0);

    await page.getByRole('button', { name: '展开书签窗格', exact: true }).click();
    await expect(page.getByTitle('添加书签（捕获当前页面状态）', { exact: true })).toBeVisible();
    await expect(page.getByText('书签', { exact: true }).first()).toBeVisible();
  });

  test('UAT-FILT-024 演示中的书签导航', async ({ page }) => {
    const id = await createCopy(page, 'FILT-024', (payload, dsId) => {
      payload.dashboards[0].widgets = [makeKpi(dsId)];
      payload.dashboards[0].filters = [];
      payload.dashboards[0].bookmarks = [
        {
          id: 'bm-east',
          name: '华东状态',
          state: {
            filters: [makeCond(dsId, 'Region', { values: ['华东'] })],
            widgets: payload.dashboards[0].widgets.map((w: Json) => ({ id: w.id })),
            slicers: {},
          },
        },
        {
          id: 'bm-south',
          name: '华南状态',
          state: {
            filters: [makeCond(dsId, 'Region', { values: ['华南'] })],
            widgets: payload.dashboards[0].widgets.map((w: Json) => ({ id: w.id })),
            slicers: {},
          },
        },
      ];
    });
    createdId = id;
    await openEditor(page, id);
    await openBookmarksPane(page);

    await page.getByRole('button', { name: '视图', exact: true }).click();
    await page.getByRole('menuitemradio', { name: '演示视图', exact: true }).click();
    await expect(page.getByRole('button', { name: '下一个书签', exact: true })).toBeVisible();
    await expect(page.getByText('1 / 2', { exact: true })).toBeVisible();

    // 下一个：应用第二个书签（华南，9 行）
    await page.getByRole('button', { name: '下一个书签', exact: true }).click();
    await expect(page.getByText('2 / 2', { exact: true })).toBeVisible();
    await expect(widgetCard(page, '行数').getByText('9', { exact: true })).toBeVisible();

    // 上一个：回到第一个书签（华东，10 行）
    await page.getByRole('button', { name: '上一个书签', exact: true }).click();
    await expect(page.getByText('1 / 2', { exact: true })).toBeVisible();
    await expect(widgetCard(page, '行数').getByText('10', { exact: true })).toBeVisible();
  });

  test('UAT-FILT-025 选择窗格图层顺序', async ({ page }) => {
    const id = await createCopy(page, 'FILT-025', (payload, dsId) => {
      payload.dashboards[0].widgets = [
        makeTable(dsId, '图层一', 'Region', { layout: { x: 24, y: 24, w: 300, h: 240 } }),
        makeTable(dsId, '图层二', 'Region', { layout: { x: 64, y: 64, w: 300, h: 240 } }),
        makeTable(dsId, '图层三', 'Region', { layout: { x: 104, y: 104, w: 300, h: 240 } }),
      ];
    });
    createdId = id;
    await openEditor(page, id);
    await openSelectionPane(page);

    // 显示顺序 = 存储顺序反向：三 / 二 / 一
    expect(await layerOrder(page)).toEqual(['图层三', '图层二', '图层一']);

    await selectLayerRow(page, '图层二');
    await page.getByRole('button', { name: '置于顶层', exact: true }).click();
    expect(await layerOrder(page)).toEqual(['图层二', '图层三', '图层一']);

    await selectLayerRow(page, '图层一');
    await page.getByRole('button', { name: '上移一层', exact: true }).click();
    expect(await layerOrder(page)).toEqual(['图层二', '图层一', '图层三']);

    await selectLayerRow(page, '图层二');
    await page.getByRole('button', { name: '下移一层', exact: true }).click();
    expect(await layerOrder(page)).toEqual(['图层一', '图层二', '图层三']);

    await selectLayerRow(page, '图层一');
    await page.getByRole('button', { name: '置于底层', exact: true }).click();
    expect(await layerOrder(page)).toEqual(['图层二', '图层三', '图层一']);

    await saveViaUi(page, id);
    const widgets = (await getPayload(page, id)).dashboards[0].widgets;
    expect(widgets.map((w: Json) => w.title)).toEqual(['图层一', '图层三', '图层二']);
  });

  test('UAT-FILT-026 隐藏视觉对象', async ({ page }) => {
    const id = await createCopy(page, 'FILT-026', (payload, dsId) => {
      payload.dashboards[0].widgets = [
        makeKpi(dsId),
        makeTable(dsId, '图层二', 'Region', { layout: { x: 24, y: 280, w: 420, h: 320 } }),
      ];
    });
    createdId = id;
    await openEditor(page, id);
    await openSelectionPane(page);

    const row = selectionPane(page)
      .getByText('图层二', { exact: true })
      .locator('xpath=..');
    await row.getByRole('button', { name: '隐藏视觉对象', exact: true }).click();
    await expect(canvasWidget(page, '图层二')).toHaveCount(0);
    await expect(row.getByRole('button', { name: '取消隐藏', exact: true })).toBeVisible();

    await saveViaUi(page, id);
    const hidden = (await getPayload(page, id)).dashboards[0].widgets[1];
    expect(hidden.hidden).toBe(true);

    // 再次点击眼睛恢复显示
    await row.getByRole('button', { name: '取消隐藏', exact: true }).click();
    await expect(canvasWidget(page, '图层二')).toBeVisible();
    await saveViaUi(page, id);
    expect((await getPayload(page, id)).dashboards[0].widgets[1].hidden).toBe(false);
  });

  test('UAT-FILT-027 Tab 顺序', async ({ page }) => {
    const id = await createCopy(page, 'FILT-027', (payload, dsId) => {
      payload.dashboards[0].widgets = [
        makeTable(dsId, '图层一', 'Region', { layout: { x: 24, y: 24, w: 300, h: 240 } }),
        makeTable(dsId, '图层二', 'Region', { layout: { x: 340, y: 24, w: 300, h: 240 } }),
      ];
    });
    createdId = id;
    await openEditor(page, id);
    await openSelectionPane(page);

    await page.getByRole('button', { name: 'Tab 顺序', exact: true }).click();
    expect(await layerOrder(page)).toEqual(['图层一', '图层二']);

    await selectLayerRow(page, '图层二');
    await page.getByRole('button', { name: '上移 Tab 顺序', exact: true }).click();
    expect(await layerOrder(page)).toEqual(['图层二', '图层一']);

    await saveViaUi(page, id);
    const widgets = (await getPayload(page, id)).dashboards[0].widgets;
    expect(widgets[1].tabOrder).toBe(1);
    expect(widgets[0].tabOrder).toBe(2);

    // 只读预览中验证焦点按配置顺序移动：1 → Tab → 2
    await openPreview(page, id);
    await expect(page.locator('div[tabindex="1"]')).toContainText('图层二');
    await expect(page.locator('div[tabindex="2"]')).toContainText('图层一');
    await page.locator('div[tabindex="1"]').focus();
    await page.keyboard.press('Tab');
    expect(
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.getAttribute('tabindex')),
    ).toBe('2');
  });
});
