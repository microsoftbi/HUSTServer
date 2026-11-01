import fs from 'node:fs';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { call, login, shot } from '../support/ui.js';

/**
 * 模块 08：资源库（UAT-RES-001 ~ 016）
 * 说明：上传使用 fixtures/sales.csv，接口走 multipart（字段 path + file）；每个用例使用唯一目录并在末尾清理。
 */

function fixture(name: string): Buffer {
  return fs.readFileSync(path.resolve('fixtures', name));
}

function uniq(tag: string): string {
  return `uat-res-${tag}-${Date.now()}`;
}

async function upload(
  page: Page,
  dir: string,
  name: string,
  buffer: Buffer = fixture('sales.csv'),
): Promise<{ status: number; body: any }> {
  const res = await page.request.post('/api/resources/files', {
    multipart: {
      path: dir,
      file: { name, mimeType: 'text/csv', buffer },
    },
  });
  const body = await res.json().catch(() => null);
  return { status: res.status(), body };
}

async function listDir(page: Page, dir = ''): Promise<{ status: number; body: any }> {
  return call(page, 'get', `/api/resources?path=${encodeURIComponent(dir)}`);
}

async function makeFolder(page: Page, name: string): Promise<{ status: number; body: any }> {
  return call(page, 'post', '/api/resources/folders', { path: '', name });
}

async function removeFolder(page: Page, dir: string): Promise<void> {
  await call(page, 'delete', `/api/resources/folders?path=${encodeURIComponent(dir)}`);
}

async function gotoFolder(page: Page, name: string): Promise<void> {
  await page.getByRole('button', { name, exact: true }).click();
  await page.waitForLoadState('networkidle');
}

test.describe('08 资源库', () => {
  test('UAT-RES-001 资源库初始状态', async ({ page }, info) => {
    await login(page, 'wf', '/resources');
    await expect(page.getByRole('heading', { name: '资源库' })).toBeVisible();
    await expect(page.getByText('目录', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: '新建文件夹' })).toBeVisible();
    await expect(page.getByRole('button', { name: '上传文件' })).toBeVisible();
    await expect(page.getByRole('button', { name: '图标' })).toBeVisible();
    await expect(page.getByRole('button', { name: '列表' })).toBeVisible();
    await expect(page.getByText(/sales\.csv/)).toBeVisible();
    await expect(page.getByText(/customers\.csv/)).toBeVisible();

    const list = await listDir(page);
    expect(list.status).toBe(200);
    expect(list.body.entries.some((e: { name: string }) => e.name === 'sales.csv')).toBe(true);
    expect(list.body.entries.some((e: { name: string }) => e.name === 'customers.csv')).toBe(true);
    await shot(page, info, 'UAT-RES-001', '资源库根目录');
  });

  test('UAT-RES-002 新建文件夹', async ({ page }) => {
    await login(page, 'wf', '/resources');
    const top = uniq('002');
    const dir = `${top}/sub`;
    try {
      // 支持 / 创建多级目录
      const created = await makeFolder(page, dir);
      expect(created.status).toBe(201);
      expect(created.body.path).toBe(dir);

      const tree = await call(page, 'get', '/api/resources/folders/tree');
      expect(tree.status).toBe(200);
      const node = tree.body.folders.find((f: { name: string }) => f.name === top);
      expect(node).toBeTruthy();
      expect(node.children.map((c: { name: string }) => c.name)).toContain('sub');

      const parentList = await listDir(page, top);
      expect(parentList.status).toBe(200);
      expect(parentList.body.entries.map((e: { name: string }) => e.name)).toContain('sub');

      // UI 目录树出现新层级
      await page.reload();
      await page.waitForLoadState('networkidle');
      await expect(page.getByRole('button', { name: top, exact: true })).toBeVisible();
      await gotoFolder(page, top);
      await expect(page.getByText('sub', { exact: true }).first()).toBeVisible();
    } finally {
      await removeFolder(page, top);
    }
  });

  test('UAT-RES-003 上传文件', async ({ page }, info) => {
    await login(page, 'wf', '/resources');
    const dir = uniq('003');
    try {
      expect((await makeFolder(page, dir)).status).toBe(201);
      const one = await upload(page, dir, 'sales.csv');
      expect(one.status).toBe(201);
      expect(one.body.size).toBeGreaterThan(0);
      const two = await upload(page, dir, 'customers.csv', fixture('customers.csv'));
      expect(two.status).toBe(201);
      expect(two.body.size).toBeGreaterThan(0);

      const list = await listDir(page, dir);
      expect(list.status).toBe(200);
      const files = list.body.entries.filter((e: { kind: string }) => e.kind === 'file');
      expect(files.map((f: { name: string }) => f.name).sort()).toEqual(['customers.csv', 'sales.csv']);
      expect(files.every((f: { size: number }) => f.size > 0)).toBe(true);

      await page.reload();
      await page.waitForLoadState('networkidle');
      await gotoFolder(page, dir);
      await expect(page.getByText(/sales\.csv/)).toBeVisible();
      await expect(page.getByText(/customers\.csv/)).toBeVisible();
      await shot(page, info, 'UAT-RES-003', '上传后的目录');
    } finally {
      await removeFolder(page, dir);
    }
  });

  test('UAT-RES-004 上传类型限制', async ({ page }) => {
    await login(page, 'wf', '/resources');
    const name = `${uniq('004')}.txt`;
    const res = await upload(page, '', name);
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('仅支持 csv / xlsx / xls 文件');
    // 不产生文件
    const list = await listDir(page);
    expect(list.body.entries.some((e: { name: string }) => e.name === name)).toBe(false);
  });

  test('UAT-RES-005 同名上传', async ({ page }) => {
    await login(page, 'wf', '/resources');
    const dir = uniq('005');
    try {
      expect((await makeFolder(page, dir)).status).toBe(201);
      const first = await upload(page, dir, 'sales.csv');
      expect(first.status).toBe(201);
      const second = await upload(page, dir, 'sales.csv');
      expect(second.status).toBe(409);
      expect(second.body.error).toBe('同名文件已存在');

      // 原文件未被覆盖
      const dl = await page.request.get(
        `/api/resources/files/download?path=${encodeURIComponent(`${dir}/sales.csv`)}`,
      );
      expect(dl.status()).toBe(200);
      expect(Buffer.from(await dl.body()).equals(fixture('sales.csv'))).toBe(true);
    } finally {
      await removeFolder(page, dir);
    }
  });

  test('UAT-RES-006 下载文件', async ({ page }, info) => {
    await login(page, 'wf', '/resources');
    const dir = uniq('006');
    try {
      expect((await makeFolder(page, dir)).status).toBe(201);
      expect((await upload(page, dir, 'customers.csv', fixture('customers.csv'))).status).toBe(201);

      const dl = await page.request.get(
        `/api/resources/files/download?path=${encodeURIComponent(`${dir}/customers.csv`)}`,
      );
      expect(dl.status()).toBe(200);
      expect(dl.headers()['content-disposition']).toContain(encodeURIComponent('customers.csv'));
      expect(Buffer.from(await dl.body()).equals(fixture('customers.csv'))).toBe(true);

      await page.reload();
      await page.waitForLoadState('networkidle');
      await gotoFolder(page, dir);
      await page.getByRole('button', { name: '列表' }).click();
      const row = page.locator('table tbody tr').filter({ hasText: 'customers.csv' });
      const [download] = await Promise.all([
        page.waitForEvent('download'),
        row.getByRole('button', { name: '下载' }).click(),
      ]);
      expect(download.suggestedFilename()).toBe('customers.csv');
      await shot(page, info, 'UAT-RES-006', '列表视图下载');
    } finally {
      await removeFolder(page, dir);
    }
  });

  test('UAT-RES-007 重命名', async ({ page }) => {
    await login(page, 'wf', '/resources');
    const dir = uniq('007');
    try {
      expect((await makeFolder(page, dir)).status).toBe(201);
      expect((await upload(page, dir, 'a.csv')).status).toBe(201);
      expect((await upload(page, dir, 'b.csv')).status).toBe(201);

      // 重名冲突：保持原名
      const conflict = await call(page, 'patch', '/api/resources/files', {
        path: `${dir}/a.csv`,
        name: 'b.csv',
      });
      expect(conflict.status).toBe(409);
      expect(conflict.body.error).toBe('同名文件夹或文件已存在');
      const list = await listDir(page, dir);
      expect(list.body.entries.map((e: { name: string }) => e.name)).toContain('a.csv');

      // UI 重命名冲突提示
      await page.reload();
      await page.waitForLoadState('networkidle');
      await gotoFolder(page, dir);
      await page.getByRole('button', { name: '列表' }).click();
      const row = page.locator('table tbody tr').filter({ hasText: 'a.csv' });
      await row.getByRole('button', { name: '重命名' }).click();
      const modal = page.locator('div.fixed.inset-0');
      await expect(modal.getByText('原名称：a.csv')).toBeVisible();
      await modal.getByLabel('名称').fill('b.csv');
      await modal.getByRole('button', { name: '保存' }).click();
      await expect(page.getByText('同名文件夹或文件已存在')).toBeVisible();
      await modal.getByRole('button', { name: '取消' }).click();

      // 正常重命名
      const ok = await call(page, 'patch', '/api/resources/files', {
        path: `${dir}/a.csv`,
        name: 'c.csv',
      });
      expect(ok.status).toBe(200);
      expect(ok.body.path).toBe(`${dir}/c.csv`);
      const after = await listDir(page, dir);
      const names = after.body.entries.map((e: { name: string }) => e.name);
      expect(names).toContain('c.csv');
      expect(names).not.toContain('a.csv');
    } finally {
      await removeFolder(page, dir);
    }
  });

  test('UAT-RES-008 拖拽移动', async ({ page }) => {
    await login(page, 'wf', '/resources');
    const base = uniq('008');
    const src = `${base}/src`;
    const dst = `${base}/dst`;
    try {
      expect((await makeFolder(page, `${base}/src`)).status).toBe(201);
      expect((await makeFolder(page, `${base}/dst`)).status).toBe(201);
      expect((await upload(page, src, 'sales.csv')).status).toBe(201);

      const moved = await call(page, 'post', '/api/resources/move', {
        from: `${src}/sales.csv`,
        to: dst,
      });
      expect(moved.status).toBe(200);
      expect(moved.body.path).toBe(`${dst}/sales.csv`);

      const srcList = await listDir(page, src);
      expect(srcList.body.entries.map((e: { name: string }) => e.name)).not.toContain('sales.csv');
      const dstList = await listDir(page, dst);
      expect(dstList.body.entries.map((e: { name: string }) => e.name)).toContain('sales.csv');

      // 刷新后位置保持
      await page.reload();
      await page.waitForLoadState('networkidle');
      await gotoFolder(page, base);
      await page.getByRole('button', { name: '列表' }).click();
      const row = page.locator('table tbody tr').filter({ hasText: 'dst' });
      await expect(row).toBeVisible();
      // 通过行内「打开」按钮进入子目录（双击行在此环境不稳定）
      await row.getByRole('button', { name: '打开', exact: true }).click();
      await expect(page.getByText(/sales\.csv/)).toBeVisible();
    } finally {
      await removeFolder(page, base);
    }
  });

  test('UAT-RES-009 非法移动', async ({ page }) => {
    await login(page, 'wf', '/resources');
    const base = uniq('009');
    try {
      expect((await makeFolder(page, `${base}/sub`)).status).toBe(201);

      const intoSelf = await call(page, 'post', '/api/resources/move', { from: base, to: base });
      expect(intoSelf.status).toBe(400);
      expect(intoSelf.body.error).toBe('不能移动到自身或其子目录');
      const intoChild = await call(page, 'post', '/api/resources/move', {
        from: base,
        to: `${base}/sub`,
      });
      expect(intoChild.status).toBe(400);
      expect(intoChild.body.error).toBe('不能移动到自身或其子目录');
      const rootMove = await call(page, 'post', '/api/resources/move', { from: '', to: base });
      expect(rootMove.status).toBe(400);
      expect(rootMove.body.error).toBe('不能移动根目录');
      const missing = await call(page, 'post', '/api/resources/move', {
        from: base,
        to: `${base}-missing`,
      });
      expect(missing.status).toBe(404);
      expect(missing.body.error).toBe('目标目录不存在');

      // 目录结构未被破坏
      const tree = await call(page, 'get', '/api/resources/folders/tree');
      const node = tree.body.folders.find((f: { name: string }) => f.name === base);
      expect(node.children.map((c: { name: string }) => c.name)).toContain('sub');
    } finally {
      await removeFolder(page, base);
    }
  });

  test('UAT-RES-010 删除文件', async ({ page }) => {
    await login(page, 'wf', '/resources');
    const dir = uniq('010');
    try {
      expect((await makeFolder(page, dir)).status).toBe(201);
      expect((await upload(page, dir, 'x.csv')).status).toBe(201);
      expect((await upload(page, dir, 'y.csv')).status).toBe(201);

      await page.reload();
      await page.waitForLoadState('networkidle');
      await gotoFolder(page, dir);
      await page.getByRole('button', { name: '列表' }).click();
      const row = page.locator('table tbody tr').filter({ hasText: 'x.csv' });
      const modal = page.locator('div.fixed.inset-0');

      // 取消确认时保留
      await row.getByRole('button', { name: '删除' }).click();
      await expect(modal.getByText('确定删除文件「x.csv」？')).toBeVisible();
      await modal.getByRole('button', { name: '取消' }).click();
      const still = await listDir(page, dir);
      expect(still.body.entries.map((e: { name: string }) => e.name)).toContain('x.csv');

      // 确认后删除
      await row.getByRole('button', { name: '删除' }).click();
      await expect(modal.getByText('确定删除文件「x.csv」？')).toBeVisible();
      await modal.getByRole('button', { name: '删除' }).click();
      await expect
        .poll(async () => {
          const list = await listDir(page, dir);
          return (list.body.entries as Array<{ name: string }>).some((e) => e.name === 'x.csv');
        })
        .toBe(false);
      await expect(page.getByText('x.csv', { exact: true })).toHaveCount(0);
    } finally {
      await removeFolder(page, dir);
    }
  });

  test('UAT-RES-011 删除文件夹', async ({ page }) => {
    await login(page, 'wf', '/resources');
    const dir = uniq('011');
    try {
      expect((await makeFolder(page, `${dir}/sub`)).status).toBe(201);
      expect((await upload(page, `${dir}/sub`, 'sales.csv')).status).toBe(201);

      await page.reload();
      await page.waitForLoadState('networkidle');
      await page.getByRole('button', { name: '列表' }).click();
      const row = page.locator('table tbody tr').filter({ hasText: dir });
      const modal = page.locator('div.fixed.inset-0');
      await row.getByRole('button', { name: '删除' }).click();
      await expect(modal.getByText(/确定删除文件夹（含其下全部内容）「/)).toBeVisible();
      await modal.getByRole('button', { name: '删除' }).click();

      await expect
        .poll(async () => {
          const list = await listDir(page, dir);
          return list.status;
        })
        .toBe(404);
      const root = await listDir(page);
      expect(root.body.entries.map((e: { name: string }) => e.name)).not.toContain(dir);
    } finally {
      await removeFolder(page, dir);
    }
  });

  test('UAT-RES-012 多选操作', async ({ page }) => {
    await login(page, 'wf', '/resources');
    const dir = uniq('012');
    try {
      expect((await makeFolder(page, dir)).status).toBe(201);
      for (const name of ['a.csv', 'b.csv', 'c.csv']) {
        expect((await upload(page, dir, name)).status).toBe(201);
      }
      await page.reload();
      await page.waitForLoadState('networkidle');
      await gotoFolder(page, dir);
      await page.getByRole('button', { name: '列表' }).click();
      const rows = page.locator('table tbody tr');
      expect(await rows.count()).toBe(3);

      // Shift 连选
      await rows.nth(0).click();
      await rows.nth(2).click({ modifiers: ['Shift'] });
      await expect(page.getByText('已选 3 项')).toBeVisible();
      // ⌘ 追加点选切换
      await rows.nth(1).click({ modifiers: ['Meta'] });
      await expect(page.getByText('已选 2 项')).toBeVisible();

      // 批量删除选中项
      await rows.nth(0).click({ button: 'right' });
      await page.getByRole('button', { name: '删除选中的 2 项' }).click();
      const modal = page.locator('div.fixed.inset-0');
      await expect(modal.getByText(/确定删除选中的 2 项/)).toBeVisible();
      await modal.getByRole('button', { name: '删除' }).click();

      await expect
        .poll(async () => {
          const list = await listDir(page, dir);
          return (list.body.entries as Array<{ name: string }>).map((e) => e.name);
        })
        .toEqual(['b.csv']);
    } finally {
      await removeFolder(page, dir);
    }
  });

  test('UAT-RES-013 视图切换', async ({ page }) => {
    await login(page, 'wf', '/resources');
    const dir = uniq('013');
    try {
      expect((await makeFolder(page, dir)).status).toBe(201);
      expect((await upload(page, dir, 'a.csv')).status).toBe(201);
      expect((await upload(page, dir, 'b.csv')).status).toBe(201);

      await page.reload();
      await page.waitForLoadState('networkidle');
      await gotoFolder(page, dir);
      // 图标视图
      await expect(page.getByText(/a\.csv/)).toBeVisible();
      // 列表视图显示名称/大小/修改时间
      await page.getByRole('button', { name: '列表' }).click();
      await expect(page.getByRole('columnheader', { name: '名称' })).toBeVisible();
      await expect(page.getByRole('columnheader', { name: '大小' })).toBeVisible();
      await expect(page.getByRole('columnheader', { name: '修改时间' })).toBeVisible();
      await expect(page.getByRole('columnheader', { name: '操作' })).toBeVisible();
      // 切回图标后仍可切回列表
      await page.getByRole('button', { name: '图标' }).click();
      await expect(page.getByRole('columnheader', { name: '名称' })).toHaveCount(0);
      await page.getByRole('button', { name: '列表' }).click();
      await expect(page.getByRole('columnheader', { name: '名称' })).toBeVisible();
    } finally {
      await removeFolder(page, dir);
    }
  });

  test('UAT-RES-014 路径越界', async ({ page }) => {
    await login(page, 'wf', '/resources');
    const list = await listDir(page, '../outside');
    expect(list.status).toBe(400);
    expect(list.body.error).toContain('资源路径越界');

    const dl = await page.request.get(
      `/api/resources/files/download?path=${encodeURIComponent('../outside.csv')}`,
    );
    expect(dl.status()).toBe(400);
    const body = await dl.json();
    expect(body.error).toContain('资源路径越界');

    const move = await call(page, 'post', '/api/resources/move', { from: '../outside', to: '' });
    expect(move.status).toBe(400);
    expect(move.body.error).toContain('资源路径越界');
  });

  test('UAT-RES-015 上传大小上限', async ({ page }) => {
    test.skip(true, '需要构造超过 200MB 的文件，UAT 环境不执行大文件上传');
    await login(page, 'wf', '/resources');
    const big = Buffer.alloc(200 * 1024 * 1024 + 1);
    const res = await upload(page, '', `${uniq('015')}.csv`, big);
    expect(res.status).toBe(413);
  });

  test('UAT-RES-016 权限差异', async ({ page }) => {
    await login(page, 'dash', '/resources');
    await expect(page.getByText('无权访问。')).toBeVisible();
    await expect(page.getByRole('link', { name: '资源管理', exact: true })).toHaveCount(0);
    // 仪表板作者仍可读取资源库文件（dataset 选择需要）
    const list = await call(page, 'get', '/api/resources');
    expect(list.status).toBe(200);
    expect(list.body.entries.some((e: { name: string }) => e.name === 'sales.csv')).toBe(true);
    const tree = await call(page, 'get', '/api/resources/tree');
    expect(tree.status).toBe(200);
    expect(tree.body.files.some((f: { name: string }) => f.name === 'sales.csv')).toBe(true);
    // 但无 resources 能力不可写
    const folder = await call(page, 'post', '/api/resources/folders', { path: '', name: uniq('016') });
    expect(folder.status).toBe(403);
  });
});
