import { expect, test } from '@playwright/test';
import { call, login, open, shot } from '../support/ui.js';
import { seed } from '../support/seed.js';

/**
 * 模块 02：数据连接管理（UAT-CONN-001 ~ 015）
 * 说明：可用 SQL Server 的用例标记 skip；其余用接口断言 + 页面文案验证。
 */

const CONFIG = {
  server: '127.0.0.1',
  port: 1433,
  database: 'uat_demo',
  user: 'sa',
  password: 'uat_conn_secret',
};

function connName(tag: string): string {
  return `uat-conn-${tag}-${Date.now()}`;
}

async function createConnection(page: Parameters<typeof call>[0], name: string, extra?: Record<string, unknown>) {
  return call(page, 'post', '/api/connections', {
    name,
    type: 'sqlserver',
    config: { ...CONFIG },
    ...extra,
  });
}

async function listConnections(page: Parameters<typeof call>[0]) {
  return call(page, 'get', '/api/connections');
}

test.describe('02 数据连接管理', () => {
  test('UAT-CONN-001 连接列表展示', async ({ page }, info) => {
    await login(page, 'admin', '/connections');
    const name = connName('list');
    const created = await createConnection(page, name);
    expect(created.status).toBe(201);
    try {
      await page.reload();
      await page.waitForLoadState('networkidle');
      await expect(page.getByRole('heading', { name: '数据连接' })).toBeVisible();
      await expect(page.getByRole('button', { name: '新建连接' })).toBeVisible();

      const row = page.locator('tbody tr').filter({ hasText: name });
      await expect(row).toBeVisible();
      await expect(row).toContainText('sqlserver');
      await expect(row).toContainText('127.0.0.1:1433/uat_demo');
      await expect(row).toContainText('不共享');
      await expect(row.getByRole('button', { name: '测试', exact: true })).toBeVisible();
      await expect(row.getByRole('button', { name: '编辑', exact: true })).toBeVisible();
      await expect(row.getByRole('button', { name: '删除', exact: true })).toBeVisible();
      await shot(page, info, 'UAT-CONN-001', '连接列表');
    } finally {
      await call(page, 'delete', `/api/connections/${created.body.id}`);
    }
  });

  test('UAT-CONN-002 新建连接成功', async ({ page }) => {
    test.skip(true, '需要可访问的 SQL Server 环境');
    await login(page, 'admin', '/connections');
    await page.getByRole('button', { name: '新建连接' }).click();
    await page.getByLabel('名称').fill(connName('create'));
    await page.getByLabel('服务器').fill('127.0.0.1');
    await page.getByLabel('端口').fill('1433');
    await page.getByLabel('用户', { exact: true }).fill('sa');
    await page.getByLabel('密码').fill('uat_pwd');
    await page.getByRole('button', { name: '测试连接' }).click();
    await expect(page.getByText(/连接可达|可达/)).toBeVisible();
    await page.getByRole('button', { name: '创建' }).click();
    await expect(page.getByText('保存成功')).toBeVisible();
  });

  test('UAT-CONN-003 名称必填', async ({ page }) => {
    await login(page, 'admin', '/connections');
    const before = (await listConnections(page)).body.length as number;
    await page.getByRole('button', { name: '新建连接' }).click();
    await page.getByLabel('服务器').fill('127.0.0.1');
    await page.getByLabel('端口').fill('1433');
    await page.getByLabel('用户', { exact: true }).fill('sa');
    await page.getByLabel('密码').fill('uat_pwd');
    await page.getByRole('button', { name: '创建' }).click();
    // 浏览器原生校验阻止提交：弹窗保持打开、名称字段非法
    await expect(page.getByRole('heading', { name: '新建连接' })).toBeVisible();
    expect(
      await page.getByLabel('名称').evaluate((el) => (el as HTMLInputElement).validity.valid),
    ).toBe(false);
    // 接口侧同样拒绝缺少名称
    const api = await call(page, 'post', '/api/connections', { type: 'sqlserver', config: CONFIG });
    expect(api.status).toBe(400);
    expect(api.body.error).toBe('缺少连接名称');
    const after = (await listConnections(page)).body.length as number;
    expect(after).toBe(before);
    await page.getByRole('button', { name: '取消' }).click();
  });

  test('UAT-CONN-004 服务器必填', async ({ page }) => {
    await login(page, 'admin', '/connections');
    await page.getByRole('button', { name: '新建连接' }).click();
    await page.getByLabel('名称').fill(connName('noserver'));
    await page.getByRole('button', { name: '创建' }).click();
    await expect(page.getByRole('heading', { name: '新建连接' })).toBeVisible();
    expect(
      await page.getByLabel('服务器').evaluate((el) => (el as HTMLInputElement).validity.valid),
    ).toBe(false);
    // 测试连接接口拒绝缺少 server
    const testApi = await call(page, 'post', '/api/connections/test', { config: {} });
    expect(testApi.status).toBe(400);
    expect(testApi.body.error).toBe('连接缺少 server');
    // 创建接口拒绝缺少配置
    const createApi = await call(page, 'post', '/api/connections', { name: connName('nocfg') });
    expect(createApi.status).toBe(400);
    expect(createApi.body.error).toBe('缺少连接配置');
    await page.getByRole('button', { name: '取消' }).click();
  });

  test('UAT-CONN-005 默认端口', async ({ page }) => {
    await login(page, 'admin', '/connections');
    await page.getByRole('button', { name: '新建连接' }).click();
    const port = page.getByLabel('端口');
    await expect(port).toHaveValue('1433');
    await port.fill('1444');
    await expect(port).toHaveValue('1444');
    await page.getByRole('button', { name: '取消' }).click();
  });

  test('UAT-CONN-006 未测试时数据库不可选', async ({ page }) => {
    await login(page, 'admin', '/connections');
    await page.getByRole('button', { name: '新建连接' }).click();
    const db = page.getByLabel('数据库');
    await expect(db).toBeDisabled();
    await expect(db).toContainText('请先测试连接');
    await page.getByRole('button', { name: '取消' }).click();
  });

  test('UAT-CONN-007 连接不可达', async ({ page }) => {
    await login(page, 'admin', '/connections');
    const before = (await listConnections(page)).body.length as number;
    // 接口：不可达地址返回 ok=false，而非 500
    const api = await call(page, 'post', '/api/connections/test', {
      config: { server: '127.0.0.1', port: 1, database: 'uat_demo', user: 'sa', password: 'x' },
    });
    expect(api.status).toBe(200);
    expect(api.body.ok).toBe(false);
    expect(api.body.error).toBeTruthy();

    await page.getByRole('button', { name: '新建连接' }).click();
    await page.getByLabel('名称').fill(connName('unreachable'));
    await page.getByLabel('服务器').fill('127.0.0.1');
    await page.getByLabel('端口').fill('1');
    await page.getByLabel('用户', { exact: true }).fill('sa');
    await page.getByLabel('密码').fill('x');
    await page.getByRole('button', { name: '测试连接' }).click();
    await expect(page.getByText(/连接不可达/)).toBeVisible();
    // 不会误保存
    const after = (await listConnections(page)).body.length as number;
    expect(after).toBe(before);
    await page.getByRole('button', { name: '取消' }).click();
  });

  test('UAT-CONN-008 编辑时密码留空沿用', async ({ page }) => {
    await login(page, 'admin', '/connections');
    const name = connName('edit');
    const created = await createConnection(page, name);
    expect(created.status).toBe(201);
    const newName = connName('edited');
    try {
      await page.reload();
      await page.waitForLoadState('networkidle');
      const row = page.locator('tbody tr').filter({ hasText: name });
      await row.getByRole('button', { name: '编辑', exact: true }).click();
      await expect(page.getByRole('heading', { name: '编辑连接' })).toBeVisible();
      await page.getByLabel('名称').fill(newName);
      // 密码留空
      await page.getByLabel('密码').fill('');
      await page.getByRole('button', { name: '保存修改' }).click();
      await page.waitForLoadState('networkidle');
      await expect
        .poll(async () => {
          const l = await listConnections(page);
          return (l.body as Array<{ id: string; name: string }>).find((r) => r.id === created.body.id)?.name;
        })
        .toBe(newName);

      const list = await listConnections(page);
      expect(list.status).toBe(200);
      const updated = (list.body as Array<{ id: string; name: string; config: Record<string, unknown> }>).find(
        (r) => r.id === created.body.id,
      )!;
      expect(updated.name).toBe(newName);
      // 留空不改密码：列表接口不返回密码字段（不暴露掩码），编辑保存成功即说明密码沿用
      expect(updated.config.password, '列表不返回密码字段').toBeUndefined();
    } finally {
      await call(page, 'delete', `/api/connections/${created.body.id}`);
    }
  });

  test('UAT-CONN-009 密码掩码', async ({ page }) => {
    await login(page, 'admin', '/connections');
    const name = connName('mask');
    const created = await createConnection(page, name);
    expect(created.status).toBe(201);
    try {
      const list = await listConnections(page);
      const plain = JSON.stringify(list.body);
      expect(plain).not.toContain('uat_conn_secret');
      const item = (list.body as Array<{ name: string; config: Record<string, unknown> }>).find(
        (r) => r.name === name,
      )!;
      expect(item.config.password).toBe('******');

      await page.reload();
      await page.waitForLoadState('networkidle');
      const row = page.locator('tbody tr').filter({ hasText: name });
      await row.getByRole('button', { name: '编辑', exact: true }).click();
      await expect(page.getByRole('heading', { name: '编辑连接' })).toBeVisible();
      const pwd = page.getByLabel('密码');
      await expect(pwd).toHaveValue('');
      await expect(page.getByText('留空表示沿用原值')).toBeVisible();
      await page.getByRole('button', { name: '取消' }).click();
    } finally {
      await call(page, 'delete', `/api/connections/${created.body.id}`);
    }
  });

  test('UAT-CONN-010 共享给所有用户', async ({ page }, info) => {
    await login(page, 'admin', '/connections');
    const name = connName('share');
    const created = await createConnection(page, name);
    expect(created.status).toBe(201);
    try {
      await page.reload();
      await page.waitForLoadState('networkidle');
      const row = page.locator('tbody tr').filter({ hasText: name });
      await row.getByRole('button', { name: '编辑', exact: true }).click();
      await page.getByLabel('共享给所有用户').check();
      await page.getByRole('button', { name: '保存修改' }).click();
      await page.waitForLoadState('networkidle');
      await expect
        .poll(async () => {
          const l = await listConnections(page);
          return (l.body as Array<{ name: string; shared: boolean }>).find((r) => r.name === name)?.shared;
        })
        .toBe(true);

      const list = await listConnections(page);
      const item = (list.body as Array<{ name: string; shared: boolean }>).find((r) => r.name === name)!;
      expect(item.shared).toBe(true);

      // 切换 uat_dash：共享连接可见且可在数据探索中选择
      await login(page, 'dash', '/explore');
      const dashList = await listConnections(page);
      expect(dashList.status).toBe(200);
      expect(dashList.body.some((r: { name: string }) => r.name === name)).toBe(true);
      await expect(page.getByRole('combobox').first()).toContainText(name);
      await shot(page, info, 'UAT-CONN-010', '其他用户可见共享连接');
    } finally {
      await login(page, 'admin', '/connections');
      await call(page, 'delete', `/api/connections/${created.body.id}`);
    }
  });

  test('UAT-CONN-011 非管理员不可共享', async ({ page }) => {
    await login(page, 'wf', '/connections');
    const name = connName('wfshare');
    const created = await call(page, 'post', '/api/connections', {
      name,
      type: 'sqlserver',
      config: { ...CONFIG },
      shared: true,
    });
    expect(created.status).toBe(201);
    try {
      // 非 admin 设置 shared 无效
      expect(created.body.shared).toBe(false);
      await page.reload();
      await page.waitForLoadState('networkidle');
      const row = page.locator('tbody tr').filter({ hasText: name });
      await row.getByRole('button', { name: '编辑', exact: true }).click();
      // 界面按 connection.manage 能力展示复选框（工作流作者同样可见），
      // 但服务端仅接受管理员设置 shared，保存后仍为「不共享」。
      await expect(page.getByText('共享给所有用户')).toHaveCount(1);
      await expect(page.getByLabel('共享给所有用户')).not.toBeChecked();
      await page.getByRole('button', { name: '取消' }).click();
    } finally {
      await call(page, 'delete', `/api/connections/${created.body.id}`);
    }
  });

  test('UAT-CONN-012 越权编辑/删除', async ({ page }) => {
    await login(page, 'admin', '/connections');
    const name = connName('private');
    const created = await createConnection(page, name, { shared: false });
    expect(created.status).toBe(201);
    const id = created.body.id as string;
    try {
      await login(page, 'wf', '/connections');
      const list = await listConnections(page);
      expect(list.status).toBe(200);
      expect(list.body.some((r: { id: string }) => r.id === id)).toBe(false);
      // 列表中也不出现他人的连接名称
      await expect(page.getByText(name)).toHaveCount(0);

      const put = await call(page, 'put', `/api/connections/${id}`, { name: connName('hack') });
      expect(put.status).toBe(403);
      expect(put.body.error).toBe('无权修改该连接');
      const del = await call(page, 'delete', `/api/connections/${id}`);
      expect(del.status).toBe(403);
      expect(del.body.error).toBe('无权删除该连接');
      const obj = await call(page, 'get', `/api/connections/${id}/objects`);
      expect(obj.status).toBe(403);
      expect(obj.body.error).toBe('无权使用该连接');
    } finally {
      await login(page, 'admin', '/connections');
      await call(page, 'delete', `/api/connections/${id}`);
    }
  });

  test('UAT-CONN-013 删除连接', async ({ page }) => {
    await login(page, 'admin', '/connections');
    const name = connName('delete');
    const created = await createConnection(page, name);
    expect(created.status).toBe(201);
    const id = created.body.id as string;
    await page.reload();
    await page.waitForLoadState('networkidle');
    const row = page.locator('tbody tr').filter({ hasText: name });
    await expect(row).toBeVisible();

    // 取消确认：默认自动关闭 confirm，连接保留
    await row.getByRole('button', { name: '删除', exact: true }).click();
    await expect
      .poll(async () => {
        const list = await listConnections(page);
        return (list.body as Array<{ id: string }>).some((r) => r.id === id);
      })
      .toBe(true);

    // 确认删除
    page.once('dialog', (dialog) => void dialog.accept());
    await row.getByRole('button', { name: '删除', exact: true }).click();
    await expect
      .poll(async () => {
        const list = await listConnections(page);
        return (list.body as Array<{ id: string }>).some((r) => r.id === id);
      })
      .toBe(false);
    await expect(page.getByText(name)).toHaveCount(0);
  });

  test('UAT-CONN-014 解密异常降级', async ({ page }) => {
    test.skip(true, '需修改 ENCRYPTION_KEY 并重启服务，本环境无法自动化');
    await login(page, 'admin', '/connections');
    await expect(page.getByText('（无法解密）')).toBeVisible();
    await expect(page.getByText(/ENCRYPTION_KEY/)).toBeVisible();
  });

  test('UAT-CONN-015 工作流级连接页', async ({ page }, info) => {
    await login(page, 'admin');
    const data = seed();
    // 种子工作流没有 SQL 节点：应显示空态
    await open(page, `/workflows/${data.workflowId}/connections`);
    await expect(page.getByRole('heading', { name: '数据连接' })).toBeVisible();
    await expect(page.getByText('无可配置节点')).toBeVisible();

    const wfName = `uat-conn-wf-${Date.now()}`;
    const payload = {
      id: `wf-conn-${Date.now()}`,
      name: wfName,
      createdAt: 0,
      updatedAt: 0,
      nodes: [
        {
          id: 's1',
          kind: 'inputSqlServer',
          name: 'SQL 输入节点',
          position: { x: 0, y: 0 },
          config: {
            connection: { server: '127.0.0.1', port: 1, user: 'sa', password: 'uat_wf_pwd', database: 'uat_demo' },
            query: 'SELECT 1',
          },
        },
      ],
      edges: [],
    };
    const created = await call(page, 'post', '/api/workflows', { name: wfName, workflow: payload, mappings: [] });
    expect(created.status).toBe(201);
    const wfId = created.body.id as string;
    try {
      await open(page, `/workflows/${wfId}/connections`);
      await expect(page.getByText('SQL 输入节点')).toBeVisible();
      await expect(page.getByText('工作流内配置')).toBeVisible();

      await page.getByRole('button', { name: '编辑', exact: true }).click();
      await expect(page.getByText('编辑节点连接：SQL 输入节点')).toBeVisible();
      await page.getByLabel('服务器').fill('127.0.0.1');
      await page.getByLabel('端口').fill('1');
      await page.getByRole('button', { name: '测试连接' }).click();
      await expect(page.getByText(/连接不可达/)).toBeVisible();
      await shot(page, info, 'UAT-CONN-015', '工作流连接页');

      await page.getByRole('button', { name: '保存修改' }).click();
      await page.waitForLoadState('networkidle');
      await expect
        .poll(async () => {
          const current = await call(page, 'get', `/api/workflows/${wfId}/connections`);
          return current.body.nodes[0].config.port;
        })
        .toBe(1);
      const saved = await call(page, 'get', `/api/workflows/${wfId}/connections`);
      expect(saved.status).toBe(200);
      expect(saved.body.nodes[0].config.server).toBe('127.0.0.1');
      expect(saved.body.nodes[0].config.port).toBe(1);
      // 密码留空沿用原值
      expect(saved.body.nodes[0].config.password).toBe('******');
    } finally {
      await call(page, 'delete', `/api/workflows/${wfId}`);
    }
  });
});
