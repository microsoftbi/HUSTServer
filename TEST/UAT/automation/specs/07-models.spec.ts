import { expect, test, type Page } from '@playwright/test';
import { call, login, shot } from '../support/ui.js';
import { seed } from '../support/seed.js';

/**
 * 模块 07：数据模型（UAT-MODEL-001 ~ 017）
 * 说明：列表/预览/新建走页面，透视/聚合/统计/列配置/标签走接口断言并与预览数据交叉核对。
 */

type Cell = string | number | boolean | null;

interface ModelItem {
  name: string;
  sourceKind: string;
  sourceRef: { resourcePath?: string; object?: string; query?: string };
  loadedAt: number;
  rowCount: number;
  columns: Array<{ name: string; type: string }>;
}

interface QueryBody {
  columns: Array<{ name: string; type: string }>;
  rows: Cell[][];
  truncated: boolean;
  totalRows?: number;
}

/** 唯一模型名（满足 ^[A-Za-z_][A-Za-z0-9_]{0,63}$） */
function uniq(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
}

async function createModel(page: Page, name: string): Promise<void> {
  const res = await call(page, 'post', '/api/models', {
    source: 'file',
    resourcePath: seed().resourcePath,
    format: 'csv',
    modelName: name,
  });
  expect(res.status, `创建模型 ${name}`).toBe(201);
  expect(res.body.rowCount).toBe(40);
  expect(res.body.columns).toHaveLength(9);
}

async function dropModel(page: Page, name: string): Promise<void> {
  await call(page, 'delete', `/api/models/${encodeURIComponent(name)}`);
}

async function models(page: Page): Promise<ModelItem[]> {
  const res = await call(page, 'get', '/api/models');
  expect(res.status).toBe(200);
  return res.body.items as ModelItem[];
}

async function queryModel(page: Page, name: string, limit?: number): Promise<QueryBody> {
  const res = await call(page, 'post', '/api/models/query', {
    name,
    ...(limit !== undefined ? { limit } : {}),
  });
  expect(res.status, `预览 ${name}`).toBe(200);
  return res.body as QueryBody;
}

function colIndex(q: QueryBody, name: string): number {
  const index = q.columns.findIndex((c) => c.name === name);
  expect(index, `存在列 ${name}`).toBeGreaterThanOrEqual(0);
  return index;
}

/** 透视/聚合中的空标签归一化 */
function label(value: Cell): string {
  return value === null || value === undefined || String(value) === '' ? '(空)' : String(value);
}

function numbers(values: Array<Cell>): number[] {
  return values.filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function sampleStddev(values: number[]): number {
  const mean = values.reduce((s, v) => s + v, 0) / values.length;
  const variance = values.reduce((s, v) => s + (v - mean) ** 2, 0) / (values.length - 1);
  return Math.sqrt(variance);
}

function closeTo(actual: number | null | undefined, expected: number, digits = 6): void {
  expect(actual).not.toBeNull();
  expect(Math.abs(Number(actual) - expected)).toBeLessThan(10 ** -digits);
}

test.describe('07 数据模型', () => {
  test('UAT-MODEL-001 模型列表', async ({ page }, info) => {
    await login(page, 'admin', '/models');
    await expect(page.getByText('数据模型').first()).toBeVisible();
    await expect(page.getByRole('button', { name: '刷新', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: '新建模型', exact: true })).toBeVisible();

    const row = page
      .locator('tbody tr', { has: page.getByRole('cell', { name: 'uat_sales', exact: true }) })
      .first();
    await expect(row).toBeVisible();
    await expect(row).toContainText('CSV 文件');
    await expect(row).toContainText('sales.csv');
    await expect(row).toContainText('40');
    await expect(row).toContainText('9');

    const list = await models(page);
    const item = list.find((m) => m.name === 'uat_sales');
    expect(item).toBeTruthy();
    expect(item!.rowCount).toBe(40);
    expect(item!.columns).toHaveLength(9);
    expect(item!.loadedAt).toBeGreaterThan(0);
    expect(item!.sourceKind).toBe('csv');

    await shot(page, info, 'UAT-MODEL-001', '模型列表');
  });

  test('UAT-MODEL-002 从资源文件新建', async ({ page }, info) => {
    await login(page, 'admin', '/models');
    const name = uniq('uat_m_new');
    try {
      await page.getByRole('button', { name: '新建模型', exact: true }).click();
      await expect(page.getByText('新建数据模型')).toBeVisible();
      await page.getByLabel('模型名').fill(name);
      await page.getByLabel('资源文件').selectOption({ label: 'sales.csv' });
      await page.getByRole('button', { name: '载入', exact: true }).click({ force: true });

      await expect(page.getByText(`已载入模型「${name}」（40 行）`)).toBeVisible();
      const row = page.locator('tbody tr').filter({ hasText: name }).first();
      await expect(row).toContainText('40');
      await expect(row).toContainText('9');

      await row.getByRole('button', { name: '数据预览', exact: true }).click();
      await expect(page.getByRole('heading', { name: `数据预览 · ${name}` })).toBeVisible();
      await expect(page.getByText('9 列 · 显示 40 行')).toBeVisible();
      await shot(page, info, 'UAT-MODEL-002', '新建模型预览');

      const preview = await queryModel(page, name, 1000);
      expect(preview.columns).toHaveLength(9);
      expect(preview.rows).toHaveLength(40);
      expect(preview.truncated).toBe(false);
      expect(preview.columns.map((c) => c.name)).toContain('Region');
    } finally {
      await dropModel(page, name);
    }
  });

  test.skip('UAT-MODEL-003 从 SQL Server 新建（环境未提供可用连接）', async () => {});

  test('UAT-MODEL-004 模型名非法', async ({ page }) => {
    await login(page, 'admin', '/models');
    await page.getByRole('button', { name: '新建模型', exact: true }).click();
    await expect(page.getByText('新建数据模型')).toBeVisible();

    await page.getByLabel('模型名').fill('1abc');
    await page.getByRole('button', { name: '载入', exact: true }).click({ force: true });
    await expect(page.getByText('模型名不合法：字母或下划线开头，仅含字母数字下划线，最长 64 位')).toBeVisible();

    await page.getByLabel('模型名').fill('含中文');
    await page.getByRole('button', { name: '载入', exact: true }).click({ force: true });
    await expect(page.getByText('模型名不合法：字母或下划线开头，仅含字母数字下划线，最长 64 位')).toBeVisible();

    await page.getByLabel('模型名').fill('');
    await page.getByRole('button', { name: '载入', exact: true }).click({ force: true });
    await expect(page.getByText('请填写模型名')).toBeVisible();

    // 三次提交都未创建模型
    const list = await models(page);
    expect(list.some((m) => m.name === '1abc' || m.name === '含中文')).toBe(false);
    await page.getByRole('button', { name: '取消', exact: true }).click();
  });

  test('UAT-MODEL-005 同名模型覆盖确认', async ({ page }) => {
    await login(page, 'admin', '/models');
    const name = uniq('uat_m_dup');
    try {
      await createModel(page, name);
      await page.reload();
      await page.waitForLoadState('networkidle');

      // 打开 modal 后需等 useEffect([open]) 的 setModelName('') 与两次 API 调用完成，
      // 否则 fill 的值会被重置覆盖。用 pressSequentially 逐字输入（触发真实 input 事件序列），
      // 避免 React 18 批处理下 setModelName('') 覆盖 fill 的 setModelName(n)。
      const openModalAndFill = async (n: string) => {
        await page.getByRole('button', { name: '新建模型', exact: true }).click();
        const nameInput = page.getByPlaceholder('例如 sales_2026');
        await expect(nameInput).toBeVisible();
        await page.waitForLoadState('networkidle');
        await nameInput.click();
        await nameInput.pressSequentially(n, { delay: 30 });
        await expect(nameInput).toHaveValue(n);
        await page.getByLabel('资源文件').selectOption({ label: 'sales.csv' });
      };

      // 确认覆盖
      let confirmMsg = '';
      page.once('dialog', async (d) => {
        confirmMsg = d.message();
        await d.accept();
      });
      await openModalAndFill(name);
      await page.getByRole('button', { name: '载入', exact: true }).click();
      await expect.poll(() => confirmMsg).toContain(`已存在同名模型「${name}」`);
      await expect(page.getByText(`已载入模型「${name}」（40 行）`)).toBeVisible();
      // 等待列表刷新（handleCreated 中 load() 异步完成），确保后续 existingNames 包含该模型
      await expect(page.locator('tbody tr').filter({ hasText: name })).toHaveCount(1);
      await expect(page.getByPlaceholder('例如 sales_2026')).toHaveCount(0); // modal 已关闭

      // 取消覆盖：不发起请求，模型仍在
      let cancelMsg = '';
      page.once('dialog', async (d) => {
        cancelMsg = d.message();
        await d.dismiss();
      });
      await openModalAndFill(name);
      await page.getByRole('button', { name: '载入', exact: true }).click();
      await expect.poll(() => cancelMsg).toContain(`已存在同名模型「${name}」`);
      await expect(page.getByText(`已载入模型「${name}」（40 行）`)).toHaveCount(0);
      const list = await models(page);
      expect(list.filter((m) => m.name === name)).toHaveLength(1);
      await page.getByRole('button', { name: '取消', exact: true }).click();
    } finally {
      await dropModel(page, name);
    }
  });

  test('UAT-MODEL-006 数据预览', async ({ page }, info) => {
    await login(page, 'admin', '/models');
    const row = page.locator('tbody tr').filter({ hasText: 'uat_sales' }).first();
    await row.getByRole('button', { name: '数据预览', exact: true }).click();
    await expect(page.getByRole('heading', { name: '数据预览 · uat_sales' })).toBeVisible();
    await expect(page.getByText('9 列 · 显示 40 行')).toBeVisible();
    // 截断提示仅在前 1000 行之外出现
    await expect(page.getByText(/仅显示前 1000 行/)).toHaveCount(0);

    for (const column of ['OrderID', 'OrderDate', 'Region', 'Category', 'Amount']) {
      await expect(page.getByRole('columnheader', { name: column, exact: true })).toBeVisible();
    }
    await expect(page.getByText('1001', { exact: true })).toBeVisible();

    const preview = await queryModel(page, 'uat_sales', 1000);
    expect(preview.truncated).toBe(false);
    expect(preview.columns).toHaveLength(9);
    expect(preview.rows).toHaveLength(40);
    expect(preview.rows[0][colIndex(preview, 'OrderID')]).toBe(1001);

    await shot(page, info, 'UAT-MODEL-006', '数据预览');
  });

  test('UAT-MODEL-007 透视分析与行列合计', async ({ page }) => {
    await login(page, 'admin', '/models');
    const q = await queryModel(page, 'uat_sales');
    const iRegion = colIndex(q, 'Region');
    const iCategory = colIndex(q, 'Category');
    const iAmount = colIndex(q, 'Amount');

    // 以预览数据为基准计算交叉值与行列合计
    const cellSum = new Map<string, number>();
    const rowSum = new Map<string, number>();
    const colSum = new Map<string, number>();
    let grand = 0;
    for (const row of q.rows) {
      const r = label(row[iRegion]);
      const c = label(row[iCategory]);
      const amount = Number(row[iAmount] ?? 0);
      grand += amount;
      cellSum.set(`${r}|${c}`, (cellSum.get(`${r}|${c}`) ?? 0) + amount);
      rowSum.set(r, (rowSum.get(r) ?? 0) + amount);
      colSum.set(c, (colSum.get(c) ?? 0) + amount);
    }

    const res = await call(page, 'post', '/api/models/pivot', {
      name: 'uat_sales',
      rows: ['Region'],
      columns: ['Category'],
      values: [{ field: 'Amount', agg: 'sum' }],
      filters: [],
    });
    expect(res.status).toBe(200);
    expect(res.body.totalRows).toBe(40);
    expect(res.body.rowFields).toEqual(['Region']);
    expect(res.body.columnFields).toEqual(['Category']);
    expect(res.body.values[0].label).toBe('sum(Amount)');

    const rows = res.body.rows as Cell[][];
    expect(rows.length).toBe(cellSum.size);
    let pivotGrand = 0;
    for (const row of rows) {
      const key = `${label(row[0])}|${label(row[1])}`;
      expect(cellSum.has(key), `透视交叉值 ${key}`).toBe(true);
      expect(Number(row[2])).toBeCloseTo(cellSum.get(key)!, 6);
      pivotGrand += Number(row[2]);
    }
    expect(pivotGrand).toBeCloseTo(grand, 6);

    // 行合计 / 列合计
    const rowTotals = new Map<string, number>();
    const colTotals = new Map<string, number>();
    for (const row of rows) {
      const r = label(row[0]);
      const c = label(row[1]);
      rowTotals.set(r, (rowTotals.get(r) ?? 0) + Number(row[2]));
      colTotals.set(c, (colTotals.get(c) ?? 0) + Number(row[2]));
    }
    for (const [r, v] of rowSum) expect(rowTotals.get(r)).toBeCloseTo(v, 6);
    for (const [c, v] of colSum) expect(colTotals.get(c)).toBeCloseTo(v, 6);
  });

  test('UAT-MODEL-008 透视数量限制', async ({ page }) => {
    await login(page, 'admin', '/models');
    const base = { name: 'uat_sales', rows: [], columns: [], values: [{ field: 'Amount', agg: 'sum' }], filters: [] };

    const rows = await call(page, 'post', '/api/models/pivot', { ...base, rows: ['Region', 'Category', 'Product', 'CustomerID'] });
    expect(rows.status).toBe(400);
    expect(rows.body.error).toContain('行字段最多 3 个字段');

    const cols = await call(page, 'post', '/api/models/pivot', { ...base, columns: ['Region', 'Category', 'Product', 'CustomerID'] });
    expect(cols.status).toBe(400);
    expect(cols.body.error).toContain('列字段最多 3 个字段');

    const values = await call(page, 'post', '/api/models/pivot', {
      ...base,
      values: [
        { field: 'Amount', agg: 'sum' },
        { field: 'Quantity', agg: 'sum' },
        { field: 'UnitPrice', agg: 'avg' },
        { field: 'OrderID', agg: 'count' },
        { field: 'Amount', agg: 'max' },
      ],
    });
    expect(values.status).toBe(400);
    expect(values.body.error).toContain('数值字段最多 4 个');

    const filters = await call(page, 'post', '/api/models/pivot', {
      ...base,
      filters: [
        { field: 'Region', values: ['华东'] },
        { field: 'Category', values: ['办公'] },
        { field: 'Product', values: ['鼠标'] },
        { field: 'CustomerID', values: ['C001'] },
      ],
    });
    expect(filters.status).toBe(400);
    expect(filters.body.error).toContain('筛选条件最多 3 个');

    const dup = await call(page, 'post', '/api/models/pivot', { ...base, rows: ['Region', 'Region'] });
    expect(dup.status).toBe(400);
    expect(dup.body.error).toContain('存在重复字段');

    // 上限内的请求正常执行
    const ok = await call(page, 'post', '/api/models/pivot', {
      ...base,
      rows: ['Region', 'Category', 'Product'],
      columns: ['CustomerID'],
      values: [
        { field: 'Amount', agg: 'sum' },
        { field: 'Quantity', agg: 'sum' },
      ],
      filters: [{ field: 'Region', values: ['华东'] }],
    });
    expect(ok.status).toBe(200);
  });

  test('UAT-MODEL-009 聚合与去重', async ({ page }) => {
    await login(page, 'admin', '/models');
    const q = await queryModel(page, 'uat_sales');
    const iRegion = colIndex(q, 'Region');
    const iAmount = colIndex(q, 'Amount');

    const groups = new Map<string, number[]>();
    for (const row of q.rows) {
      const key = label(row[iRegion]);
      const amount = Number(row[iAmount] ?? 0);
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key)!.push(amount);
    }

    const res = await call(page, 'post', '/api/models/aggregate', {
      name: 'uat_sales',
      dimensions: ['Region'],
      measures: [
        { field: 'Amount', agg: 'sum' },
        { field: 'Amount', agg: 'avg' },
        { field: 'Amount', agg: 'min' },
        { field: 'Amount', agg: 'max' },
        { field: 'Amount', agg: 'count' },
      ],
      filters: [],
    });
    expect(res.status).toBe(200);
    expect(res.body.rows.length).toBe(groups.size);
    for (const row of res.body.rows as Cell[][]) {
      const key = label(row[0]);
      const values = groups.get(key);
      expect(values, `聚合分组 ${key}`).toBeTruthy();
      const sum = values!.reduce((s, v) => s + v, 0);
      expect(Number(row[1])).toBeCloseTo(sum, 6);
      expect(Number(row[2])).toBeCloseTo(sum / values!.length, 6);
      expect(Number(row[3])).toBeCloseTo(Math.min(...values!), 6);
      expect(Number(row[4])).toBeCloseTo(Math.max(...values!), 6);
      expect(Number(row[5])).toBe(values!.length);
    }

    const distinct = await call(page, 'post', '/api/models/distinct', { name: 'uat_sales', field: 'Region' });
    expect(distinct.status).toBe(200);
    expect(distinct.body.limit).toBe(200);
    expect(distinct.body.truncated).toBe(false);
    const values = (distinct.body.values as Cell[]).map(label);
    expect(new Set(values).size).toBe(values.length);
    for (const region of ['华东', '华北', '华南', '西南']) {
      expect(values).toContain(region);
    }
    expect(values).toContain('(空)');

    const distinctMax = await call(page, 'post', '/api/models/distinct', { name: 'uat_sales', field: 'Region', limit: 1000 });
    expect(distinctMax.body.limit).toBe(1000);
  });

  test('UAT-MODEL-010 统计信息', async ({ page }) => {
    await login(page, 'admin', '/models');
    const q = await queryModel(page, 'uat_sales');
    const iRegion = colIndex(q, 'Region');
    const iAmount = colIndex(q, 'Amount');

    const regionValues = q.rows.map((r) => r[iRegion]);
    const amountValues = numbers(q.rows.map((r) => r[iAmount]));

    const res = await call(page, 'post', '/api/models/stats', { name: 'uat_sales' });
    expect(res.status).toBe(200);
    expect(res.body.rowCount).toBe(40);

    const region = (res.body.columns as Array<Record<string, any>>).find((c) => c.name === 'Region');
    expect(region).toBeTruthy();
    expect(region!.numeric).toBe(false);
    // 夹具中有一条 Region 为空，按预览数据反推非空/空值计数
    const regionEmpty = regionValues.filter((v) => v === null || v === undefined || String(v) === '').length;
    expect(region!.nonNull).toBe(regionValues.length - regionEmpty);
    expect(region!.nulls).toBe(regionEmpty);
    // 不重复口径与 SQL COUNT(DISTINCT) 一致：排除 NULL（空 Region 不计为一个值）
    const distinctRegions = new Set(
      regionValues.filter((v) => v !== null && v !== undefined).map(label),
    ).size;
    expect(region!.distinct).toBe(distinctRegions);

    const amount = (res.body.columns as Array<Record<string, any>>).find((c) => c.name === 'Amount');
    expect(amount).toBeTruthy();
    expect(amount!.numeric).toBe(true);
    expect(amount!.nonNull).toBe(40);
    expect(amount!.nulls).toBe(0);
    expect(amount!.distinct).toBe(new Set(amountValues).size);
    expect(Number(amount!.min)).toBeCloseTo(Math.min(...amountValues), 6);
    expect(Number(amount!.max)).toBeCloseTo(Math.max(...amountValues), 6);
    closeTo(amount!.avg, amountValues.reduce((s, v) => s + v, 0) / amountValues.length);
    closeTo(amount!.median, median(amountValues));
    closeTo(amount!.stddev, sampleStddev(amountValues), 5);

    // UI 弹窗展示统计信息
    const row = page.locator('tbody tr').filter({ hasText: 'uat_sales' }).first();
    await row.getByRole('button', { name: '更多操作' }).click();
    await page.getByRole('menuitem', { name: '统计信息' }).click();
    await expect(page.getByRole('heading', { name: '列统计 · uat_sales' })).toBeVisible();
    await expect(page.getByText(/共 40 行 · 9 列 · 其中 4 个数值列/)).toBeVisible();
    await expect(page.getByText('不重复 4', { exact: true })).toBeVisible();
  });

  test('UAT-MODEL-011 列类型配置', async ({ page }) => {
    await login(page, 'admin', '/models');
    const name = uniq('uat_m_type');
    try {
      await createModel(page, name);
      const before = (await models(page)).find((m) => m.name === name)!;
      const original = before.columns;

      const saved = await call(page, 'put', `/api/models/${encodeURIComponent(name)}/column-config`, {
        columns: [
          { name: 'OrderDate', type: 'date' },
          { name: 'Amount', type: 'number' },
        ],
      });
      expect(saved.status).toBe(200);
      expect(saved.body.count).toBe(2);

      const after = (await models(page)).find((m) => m.name === name)!;
      expect(after.columns.find((c) => c.name === 'OrderDate')!.type).toBe('TIMESTAMP');
      expect(after.columns.find((c) => c.name === 'Amount')!.type).toBe('DOUBLE');

      const config = await call(page, 'get', `/api/models/${encodeURIComponent(name)}/column-config`);
      expect(config.status).toBe(200);
      expect(config.body.columns.find((c: any) => c.name === 'OrderDate').configType).toBe('date');

      // 未知 / 重复 / 非法类型均被拒绝
      const unknown = await call(page, 'put', `/api/models/${encodeURIComponent(name)}/column-config`, {
        columns: [{ name: 'NoSuchColumn', type: 'string' }],
      });
      expect(unknown.status).toBe(400);
      expect(unknown.body.error).toContain('未知列');

      const duplicate = await call(page, 'put', `/api/models/${encodeURIComponent(name)}/column-config`, {
        columns: [
          { name: 'Amount', type: 'number' },
          { name: 'Amount', type: 'number' },
        ],
      });
      expect(duplicate.status).toBe(400);
      expect(duplicate.body.error).toContain('重复');

      const illegal = await call(page, 'put', `/api/models/${encodeURIComponent(name)}/column-config`, {
        columns: [{ name: 'Amount', type: 'text' }],
      });
      expect(illegal.status).toBe(400);
      expect(illegal.body.error).toContain('不支持的类型');
      expect(original.length).toBe(9);
    } finally {
      await dropModel(page, name);
    }
  });

  test('UAT-MODEL-012 列类型恢复原始', async ({ page }) => {
    await login(page, 'admin', '/models');
    const name = uniq('uat_m_restore');
    try {
      await createModel(page, name);
      const before = (await models(page)).find((m) => m.name === name)!.columns;

      await call(page, 'put', `/api/models/${encodeURIComponent(name)}/column-config`, {
        columns: [{ name: 'Amount', type: 'string' }],
      });
      const changed = (await models(page)).find((m) => m.name === name)!;
      expect(changed.columns.find((c) => c.name === 'Amount')!.type).toBe('VARCHAR');

      const restore = await call(page, 'put', `/api/models/${encodeURIComponent(name)}/column-config`, {
        columns: [
          { name: 'Amount', type: null },
          { name: 'OrderDate', type: null },
        ],
      });
      expect(restore.status).toBe(200);
      expect(restore.body.count).toBe(0);

      const restored = (await models(page)).find((m) => m.name === name)!;
      expect(restored.columns.find((c) => c.name === 'Amount')!.type).toBe(
        before.find((c) => c.name === 'Amount')!.type,
      );
      const config = await call(page, 'get', `/api/models/${encodeURIComponent(name)}/column-config`);
      expect(config.body.columns.every((c: any) => c.configType === null)).toBe(true);
    } finally {
      await dropModel(page, name);
    }
  });

  test.skip('UAT-MODEL-013 列重命名（当前模型仅支持整模型重命名，无列重命名接口）', async () => {});

  test('UAT-MODEL-014 数据标签', async ({ page }) => {
    await login(page, 'admin', '/models');
    const name = uniq('uat_m_label');
    try {
      await createModel(page, name);
      const content = '## 业务口径\n\n- 订单金额已含税\n- 渠道：线上 / 线下 / 分销';

      const saved = await call(page, 'put', `/api/models/${encodeURIComponent(name)}/label`, { content });
      expect(saved.status).toBe(200);
      expect(saved.body.hasLabel).toBe(true);

      const read = await call(page, 'get', `/api/models/${encodeURIComponent(name)}/label`);
      expect(read.status).toBe(200);
      expect(read.body.content).toBe(content);
      expect(read.body.updatedAt).toBeGreaterThan(0);

      const cleared = await call(page, 'put', `/api/models/${encodeURIComponent(name)}/label`, { content: '' });
      expect(cleared.status).toBe(200);
      expect(cleared.body.hasLabel).toBe(false);
      const afterClear = await call(page, 'get', `/api/models/${encodeURIComponent(name)}/label`);
      expect(afterClear.body.content).toBe('');

      const tooLong = await call(page, 'put', `/api/models/${encodeURIComponent(name)}/label`, {
        content: 'a'.repeat(20_001),
      });
      expect(tooLong.status).toBe(400);
      expect(tooLong.body.error).toContain('标签内容过长');

      // 超长内容被拒绝后，原标签状态不变（仍为空）
      const final = await call(page, 'get', `/api/models/${encodeURIComponent(name)}/label`);
      expect(final.body.content).toBe('');
    } finally {
      await dropModel(page, name);
    }
  });

  test('UAT-MODEL-015 删除模型', async ({ page }) => {
    await login(page, 'admin', '/models');
    const modelName = uniq('uat_m_del');
    const dashName = uniq('uat_d_model_gone');
    let dashboardId = '';
    try {
      await createModel(page, modelName);
      const dash = await call(page, 'post', '/api/dashboards', {
        name: dashName,
        payload: {
          version: 2,
          dashboards: [
            {
              id: 'p1',
              name: '页面 1',
              widgets: [
                {
                  id: 'w1',
                  type: 'bar',
                  title: '临时图表',
                  datasetId: 'ds-tmp',
                  encoding: { dimension: 'Region', measures: [{ field: 'Amount', agg: 'sum' }] },
                  layout: { x: 24, y: 24, w: 480, h: 300 },
                },
              ],
            },
          ],
          activeId: 'p1',
          datasets: [{ id: 'ds-tmp', name: '临时数据集', def: { kind: 'model', modelName } }],
          filters: [],
          syncSlicers: false,
        },
      });
      expect(dash.status).toBe(201);
      dashboardId = dash.body.id as string;

      expect((await models(page)).some((m) => m.name === modelName)).toBe(true);
      const del = await call(page, 'delete', `/api/models/${encodeURIComponent(modelName)}`);
      expect(del.status).toBe(200);
      expect((await models(page)).some((m) => m.name === modelName)).toBe(false);

      const q = await call(page, 'post', '/api/models/query', { name: modelName });
      expect(q.status).toBe(404);

      // 引用该模型的仪表板给出数据集失败提示
      await page.goto(`/dashboards/${dashboardId}`);
      await page.waitForLoadState('networkidle');
      await expect(page.getByText(/数据集「临时数据集」不可用/)).toBeVisible();
      await expect(page.getByRole('button', { name: '重试', exact: true })).toBeVisible();
    } finally {
      if (dashboardId) await call(page, 'delete', `/api/dashboards/${dashboardId}`);
      await dropModel(page, modelName);
    }
  });

  test('UAT-MODEL-016 刷新模型', async ({ page }) => {
    await login(page, 'admin', '/models');
    const name = uniq('uat_m_reload');
    try {
      await createModel(page, name);
      // 列表在登录时加载，建模后需刷新页面才能在 UI 中看到新模型
      await page.reload();
      await page.waitForLoadState('networkidle');
      const before = (await models(page)).find((m) => m.name === name)!;

      // 重新载入同名模型：行数/列数不变，加载时间更新
      const reload = await call(page, 'post', '/api/models', {
        source: 'file',
        resourcePath: seed().resourcePath,
        format: 'csv',
        modelName: name,
      });
      expect(reload.status).toBe(201);
      const after = (await models(page)).find((m) => m.name === name)!;
      expect(after.rowCount).toBe(40);
      expect(after.columns).toHaveLength(9);
      expect(after.loadedAt).toBeGreaterThanOrEqual(before.loadedAt);

      // UI 刷新：失败时保留上次数据并提示，恢复后列表重新加载
      await page.route('**/api/models', (route) =>
        route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: '刷新失败' }) }),
      );
      await page.getByRole('button', { name: '刷新', exact: true }).click();
      await expect(page.getByText(/刷新失败/)).toBeVisible();
      await expect(page.locator('tbody tr').filter({ hasText: name }).first()).toBeVisible();
      await page.unroute('**/api/models');

      await page.getByRole('button', { name: '刷新', exact: true }).click();
      await expect(page.getByText(/刷新失败/)).toHaveCount(0);
      await expect(page.locator('tbody tr').filter({ hasText: name }).first()).toBeVisible();
    } finally {
      await page.unroute('**/api/models');
      await dropModel(page, name);
    }
  });

  test('UAT-MODEL-017 只读账号访问', async ({ page }) => {
    await login(page, 'view', '/models');
    await expect(page.getByText('数据模型').first()).toBeVisible();
    await expect(page.locator('tbody tr').filter({ hasText: 'uat_sales' }).first()).toBeVisible();
    await expect(page.getByRole('button', { name: '新建模型', exact: true })).toHaveCount(0);

    // 可查看列表与查询、标签
    expect((await call(page, 'get', '/api/models')).status).toBe(200);
    expect((await call(page, 'post', '/api/models/query', { name: 'uat_sales', limit: 10 })).status).toBe(200);
    expect((await call(page, 'get', '/api/models/uat_sales/label')).status).toBe(200);
    expect((await call(page, 'post', '/api/models/pivot', {
      name: 'uat_sales',
      rows: ['Region'],
      columns: [],
      values: [{ field: 'Amount', agg: 'sum' }],
      filters: [],
    })).status).toBe(200);

    // 写操作被拒绝
    expect((await call(page, 'post', '/api/models', { source: 'file', resourcePath: seed().resourcePath, modelName: 'uat_view_try' })).status).toBe(403);
    expect((await call(page, 'put', '/api/models/uat_sales/label', { content: '# x' })).status).toBe(403);
    expect((await call(page, 'patch', '/api/models/uat_sales', { newName: 'uat_sales_v' })).status).toBe(403);
    expect((await call(page, 'delete', '/api/models/uat_sales')).status).toBe(403);
    expect((await call(page, 'get', '/api/models/uat_sales/column-config')).status).toBe(403);

    // 菜单中不提供标签/删除等管理项
    const row = page.locator('tbody tr').filter({ hasText: 'uat_sales' }).first();
    await row.getByRole('button', { name: '更多操作' }).click();
    await expect(page.getByRole('menuitem', { name: '统计信息' })).toBeVisible();
    await expect(page.getByRole('menuitem', { name: '数据标签' })).toHaveCount(0);
    await expect(page.getByRole('menuitem', { name: '删除…' })).toHaveCount(0);
  });
});
