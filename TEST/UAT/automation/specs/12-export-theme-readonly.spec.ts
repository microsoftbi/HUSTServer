import fs from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { call, login, open, shot } from '../support/ui.js';
import { seed } from '../support/seed.js';

/**
 * 模块 12：导出 / 主题 / 页面视图 / 只读预览（UAT-EXP-001 ~ 015）
 * 说明：
 * - 导出通过 Playwright 的 download 事件断言文件非空，并校验文件头（PNG/PDF/ZIP）。
 * - 需要落库的用例创建临时仪表板并在结束时删除，避免污染共享数据。
 */

const SCRATCH_DASHBOARD_PAYLOAD = {
  version: 2,
  dashboards: [{ id: 'p1', name: '页面 1', widgets: [] }],
  activeId: 'p1',
  datasets: [],
  filters: [],
  syncSlicers: false,
};

/** 以当前登录用户创建临时仪表板，返回 id。 */
async function createScratchDashboard(
  page: Page,
  tag: string,
  dashboards: any[] = SCRATCH_DASHBOARD_PAYLOAD.dashboards,
): Promise<string> {
  const name = `UAT-${tag}-${Date.now()}`;
  const created = await call(page, 'post', '/api/dashboards', {
    name,
    payload: { ...SCRATCH_DASHBOARD_PAYLOAD, dashboards },
  });
  expect(created.status, `创建临时仪表板 ${name}`).toBe(201);
  return created.body.id as string;
}

async function removeDashboard(page: Page, id: string): Promise<void> {
  await call(page, 'delete', `/api/dashboards/${id}`);
}

/** 等待浏览器下载并校验文件非空。 */
async function captureDownload(
  page: Page,
  trigger: () => Promise<void>,
): Promise<{ name: string; file: string; size: number }> {
  const [download] = await Promise.all([
    page.waitForEvent('download', { timeout: 40_000 }),
    trigger(),
  ]);
  const name = download.suggestedFilename();
  const file = await download.path();
  expect(file, '下载文件已落盘').toBeTruthy();
  const size = fs.statSync(file!).size;
  expect(size, '下载文件非空').toBeGreaterThan(0);
  return { name, file: file!, size };
}

/** 解析 PNG 的 IHDR 宽高，并校验 PNG 文件头。 */
function pngSize(file: string): { width: number; height: number } {
  const buf = fs.readFileSync(file);
  expect(buf.subarray(0, 8).toString('hex'), 'PNG 文件头').toBe('89504e470d0a1a0a');
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

/** 校验 xlsx（zip 容器）文件头。 */
function expectZip(file: string): void {
  const buf = fs.readFileSync(file);
  expect(buf.subarray(0, 2).toString('hex'), 'xlsx 为 zip 容器').toBe('504b');
}

/** 点击「保存」并等待 PUT 完成（自动接受「保存成功」原生弹窗）。 */
async function saveDashboard(page: Page, id: string): Promise<void> {
  // 用 once：同一页面多次保存时不会累积多个 dialog 监听导致重复 accept
  page.once('dialog', (dialog) => void dialog.accept());
  const put = page.waitForResponse(
    (res) => res.url().includes(`/api/dashboards/${id}`) && res.request().method() === 'PUT',
  );
  await page.getByRole('button', { name: '保存', exact: true }).click();
  expect((await put).status(), '保存接口返回 200').toBe(200);
}

async function dashboardPayload(page: Page, id: string): Promise<any> {
  const res = await call(page, 'get', `/api/dashboards/${id}`);
  expect(res.status, '读取仪表板').toBe(200);
  return res.body.payload;
}

/** 打开展销看板编辑页并等待图表渲染完成。 */
async function openSalesEditor(page: Page): Promise<void> {
  const manifest = seed();
  await login(page, 'dash', `/dashboards/${manifest.dashboardId}`);
  await expect(page.getByText('各区域销售额', { exact: true })).toBeVisible();
}

/** 画布上第一个视觉对象的外层容器（用于右键菜单）。 */
function salesWidget(page: Page) {
  return page
    .getByText('各区域销售额', { exact: true })
    .first()
    .locator('xpath=..');
}

test.describe('12 导出 / 主题 / 只读预览', () => {
  test.describe.configure({ timeout: 90_000 });
  test('UAT-EXP-001 导出页面 PNG', async ({ page }, info) => {
    await openSalesEditor(page);
    await shot(page, info, 'UAT-EXP-001', '导出前画布');
    const result = await captureDownload(page, () =>
      page.getByRole('button', { name: '导出 PNG', exact: true }).click(),
    );
    expect(result.name).toMatch(/\.png$/i);
    const size = pngSize(result.file);
    expect(size.width, 'PNG 宽度').toBeGreaterThan(300);
    expect(size.height, 'PNG 高度').toBeGreaterThan(200);
    await expect(page.getByText('已导出 PNG')).toBeVisible();
  });

  test('UAT-EXP-002 导出页面 PDF', async ({ page }) => {
    await openSalesEditor(page);
    const result = await captureDownload(page, () =>
      page.getByRole('button', { name: '导出 PDF', exact: true }).click(),
    );
    expect(result.name).toMatch(/\.pdf$/i);
    const buf = fs.readFileSync(result.file);
    expect(buf.subarray(0, 5).toString('latin1'), 'PDF 文件头').toBe('%PDF-');
    expect(result.size, 'PDF 非空').toBeGreaterThan(1000);
    await expect(page.getByText('已导出 PDF')).toBeVisible();
  });

  test('UAT-EXP-003 复制图像', async ({ page }) => {
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
    await openSalesEditor(page);
    const downloadTask = page
      .waitForEvent('download', { timeout: 30_000 })
      .catch(() => null);
    await page.getByRole('button', { name: '复制图像', exact: true }).click();

    // 支持剪贴板写入时提示「图像已复制到剪贴板」，否则降级为下载 PNG。
    const clipboardToast = page.getByText('图像已复制到剪贴板');
    const fallbackToast = page.getByText('已导出 PNG');
    await expect(clipboardToast.or(fallbackToast)).toBeVisible();
    if (await clipboardToast.isVisible()) {
      const types = await page.evaluate(async () => {
        const items = await navigator.clipboard.read();
        return items.map((item) => item.types.join(' '));
      });
      expect(types.some((t) => t.includes('image/png')), '剪贴板中存在图像').toBe(true);
    } else {
      const download = await downloadTask;
      expect(download, '剪贴板不可用时降级为下载').toBeTruthy();
      expect(download!.suggestedFilename()).toMatch(/\.png$/i);
    }
  });

  test('UAT-EXP-004 导出页面 Excel', async ({ page }) => {
    await openSalesEditor(page);
    const result = await captureDownload(page, () =>
      page.getByRole('button', { name: '导出 Excel', exact: true }).click(),
    );
    expect(result.name).toMatch(/\.xlsx$/i);
    expectZip(result.file);
    expect(result.size, 'xlsx 非空').toBeGreaterThan(500);
    await expect(page.getByText(/已导出 \d+ 个视觉对象/)).toBeVisible();
  });

  test('UAT-EXP-005 导出页面 CSV', async ({ page }) => {
    await openSalesEditor(page);
    const result = await captureDownload(page, () =>
      page.getByRole('button', { name: '导出 CSV', exact: true }).click(),
    );
    expect(result.name).toMatch(/\.csv$/i);
    const text = fs.readFileSync(result.file, 'utf8');
    expect(text.charCodeAt(0), 'CSV 带 BOM（中文不乱码）').toBe(0xfeff);
    expect(text).toContain('# 各区域销售额');
    expect(text).toContain('Region,sum(Amount)');
    expect(text).toContain('华东');
    await expect(page.getByText('已导出 CSV')).toBeVisible();
  });

  test('UAT-EXP-006 视觉对象导出 CSV/Excel', async ({ page }) => {
    await openSalesEditor(page);
    const widget = salesWidget(page);

    await widget.click({ button: 'right' });
    await expect(page.getByRole('button', { name: '导出数据（CSV）', exact: true })).toBeVisible();
    const csv = await captureDownload(page, () =>
      page.getByRole('button', { name: '导出数据（CSV）', exact: true }).click(),
    );
    expect(csv.name).toMatch(/\.csv$/i);
    const text = fs.readFileSync(csv.file, 'utf8');
    // 只导出该视觉对象的数据：第一行即表头（带 BOM），且不包含页面分节标记。
    expect(text.charCodeAt(0), 'CSV 带 BOM').toBe(0xfeff);
    expect(text.replace(/^\ufeff/, '').split(/\r?\n/)[0], '首行为表头').toBe('Region,sum(Amount)');
    expect(text).not.toContain('#');
    expect(text).toContain('华东');

    await widget.click({ button: 'right' });
    const excel = await captureDownload(page, () =>
      page.getByRole('button', { name: '导出数据（Excel）', exact: true }).click(),
    );
    expect(excel.name).toMatch(/\.xlsx$/i);
    expectZip(excel.file);
    expect(excel.size, '视觉对象 xlsx 非空').toBeGreaterThan(500);
  });

  test('UAT-EXP-007 视觉对象导出 PNG', async ({ page }) => {
    await openSalesEditor(page);
    const widget = salesWidget(page);
    await widget.click({ button: 'right' });
    await page.getByRole('button', { name: '进入焦点模式', exact: true }).click();
    await expect(page.getByRole('button', { name: '导出图像', exact: true })).toBeVisible();
    const result = await captureDownload(page, () =>
      page.getByRole('button', { name: '导出图像', exact: true }).click(),
    );
    expect(result.name).toMatch(/\.png$/i);
    const size = pngSize(result.file);
    expect(size.width, '单对象 PNG 宽度').toBeGreaterThan(200);
    expect(size.height, '单对象 PNG 高度').toBeGreaterThan(100);
    await page.getByRole('button', { name: '退出焦点（Esc）', exact: true }).click();
    await expect(page.getByText('各区域销售额', { exact: true })).toBeVisible();
  });

  test('UAT-EXP-008 无数据导出', async ({ page }) => {
    const manifest = seed();
    let downloads = 0;
    page.on('download', () => {
      downloads += 1;
    });
    await login(page, 'dash', `/dashboards/${manifest.emptyDashboardId}`);
    await page.getByRole('button', { name: '导出 Excel', exact: true }).click();
    await expect(page.getByText('当前页暂无可导出的数据')).toBeVisible();
    expect(downloads, '空页面不产生下载').toBe(0);
  });

  test('UAT-EXP-009 导入主题', async ({ page }) => {
    await login(page, 'dash', '/dashboards');
    const id = await createScratchDashboard(page, 'EXP-009');
    try {
      await open(page, `/dashboards/${id}`);
      const theme = {
        name: 'UAT 主题',
        dataColors: ['#E66C2C', '#2C9CE6'],
        background: '#F5F5F5',
        wallpaper: '#E8EEF7',
        foreground: '#1F2937',
      };
      await page.getByRole('button', { name: '导入主题', exact: true }).click();
      const dialog = page.getByRole('dialog');
      await dialog.locator('input[type="file"]').setInputFiles({
        name: 'uat-theme.json',
        mimeType: 'application/json',
        buffer: Buffer.from(JSON.stringify(theme)),
      });
      await expect(dialog.locator('textarea')).toHaveValue(JSON.stringify(theme));
      await dialog.getByRole('button', { name: '应用', exact: true }).click();
      await expect(page.getByText(/已应用主题/)).toBeVisible();

      await saveDashboard(page, id);
      const payload = await dashboardPayload(page, id);
      const pageDef = payload.dashboards[0];
      expect(pageDef.theme.name).toBe('UAT 主题');
      expect(pageDef.theme.dataColors[0]).toBe('#E66C2C');
      expect(pageDef.theme.titleColor).toBe('#1F2937');
      expect(pageDef.page.background).toBe('#F5F5F5');
      expect(pageDef.page.wallpaper).toBe('#E8EEF7');
    } finally {
      await removeDashboard(page, id);
    }
  });

  test('UAT-EXP-010 恢复默认主题', async ({ page }) => {
    await login(page, 'dash', '/dashboards');
    const id = await createScratchDashboard(page, 'EXP-010', [
      {
        id: 'p1',
        name: '页面 1',
        widgets: [],
        theme: { name: 'UAT 自定义', dataColors: ['#E66C2C'], background: '#F5F5F5' },
        page: {
          width: 0,
          height: 0,
          background: '#F5F5F5',
          backgroundImage: '',
          wallpaper: '#E8EEF7',
          pageFit: 'page',
          gridlines: false,
          lockObjects: false,
        },
      },
    ]);
    try {
      await open(page, `/dashboards/${id}`);
      await page.getByRole('button', { name: '更换主题', exact: true }).click();
      await page.getByRole('button', { name: '恢复默认', exact: true }).click();
      await expect(page.getByText('已恢复默认主题')).toBeVisible();
      // 主题弹窗不会自动关闭，先取消再保存
      await page.getByRole('dialog').getByRole('button', { name: '取消', exact: true }).click();

      await saveDashboard(page, id);
      const payload = await dashboardPayload(page, id);
      expect(payload.dashboards[0].theme, '主题已移除').toBeUndefined();

      // 刷新后仍为默认主题（从服务端重新加载）
      await page.reload();
      await page.waitForLoadState('networkidle');
      await expect(page.getByRole('button', { name: '导入主题', exact: true })).toBeVisible();
    } finally {
      await removeDashboard(page, id);
    }
  });

  test('UAT-EXP-011 页面视图', async ({ page }) => {
    await login(page, 'dash', '/dashboards');
    const id = await createScratchDashboard(page, 'EXP-011');
    try {
      await open(page, `/dashboards/${id}`);
      await page.getByRole('tab', { name: '视图', exact: true }).click();
      await page.getByRole('button', { name: '页面视图', exact: true }).click();
      const options = ['调整到页面大小', '适应宽度', '实际大小'];
      for (const label of options) {
        await expect(page.getByRole('menuitem', { name: label, exact: true })).toBeVisible();
      }
      await page.getByRole('menuitem', { name: '适应宽度', exact: true }).click();
      await saveDashboard(page, id);
      expect((await dashboardPayload(page, id)).dashboards[0].page.pageFit).toBe('width');

      await page.getByRole('button', { name: '页面视图', exact: true }).click();
      await page.getByRole('menuitem', { name: '实际大小', exact: true }).click();
      await saveDashboard(page, id);
      expect((await dashboardPayload(page, id)).dashboards[0].page.pageFit).toBe('actual');
    } finally {
      await removeDashboard(page, id);
    }
  });

  test('UAT-EXP-012 显示开关', async ({ page }) => {
    await login(page, 'dash', '/dashboards');
    const id = await createScratchDashboard(page, 'EXP-012');
    try {
      await open(page, `/dashboards/${id}`);
      await page.getByRole('tab', { name: '视图', exact: true }).click();

      const gridlines = page.getByLabel('网格线', { exact: true });
      const lockObjects = page.getByLabel('锁定对象', { exact: true });
      const syncSlicers = page.getByLabel('同步切片器', { exact: true });
      await expect(gridlines).not.toBeChecked();
      await gridlines.check();
      await expect(gridlines).toBeChecked();
      await lockObjects.check();
      await expect(lockObjects).toBeChecked();
      await syncSlicers.check();
      await expect(syncSlicers).toBeChecked();

      await saveDashboard(page, id);
      const payload = await dashboardPayload(page, id);
      expect(payload.dashboards[0].page.gridlines, '网格线已持久化').toBe(true);
      expect(payload.dashboards[0].page.lockObjects, '锁定对象已持久化').toBe(true);
      expect(payload.syncSlicers, '同步切片器已持久化').toBe(true);
    } finally {
      await removeDashboard(page, id);
    }
  });

  test('UAT-EXP-013 只读页导出', async ({ page }, info) => {
    const manifest = seed();
    await login(page, 'view', `/dashboards/${manifest.dashboardId}/preview`);
    await expect(page.getByText('各区域销售额', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: '保存', exact: true })).toHaveCount(0);
    await expect(page.getByRole('button', { name: '新建图表', exact: true })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'PNG', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'PDF', exact: true })).toBeVisible();
    await shot(page, info, 'UAT-EXP-013', '只读页导出入口');

    const result = await captureDownload(page, () =>
      page.getByRole('button', { name: 'PNG', exact: true }).click(),
    );
    expect(result.name).toMatch(/\.png$/i);
    const size = pngSize(result.file);
    expect(size.width).toBeGreaterThan(300);
    expect(size.height).toBeGreaterThan(200);
  });

  test('UAT-EXP-014 只读页编辑入口', async ({ page }, info) => {
    await login(page, 'dash', '/dashboards');
    const id = await createScratchDashboard(page, 'EXP-014');
    try {
      await open(page, `/dashboards/${id}/preview`);
      await expect(page.getByRole('button', { name: '保存', exact: true })).toHaveCount(0);
      await shot(page, info, 'UAT-EXP-014', '只读预览页');
      await page.getByRole('link', { name: '编辑', exact: true }).click();
      await page.waitForURL(new RegExp(`/dashboards/${id}$`));
      await expect(page.getByRole('button', { name: '保存', exact: true })).toBeVisible();
      await expect(page.getByRole('button', { name: 'AI 生成', exact: true })).toBeVisible();

      // 修改并保存成功，证明编辑入口可用
      await page.getByRole('tab', { name: '视图', exact: true }).click();
      await page.getByLabel('网格线', { exact: true }).check();
      await saveDashboard(page, id);
      expect((await dashboardPayload(page, id)).dashboards[0].page.gridlines).toBe(true);
    } finally {
      await removeDashboard(page, id);
    }
  });

  test('UAT-EXP-015 跨浏览器导出', async () => {
    // 本地 UAT 运行固定使用系统 Chrome 通道，无法在同一脚本内切换 Safari。
    test.skip(true, '跨浏览器用例需 Safari 手工执行：脚本仅覆盖 Chrome 通道');
  });
});
