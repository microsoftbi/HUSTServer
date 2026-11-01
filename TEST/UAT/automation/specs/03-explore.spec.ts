import { expect, test, type Page } from '@playwright/test';
import { call, login, shot } from '../support/ui.js';
import { seed } from '../support/seed.js';

/**
 * 模块 03：数据探索（UAT-EXPL-001 ~ 014）
 * 说明：连接模式依赖 SQL Server 的用例标记 skip；模型模式可完整验证 SQL 执行与只读拦截。
 */

const IS_MAC = process.platform === 'darwin';

/** 在 Monaco 编辑器中覆盖输入多行 SQL。 */
async function setSql(page: Page, lines: string[]): Promise<void> {
  const editor = page.locator('.monaco-editor').first();
  await editor.waitFor({ state: 'visible' });
  await editor.click();
  await page.keyboard.press(IS_MAC ? 'Meta+A' : 'Control+A');
  await page.keyboard.press('Backspace');
  for (let i = 0; i < lines.length; i += 1) {
    if (i > 0) await page.keyboard.press('Enter');
    // insertText 不触发自动补全括号，避免 SQL 中的括号被 Monaco 二次插入
    await page.keyboard.insertText(lines[i]!);
  }
}

async function switchToModel(page: Page, model: string): Promise<void> {
  await page.getByRole('button', { name: '数据模型', exact: true }).click();
  await expect(page.locator('button').filter({ hasText: model }).first()).toBeVisible();
}

test.describe('03 数据探索', () => {
  test('UAT-EXPL-001 页面初始状态', async ({ page }) => {
    await login(page, 'wf', '/explore');
    await expect(page.getByRole('heading', { name: '数据探索' })).toBeVisible();
    await expect(page.getByText('数据源类型')).toBeVisible();
    await expect(page.getByRole('button', { name: '连接', exact: true }).first()).toBeVisible();
    await expect(page.getByRole('button', { name: '数据模型', exact: true })).toBeVisible();
    await expect(page.getByText('表 / 视图')).toBeVisible();
    await expect(page.getByText('SQL 编辑器')).toBeVisible();
    await expect(page.getByRole('heading', { name: '查询结果' })).toBeVisible();
    await expect(page.getByText('暂无查询结果')).toBeVisible();
    await expect(page.getByText('仅支持只读查询（SELECT / WITH），可按 Ctrl / Cmd + Enter 运行。')).toBeVisible();
    const models = await call(page, 'get', '/api/explore/models');
    expect(models.status).toBe(200);
    expect(models.body.items.length).toBeGreaterThan(0);
  });

  test('UAT-EXPL-002 未连接直接查询', async ({ page }) => {
    await login(page, 'wf', '/explore');
    let queryCalls = 0;
    page.on('request', (req) => {
      if (req.url().includes('/api/explore/query')) queryCalls += 1;
    });
    await setSql(page, ['SELECT 1']);
    await page.getByRole('button', { name: '运行', exact: true }).click();
    await expect(page.getByText('请先选择数据连接并点击「连接」')).toBeVisible();
    expect(queryCalls).toBe(0);
  });

  test('UAT-EXPL-003 连接并加载对象树', async ({ page }) => {
    test.skip(true, '需要可访问的 SQL Server 环境');
    await login(page, 'wf', '/explore');
    await page.getByRole('button', { name: '连接', exact: true }).last().click();
    await expect(page.getByRole('button', { name: '重新连接' })).toBeVisible();
  });

  test('UAT-EXPL-004 点击表自动生成 SQL', async ({ page }) => {
    test.skip(true, '需要可访问的 SQL Server 环境');
    await login(page, 'wf', '/explore');
    await page.getByRole('button', { name: '连接', exact: true }).last().click();
    await page.locator('button').filter({ hasText: 'sales' }).first().click();
    await expect(page.locator('.monaco-editor').first()).toContainText('SELECT TOP 100 * FROM');
  });

  test('UAT-EXPL-005 执行查询并展示结果', async ({ page }) => {
    test.skip(true, '需要可访问的 SQL Server 环境');
    await login(page, 'wf', '/explore');
    await page.getByRole('button', { name: '连接', exact: true }).last().click();
    await setSql(page, ['SELECT TOP 10 * FROM dbo.sales']);
    await page.getByRole('button', { name: '运行', exact: true }).click();
    await expect(page.getByText(/\d+ 行 · \d+ 列/)).toBeVisible();
  });

  test('UAT-EXPL-006 空 SQL', async ({ page }) => {
    await login(page, 'wf', '/explore');
    let queryCalls = 0;
    page.on('request', (req) => {
      if (req.url().includes('/api/explore/query')) queryCalls += 1;
    });
    await page.getByRole('button', { name: '运行', exact: true }).click();
    await expect(page.getByText('请输入 SQL 语句')).toBeVisible();
    expect(queryCalls).toBe(0);
  });

  test('UAT-EXPL-007 拒绝写操作', async ({ page }) => {
    await login(page, 'wf', '/explore');
    const MODEL = seed().modelName;
    await switchToModel(page, MODEL);
    await setSql(page, [`UPDATE ${MODEL} SET Amount = 0`]);
    await page.getByRole('button', { name: '运行', exact: true }).click();
    await expect(page.getByText('400 仅支持只读查询（SELECT / WITH）')).toBeVisible();

    const api = await call(page, 'post', '/api/explore/query', {
      source: 'model',
      sql: `UPDATE ${MODEL} SET Amount = 0`,
    });
    expect(api.status).toBe(400);
    expect(api.body.error).toContain('只读');

    // 数据未被修改
    const verify = await call(page, 'post', '/api/explore/query', {
      source: 'model',
      sql: `SELECT * FROM ${MODEL} WHERE OrderID = 1001`,
    });
    expect(verify.status).toBe(200);
    const amountIdx = verify.body.columns.findIndex((c: { name: string }) => c.name === 'Amount');
    expect(Number(verify.body.rows[0][amountIdx])).toBe(250);
  });

  test('UAT-EXPL-008 拒绝多语句', async ({ page }) => {
    await login(page, 'wf', '/explore');
    await switchToModel(page, seed().modelName);
    await setSql(page, ['SELECT 1; SELECT 2']);
    await page.getByRole('button', { name: '运行', exact: true }).click();
    await expect(page.getByText('一次只能执行一条语句')).toBeVisible();
    const api = await call(page, 'post', '/api/explore/query', {
      source: 'model',
      sql: 'SELECT 1; SELECT 2',
    });
    expect(api.status).toBe(400);
    expect(api.body.error).toBe('一次只能执行一条语句');
  });

  test('UAT-EXPL-009 允许带注释/结尾分号', async ({ page }) => {
    await login(page, 'wf', '/explore');
    await switchToModel(page, seed().modelName);
    await setSql(page, ['-- 注释', 'SELECT 1;']);
    await page.getByRole('button', { name: '运行', exact: true }).click();
    await expect(page.getByText(/1 行 · 1 列/).first()).toBeVisible();
    const api = await call(page, 'post', '/api/explore/query', {
      source: 'model',
      sql: '-- 注释\nSELECT 1;',
    });
    expect(api.status).toBe(200);
    expect(api.body.rows).toHaveLength(1);
    expect(api.body.columns).toHaveLength(1);
  });

  test('UAT-EXPL-010 WITH 查询', async ({ page }) => {
    await login(page, 'wf', '/explore');
    await switchToModel(page, seed().modelName);
    await setSql(page, ['WITH t AS (SELECT 1 AS a) SELECT * FROM t']);
    await page.getByRole('button', { name: '运行', exact: true }).click();
    await expect(page.getByText(/1 行 · 1 列/).first()).toBeVisible();
    const api = await call(page, 'post', '/api/explore/query', {
      source: 'model',
      sql: 'WITH t AS (SELECT 1 AS a) SELECT * FROM t',
    });
    expect(api.status).toBe(200);
    expect(api.body.rows).toEqual([[1]]);
  });

  test('UAT-EXPL-011 数据模型数据源', async ({ page }, info) => {
    const MODEL = seed().modelName;
    await login(page, 'wf', '/explore');
    await page.getByRole('button', { name: '数据模型', exact: true }).click();
    const models = await call(page, 'get', '/api/explore/models');
    expect(models.status).toBe(200);
    const model = models.body.items.find((m: { name: string }) => m.name === MODEL)!;
    expect(model.rowCount).toBe(40);
    expect(model.columns).toHaveLength(9);

    await expect(page.locator('button').filter({ hasText: MODEL }).first()).toBeVisible();
    const modelBtn = page.locator('button').filter({ hasText: MODEL }).first();
    await expect(modelBtn).toContainText('40 行');
    await modelBtn.click();
    const editor = page.locator('.monaco-editor').first();
    await expect(editor).toContainText(`SELECT * FROM ${MODEL} LIMIT 100`);
    await shot(page, info, 'UAT-EXPL-011', '模型数据源与默认 SQL');
    await page.getByRole('button', { name: '运行', exact: true }).click();
    await expect(page.getByText(/40 行 · 9 列/).first()).toBeVisible();
  });

  test('UAT-EXPL-012 结果截断提示', async ({ page }) => {
    test.skip(true, '需要返回超过 1000 行的数据源，UAT 环境无可用 SQL Server 库');
    await login(page, 'wf', '/explore');
    await expect(page.getByText(/结果已截断/)).toBeVisible();
  });

  test('UAT-EXPL-013 SQL 错误展示', async ({ page }) => {
    await login(page, 'wf', '/explore');
    const MODEL = seed().modelName;
    await switchToModel(page, MODEL);
    await setSql(page, ['SELECT * FROM not_exist_table']);
    await page.getByRole('button', { name: '运行', exact: true }).click();
    await expect(page.locator('p.text-destructive').filter({ hasText: 'not_exist_table' })).toBeVisible();
    const api = await call(page, 'post', '/api/explore/query', {
      source: 'model',
      sql: 'SELECT * FROM not_exist_table',
    });
    expect(api.status).toBe(400);
    expect(api.body.error).toBe('执行查询失败');
    expect(api.body.detail).toContain('not_exist_table');

    // 页面保持可用：修改后重新执行成功
    await setSql(page, [`SELECT * FROM ${MODEL} LIMIT 5`]);
    await page.getByRole('button', { name: '运行', exact: true }).click();
    await expect(page.getByText(/5 行 · 9 列/).first()).toBeVisible();
  });

  test('UAT-EXPL-014 无权限访问', async ({ page }) => {
    const MODEL = seed().modelName;
    await login(page, 'view', '/explore');
    await expect(page.getByText('无权访问。')).toBeVisible();
    await expect(page.getByRole('link', { name: '数据探索', exact: true })).toHaveCount(0);
    const models = await call(page, 'get', '/api/explore/models');
    expect(models.status).toBe(403);
    expect(JSON.stringify(models.body)).not.toContain(MODEL);
  });
});
