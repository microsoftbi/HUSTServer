import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { PASSWORD, call, login, shot } from '../support/ui.js';

/**
 * 模块 15：系统管理（UAT-SYS-001 ~ 026）
 * 覆盖首页统计、用户 CRUD/禁用/重置密码/登录日志、系统设置读写与校验、审计筛选/分页/加载模型。
 * 约定：
 * - 会修改共享系统设置的用例先读取快照，结束时通过 PUT 还原；
 * - 创建的用户/模型均使用唯一名称并在 finally 中清理；
 * - 需要独立登录态校验时使用 request fixture，避免覆盖页面 Cookie。
 */

const uniq = (tag: string): string =>
  `uat_sys_${tag}_${Date.now().toString(36)}_${Math.floor(Math.random() * 1000)}`;

interface AdminSettings {
  maxConcurrentRuns: number;
  logRetentionDays: number;
  sharedDirs: string[];
  tz: string;
  assistant: { apiBase: string; model: string; hasApiKey: boolean };
  canvasTheme: string;
  uiTheme: string;
}

async function getSettings(page: Page): Promise<AdminSettings> {
  const res = await call(page, 'get', '/api/admin/settings');
  expect(res.status, '读取系统设置').toBe(200);
  return res.body as AdminSettings;
}

function restoreBody(s: AdminSettings): Record<string, unknown> {
  return {
    maxConcurrentRuns: s.maxConcurrentRuns,
    logRetentionDays: s.logRetentionDays,
    sharedDirs: s.sharedDirs,
    tz: s.tz,
    assistantApiBase: s.assistant.apiBase,
    assistantModel: s.assistant.model,
    canvasTheme: s.canvasTheme,
    uiTheme: s.uiTheme,
  };
}

async function findUser(page: Page, username: string): Promise<any | undefined> {
  const res = await call(page, 'get', '/api/admin/users');
  expect(res.status, '读取用户列表').toBe(200);
  return (res.body as any[]).find((u) => u.username === username);
}

async function createUser(
  page: Page,
  username: string,
  roles: string[] = ['dashboard_viewer'],
): Promise<string> {
  const res = await call(page, 'post', '/api/admin/users', { username, password: PASSWORD, roles });
  expect(res.status, `创建用户 ${username}`).toBe(201);
  return res.body.id as string;
}

async function removeUser(page: Page, id: string | null | undefined): Promise<void> {
  if (!id) return;
  await call(page, 'delete', `/api/admin/users/${id}`);
}

async function loginApi(
  request: APIRequestContext,
  username: string,
  password = PASSWORD,
): Promise<number> {
  const res = await request.post('/api/auth/login', { data: { username, password, environment: 'DEV' } });
  return res.status();
}

/** 读取并接受本次点击触发的原生提示框（prompt 可指定输入值）。 */
function handleDialogs(page: Page, promptValue?: string): { messages: string[] } {
  const messages: string[] = [];
  const handler = async (dialog: import('@playwright/test').Dialog): Promise<void> => {
    messages.push(dialog.message());
    if (dialog.type() === 'prompt') await dialog.accept(promptValue ?? '');
    else await dialog.accept();
  };
  page.on('dialog', handler);
  return { messages };
}

test.describe('15 系统管理', () => {
  test('UAT-SYS-001 管理员首页', async ({ page }, info) => {
    await login(page, 'admin', '/');
    await expect(page.getByRole('heading', { name: '欢迎，admin', exact: true })).toBeVisible();
    await expect(page.getByText('一站式数据工作台：编排工作流、搭建仪表板、运行定时任务。')).toBeVisible();

    const counts = {
      workflows: (await call(page, 'get', '/api/workflows')).body.length as number,
      dashboards: (await call(page, 'get', '/api/dashboards')).body.length as number,
      models: (await call(page, 'get', '/api/models')).body.items.length as number,
      connections: (await call(page, 'get', '/api/connections')).body.length as number,
      jobs: (await call(page, 'get', '/api/jobs')).body.items.length as number,
      users: (await call(page, 'get', '/api/admin/users')).body.length as number,
    };

    for (const card of [
      { to: '/workflows', title: '工作流', value: counts.workflows },
      { to: '/dashboards', title: '仪表板', value: counts.dashboards },
      { to: '/models', title: '数据模型', value: counts.models },
      { to: '/connections', title: '连接', value: counts.connections },
      { to: '/jobs', title: 'Job', value: counts.jobs },
      { to: '/users', title: '用户', value: counts.users },
    ]) {
      const link = page.locator('div.grid').locator(`a[href="${card.to}"]`);
      await expect(link).toHaveCount(1);
      await expect(link).toContainText(card.title);
      await expect(link).toContainText(card.value.toLocaleString('en-US'));
    }

    await expect(page.getByText('新建趋势', { exact: true })).toBeVisible();
    for (const range of ['最近 7 天', '最近 30 天', '最近 90 天']) {
      await expect(page.getByRole('button', { name: range, exact: true })).toBeVisible();
    }
    await expect(page.getByText('审计 · 每天记录数')).toBeVisible();
    await expect(page.getByText('工作流 · 每天新建')).toBeVisible();
    await expect(page.getByText('共 30 天', { exact: true }).first()).toBeVisible();
    await shot(page, info, 'UAT-SYS-001', '管理员首页');
  });

  test('UAT-SYS-002 首页卡片跳转', async ({ page }) => {
    await login(page, 'admin', '/');
    const cards = [
      { to: '/workflows', title: '工作流' },
      { to: '/dashboards', title: '仪表板' },
      { to: '/models', title: '数据模型' },
      { to: '/connections', title: '连接' },
      { to: '/jobs', title: 'Job' },
      { to: '/users', title: '用户' },
    ];
    for (const card of cards) {
      if (new URL(page.url()).pathname !== '/') {
        await page.goto('/');
        await page.waitForLoadState('networkidle');
      }
      const link = page.locator('div.grid').locator(`a[href="${card.to}"]`);
      await expect(link, `首页存在「${card.title}」统计卡`).toContainText(card.title);
      await link.click();
      await expect(page).toHaveURL(new RegExp(`${card.to}$`));
      await page.waitForLoadState('networkidle');
    }

    // 数量与列表总数一致（用户列表按数组长度，Job/模型列表按 items 长度）
    await page.goto('/');
    await page.waitForLoadState('networkidle');
    const listCounts = {
      '/workflows': (await call(page, 'get', '/api/workflows')).body.length as number,
      '/dashboards': (await call(page, 'get', '/api/dashboards')).body.length as number,
      '/models': (await call(page, 'get', '/api/models')).body.items.length as number,
      '/connections': (await call(page, 'get', '/api/connections')).body.length as number,
      '/jobs': (await call(page, 'get', '/api/jobs')).body.items.length as number,
      '/users': (await call(page, 'get', '/api/admin/users')).body.length as number,
    };
    for (const [to, value] of Object.entries(listCounts)) {
      await expect(page.locator('div.grid').locator(`a[href="${to}"]`)).toContainText(value.toLocaleString('en-US'));
    }
  });

  test('UAT-SYS-003 非管理员首页', async ({ page }) => {
    await login(page, 'dash', '/');
    await expect(page.getByText('无权访问。', { exact: true })).toBeVisible();
    await expect(page.getByText('新建趋势', { exact: true })).toHaveCount(0);
    await expect(page.locator('a[href="/workflows"]')).toHaveCount(0);
    await expect(page.locator('a[href="/users"]')).toHaveCount(0);
  });

  test('UAT-SYS-004 统计加载失败', async ({ page }, info) => {
    await login(page, 'admin', '/');
    const failing = [
      '**/api/workflows',
      '**/api/dashboards',
      '**/api/models',
      '**/api/connections',
      '**/api/jobs',
      '**/api/admin/users',
      '**/api/admin/overview**',
    ];
    for (const pattern of failing) {
      await page.route(pattern, (route) =>
        route.fulfill({
          status: 500,
          contentType: 'application/json',
          body: JSON.stringify({ error: '模拟接口失败' }),
        }),
      );
    }
    try {
      await page.reload();
      await page.waitForLoadState('networkidle');
      await expect(page.getByText('欢迎，admin', { exact: true })).toBeVisible();
      await expect(page.locator('a[title^="加载失败："]')).toHaveCount(6);
      const firstTitle = await page.locator('a[title^="加载失败："]').first().getAttribute('title');
      expect(firstTitle).toContain('加载失败：');
      await expect(page.getByText('—', { exact: true })).toHaveCount(6);
      await expect(page.getByText('新建趋势', { exact: true })).toBeVisible();
      await expect(page.locator('div').filter({ hasText: '500 模拟接口失败' }).first()).toBeVisible();
      await shot(page, info, 'UAT-SYS-004', '统计加载失败');
    } finally {
      for (const pattern of failing) await page.unroute(pattern);
    }
  });

  test('UAT-SYS-005 用户列表', async ({ page }, info) => {
    await login(page, 'admin', '/users');
    await expect(page.getByRole('heading', { name: '用户管理', exact: true })).toBeVisible();
    await expect(page.getByText('创建账号、分配角色并维护启用状态。')).toBeVisible();
    for (const head of ['用户名', '角色', '状态', '操作']) {
      await expect(page.getByRole('columnheader', { name: head, exact: true })).toBeVisible();
    }
    await expect(page.getByRole('button', { name: '新建用户', exact: true })).toBeVisible();

    const users = (await call(page, 'get', '/api/admin/users')).body as any[];
    expect(users.find((u) => u.username === 'uat_wf')?.roles).toEqual(['workflow_author']);
    expect(users.find((u) => u.username === 'uat_dash')?.roles).toEqual(['dashboard_author']);
    expect(users.find((u) => u.username === 'uat_view')?.roles).toEqual(['dashboard_viewer']);

    const row = page.getByRole('row', { name: /uat_view/ });
    await expect(row).toBeVisible();
    await expect(row.getByText('仪表板用户', { exact: true })).toBeVisible();
    await expect(row.getByText('正常', { exact: true })).toBeVisible();
    for (const button of ['查看登录日志', '禁用', '重置密码', '删除']) {
      await expect(row.getByRole('button', { name: button, exact: true })).toBeVisible();
    }
    await shot(page, info, 'UAT-SYS-005', '用户列表');
  });

  test('UAT-SYS-006 新建用户', async ({ page, request }) => {
    const username = uniq('006');
    let id: string | null = null;
    try {
      await login(page, 'admin', '/users');
      await page.getByRole('button', { name: '新建用户', exact: true }).click();
      await expect(page.getByRole('heading', { name: '创建用户', exact: true })).toBeVisible();
      await page.getByLabel('用户名').fill(username);
      await page.getByLabel('初始密码').fill(PASSWORD);
      await page.getByLabel('确认密码').fill(PASSWORD);
      await page.getByRole('checkbox', { name: '仪表板用户', exact: true }).check();
      await page.getByRole('button', { name: '创建用户', exact: true }).click();
      await expect(page.getByRole('heading', { name: '创建用户', exact: true })).toHaveCount(0);

      const row = page.getByRole('row', { name: new RegExp(username) });
      await expect(row).toBeVisible();
      await expect(row.getByText('仪表板用户', { exact: true })).toBeVisible();
      await expect(row.getByText('正常', { exact: true })).toBeVisible();

      const user = await findUser(page, username);
      expect(user, '接口返回新用户').toBeTruthy();
      id = user!.id;
      expect(user!.roles).toEqual(['dashboard_viewer']);
      expect(user!.status).toBe('active');

      // 新用户可用同一密码登录，能力集合只含仪表板查看
      expect(await loginApi(request, username)).toBe(200);
      const me = await request.get('/api/auth/me');
      expect(me.status()).toBe(200);
      const body = await me.json();
      expect(body.username).toBe(username);
      expect(body.capabilities).toContain('dashboard.view');
      expect(body.capabilities).not.toContain('admin');
    } finally {
      await removeUser(page, id);
    }
  });

  test('UAT-SYS-007 用户名规则', async ({ page }) => {
    await login(page, 'admin', '/users');
    await page.getByRole('button', { name: '新建用户', exact: true }).click();
    await expect(page.getByRole('heading', { name: '创建用户', exact: true })).toBeVisible();
    await page.getByLabel('初始密码').fill(PASSWORD);
    await page.getByLabel('确认密码').fill(PASSWORD);
    await page.getByRole('checkbox', { name: '仪表板用户', exact: true }).check();

    const invalid = ['ab', 'a'.repeat(33), 'bad name', '中文名'];
    for (const username of invalid) {
      await page.getByLabel('用户名').fill(username);
      await page.getByRole('button', { name: '创建用户', exact: true }).click();
      await expect(
        page.getByText('400 用户名需为 3-32 位字母、数字、_ . -', { exact: true }),
      ).toBeVisible();
    }
    const users = (await call(page, 'get', '/api/admin/users')).body as any[];
    for (const username of invalid) {
      expect(users.some((u) => u.username === username), `未创建 ${username}`).toBe(false);
    }
    await page.getByRole('button', { name: '取消', exact: true }).click();
    await expect(page.getByRole('heading', { name: '创建用户', exact: true })).toHaveCount(0);
  });

  test('UAT-SYS-008 密码校验', async ({ page }) => {
    const username = uniq('008');
    await login(page, 'admin', '/users');
    await page.getByRole('button', { name: '新建用户', exact: true }).click();
    await page.getByLabel('用户名').fill(username);
    await page.getByLabel('初始密码').fill(PASSWORD);
    await page.getByLabel('确认密码').fill(`${PASSWORD}x`);
    await page.getByRole('checkbox', { name: '仪表板用户', exact: true }).check();
    await page.getByRole('button', { name: '创建用户', exact: true }).click();
    await expect(page.getByText('两次输入的密码不一致', { exact: true })).toBeVisible();

    await page.getByLabel('初始密码').fill('short');
    await page.getByLabel('确认密码').fill('short');
    await page.getByRole('button', { name: '创建用户', exact: true }).click();
    await expect(page.getByText('400 密码至少 8 位', { exact: true })).toBeVisible();

    expect(await findUser(page, username)).toBeUndefined();
    await page.getByRole('button', { name: '取消', exact: true }).click();
  });

  test('UAT-SYS-009 未选角色', async ({ page }) => {
    const username = uniq('009');
    await login(page, 'admin', '/users');
    await page.getByRole('button', { name: '新建用户', exact: true }).click();
    await page.getByLabel('用户名').fill(username);
    await page.getByLabel('初始密码').fill(PASSWORD);
    await page.getByLabel('确认密码').fill(PASSWORD);
    await page.getByRole('button', { name: '创建用户', exact: true }).click();
    await expect(page.getByText('至少选择一个角色', { exact: true })).toBeVisible();
    expect(await findUser(page, username)).toBeUndefined();
    await page.getByRole('button', { name: '取消', exact: true }).click();
  });

  test('UAT-SYS-010 重复用户名', async ({ page }) => {
    await login(page, 'admin', '/users');
    const before = await findUser(page, 'uat_view');
    expect(before, 'uat_view 已存在').toBeTruthy();

    await page.getByRole('button', { name: '新建用户', exact: true }).click();
    await page.getByLabel('用户名').fill('uat_view');
    await page.getByLabel('初始密码').fill(PASSWORD);
    await page.getByLabel('确认密码').fill(PASSWORD);
    await page.getByRole('checkbox', { name: '仪表板用户', exact: true }).check();
    await page.getByRole('button', { name: '创建用户', exact: true }).click();
    await expect(page.getByText('409 用户名已存在', { exact: true })).toBeVisible();

    const after = await findUser(page, 'uat_view');
    expect(after!.id).toBe(before!.id);
    expect(after!.roles).toEqual(before!.roles);
    expect(after!.status).toBe(before!.status);
    const all = (await call(page, 'get', '/api/admin/users')).body as any[];
    expect(all.filter((u) => u.username === 'uat_view')).toHaveLength(1);
    await page.getByRole('button', { name: '取消', exact: true }).click();
  });

  test('UAT-SYS-011 禁用/启用用户', async ({ page, request }, info) => {
    const username = uniq('011');
    let id: string | null = null;
    try {
      await login(page, 'admin', '/users');
      id = await createUser(page, username);
      await page.reload();
      await page.waitForLoadState('networkidle');
      expect(await loginApi(request, username), '禁用前可登录').toBe(200);
      expect((await request.get('/api/auth/me')).status()).toBe(200);

      const row = page.getByRole('row', { name: new RegExp(username) });
      await row.getByRole('button', { name: '禁用', exact: true }).click();
      await expect(row.getByText('已禁用', { exact: true })).toBeVisible();
      expect((await findUser(page, username))!.status).toBe('disabled');

      // 已有会话被清除，且禁用后无法再登录
      expect((await request.get('/api/auth/me')).status(), '已有会话失效').toBe(401);
      expect(await loginApi(request, username), '禁用后登录失败').toBe(401);

      await row.getByRole('button', { name: '启用', exact: true }).click();
      await expect(row.getByText('正常', { exact: true })).toBeVisible();
      expect((await findUser(page, username))!.status).toBe('active');
      expect(await loginApi(request, username), '启用后可登录').toBe(200);
      expect((await request.get('/api/auth/me')).status()).toBe(200);
      await shot(page, info, 'UAT-SYS-011', '禁用后启用');
    } finally {
      await removeUser(page, id);
    }
  });

  test('UAT-SYS-012 不允许禁用自己', async ({ page }) => {
    await login(page, 'admin', '/users');
    const admin = await findUser(page, 'admin');
    expect(admin, '存在 admin').toBeTruthy();
    const row = page.getByRole('row', { name: /admin/ }).filter({ hasText: '管理员' }).first();
    await row.getByRole('button', { name: '禁用', exact: true }).click();
    await expect(page.getByText(/不能禁用当前登录账号/)).toBeVisible();

    expect((await findUser(page, 'admin'))!.status).toBe('active');
    const direct = await call(page, 'put', `/api/admin/users/${admin!.id}`, { status: 'disabled' });
    expect(direct.status).toBe(400);
    expect(direct.body.error).toBe('不能禁用当前登录账号');
  });

  test('UAT-SYS-013 重置密码', async ({ page, request }) => {
    const username = uniq('013');
    const newPassword = 'Uat@New1234';
    let id: string | null = null;
    try {
      await login(page, 'admin', '/users');
      id = await createUser(page, username);
      await page.reload();
      await page.waitForLoadState('networkidle');
      expect(await loginApi(request, username), '重置前旧密码可登录').toBe(200);

      const row = page.getByRole('row', { name: new RegExp(username) });
      // 少于 8 位被服务端拒绝
      let message = '';
      page.once('dialog', (dialog) => {
        message = dialog.message();
        void dialog.accept('short');
      });
      await row.getByRole('button', { name: '重置密码', exact: true }).click();
      expect(message).toContain(`为「${username}」设置新密码（至少 8 位）`);
      await expect(page.getByText(/密码至少 8 位/)).toBeVisible();

      // 合法密码：原生 alert 提示成功，旧密码失效、新密码可登录、旧会话被清除
      const dialogs = handleDialogs(page, newPassword);
      await row.getByRole('button', { name: '重置密码', exact: true }).click();
      await expect
        .poll(() => dialogs.messages.find((m) => m.includes('密码已重置')), { timeout: 10_000 })
        .toBeTruthy();
      expect((await request.get('/api/auth/me')).status(), '重置后已有会话失效').toBe(401);
      expect(await loginApi(request, username), '旧密码失效').toBe(401);
      expect(await loginApi(request, username, newPassword), '新密码可登录').toBe(200);
    } finally {
      await removeUser(page, id);
    }
  });

  test('UAT-SYS-014 删除用户', async ({ page }) => {
    const username = uniq('014');
    let id: string | null = null;
    try {
      await login(page, 'admin', '/users');
      id = await createUser(page, username);
      await page.reload();
      await page.waitForLoadState('networkidle');

      const row = page.getByRole('row', { name: new RegExp(username) });
      let confirmText = '';
      page.once('dialog', (dialog) => {
        confirmText = dialog.message();
        void dialog.accept();
      });
      await row.getByRole('button', { name: '删除', exact: true }).click();
      expect(confirmText).toContain(`确认删除用户「${username}」？`);
      await expect(row).toHaveCount(0);
      expect((await call(page, 'get', '/api/admin/users')).body.some((u: any) => u.id === id)).toBe(
        false,
      );
      id = null;

      // 删除自己被拒绝
      const admin = await findUser(page, 'admin');
      expect(admin).toBeTruthy();
      const adminRow = page.getByRole('row', { name: /admin/ }).filter({ hasText: '管理员' }).first();
      page.once('dialog', (dialog) => void dialog.accept());
      await adminRow.getByRole('button', { name: '删除', exact: true }).click();
      await expect(page.getByText(/不能删除当前登录账号/)).toBeVisible();
      expect(await findUser(page, 'admin')).toBeTruthy();
      const direct = await call(page, 'delete', `/api/admin/users/${admin!.id}`);
      expect(direct.status).toBe(400);
      expect(direct.body.error).toBe('不能删除当前登录账号');
    } finally {
      await removeUser(page, id);
    }
  });

  test('UAT-SYS-015 登录日志', async ({ page, request }) => {
    const username = uniq('015');
    let id: string | null = null;
    try {
      await login(page, 'admin', '/users');
      id = await createUser(page, username);
      await page.reload();
      await page.waitForLoadState('networkidle');

      expect(await loginApi(request, username), '第 1 次成功登录').toBe(200);
      expect(await loginApi(request, username, 'Wrong@1234'), '第 2 次失败登录').toBe(401);
      expect(await loginApi(request, username), '第 3 次成功登录').toBe(200);

      const logs = await call(page, 'get', `/api/admin/users/${id}/login-logs?limit=20`);
      expect(logs.status).toBe(200);
      expect(logs.body.logs).toHaveLength(3);
      expect(logs.body.logs.map((l: any) => l.success)).toEqual([true, false, true]);
      expect(logs.body.logs[1].reason).toBe('密码错误');
      expect(
        logs.body.logs.every(
          (l: any, i: number, arr: any[]) => i === 0 || arr[i - 1].created_at >= l.created_at,
        ),
      ).toBe(true);

      const row = page.getByRole('row', { name: new RegExp(username) });
      await row.getByRole('button', { name: '查看登录日志', exact: true }).click();
      // 登录日志使用自定义 Modal（无 role="dialog"），按标题作用域定位弹窗容器
      const modal = page
        .locator('div.fixed.inset-0')
        .filter({ has: page.getByRole('heading', { name: `登录日志 · ${username}`, exact: true }) });
      await expect(modal).toBeVisible();
      await expect(page.getByRole('heading', { name: `登录日志 · ${username}`, exact: true })).toBeVisible();
      await expect(modal.getByText('最近 3 条记录', { exact: true })).toBeVisible();
      for (const head of ['时间', '结果', 'IP', '客户端']) {
        await expect(modal.getByRole('columnheader', { name: head, exact: true })).toBeVisible();
      }
      await expect(modal.getByText('成功', { exact: true })).toHaveCount(2);
      await expect(modal.getByText('失败', { exact: true })).toHaveCount(1);
      await expect(modal.getByText('密码错误', { exact: true })).toBeVisible();
      // 头部图标按钮与底部文字按钮同名，取底部的文字按钮
      await modal.getByRole('button', { name: '关闭', exact: true }).last().click();
      await expect(modal).toHaveCount(0);
    } finally {
      await removeUser(page, id);
    }
  });

  test('UAT-SYS-016 设置读取与保存', async ({ page }, info) => {
    await login(page, 'admin', '/settings');
    const before = await getSettings(page);
    try {
      await expect(page.getByRole('heading', { name: '系统设置', exact: true })).toBeVisible();
      await expect(page.getByLabel('最大并发运行数')).toHaveValue(String(before.maxConcurrentRuns));
      await expect(page.getByLabel('日志保留天数')).toHaveValue(String(before.logRetentionDays));
      await expect(page.getByLabel('默认时区')).toHaveValue(before.tz);
      await expect(page.getByLabel('共享目录')).toHaveValue(before.sharedDirs.join('\n'));

      await page.getByLabel('最大并发运行数').fill('3');
      await page.getByLabel('日志保留天数').fill('30');
      await page.getByLabel('默认时区').fill('Asia/Shanghai');
      let alertText = '';
      page.once('dialog', (dialog) => {
        alertText = dialog.message();
        void dialog.accept();
      });
      const put = page.waitForResponse(
        (res) => res.url().includes('/api/admin/settings') && res.request().method() === 'PUT',
      );
      await page.getByRole('button', { name: '保存', exact: true }).click();
      expect((await put).status(), '保存设置').toBe(200);
      await expect
        .poll(() => alertText, { timeout: 10_000 })
        .toContain('保存成功。并发数与保留期在服务重启后完全生效。');

      const after = await getSettings(page);
      expect(after.maxConcurrentRuns).toBe(3);
      expect(after.logRetentionDays).toBe(30);
      expect(after.tz).toBe('Asia/Shanghai');

      await page.reload();
      await page.waitForLoadState('networkidle');
      await expect(page.getByLabel('最大并发运行数')).toHaveValue('3');
      await expect(page.getByLabel('日志保留天数')).toHaveValue('30');
      await expect(page.getByLabel('默认时区')).toHaveValue('Asia/Shanghai');
      await shot(page, info, 'UAT-SYS-016', '设置保存后');
    } finally {
      await call(page, 'put', '/api/admin/settings', restoreBody(before));
    }
  });

  test('UAT-SYS-017 设置校验', async ({ page }) => {
    await login(page, 'admin', '/settings');
    const before = await getSettings(page);
    try {
      await expect(page.getByLabel('最大并发运行数')).toHaveAttribute('min', '1');
      await expect(page.getByLabel('日志保留天数')).toHaveAttribute('min', '1');

      // 关闭浏览器原生校验，让请求到达服务端，验证服务端拒绝并在页面提示
      await page.locator('form#settings-form').evaluate((form) => {
        (form as HTMLFormElement).noValidate = true;
      });
      await page.getByLabel('最大并发运行数').fill('0');
      await page.getByRole('button', { name: '保存', exact: true }).click();
      await expect(page.getByText('400 invalid_settings', { exact: true })).toBeVisible();

      await page.getByLabel('最大并发运行数').fill(String(before.maxConcurrentRuns));
      await page.getByLabel('默认时区').fill('');
      await page.getByRole('button', { name: '保存', exact: true }).click();
      await expect(page.getByText('400 invalid_settings', { exact: true })).toBeVisible();

      const zero = await call(page, 'put', '/api/admin/settings', {
        ...restoreBody(before),
        maxConcurrentRuns: 0,
      });
      expect(zero.status).toBe(400);
      expect(zero.body.detail).toBe('maxConcurrentRuns 必须为正整数');

      const emptyTz = await call(page, 'put', '/api/admin/settings', {
        ...restoreBody(before),
        tz: '   ',
      });
      expect(emptyTz.status).toBe(400);
      expect(emptyTz.body.detail).toBe('tz 必须为非空字符串');

      const emptyDir = await call(page, 'put', '/api/admin/settings', {
        ...restoreBody(before),
        sharedDirs: [''],
      });
      expect(emptyDir.status).toBe(400);
      expect(emptyDir.body.detail).toBe('sharedDirs 必须为非空字符串数组');
    } finally {
      await call(page, 'put', '/api/admin/settings', restoreBody(before));
    }
  });

  test('UAT-SYS-018 共享目录配置', async ({ page }) => {
    await login(page, 'admin', '/settings');
    const before = await getSettings(page);
    const dir = `/tmp/uat-sys-018-${Date.now().toString(36)}`;
    try {
      await page.getByLabel('共享目录').fill(dir);
      let alertText = '';
      page.once('dialog', (dialog) => {
        alertText = dialog.message();
        void dialog.accept();
      });
      const put = page.waitForResponse(
        (res) => res.url().includes('/api/admin/settings') && res.request().method() === 'PUT',
      );
      await page.getByRole('button', { name: '保存', exact: true }).click();
      expect((await put).status(), '保存共享目录').toBe(200);
      await expect.poll(() => alertText, { timeout: 10_000 }).toContain('保存成功');

      const after = await getSettings(page);
      expect(after.sharedDirs).toEqual([dir]);

      await page.reload();
      await page.waitForLoadState('networkidle');
      await expect(page.getByLabel('共享目录')).toHaveValue(dir);

      const bad = await call(page, 'put', '/api/admin/settings', {
        ...restoreBody(before),
        sharedDirs: ['', dir],
      });
      expect(bad.status).toBe(400);
      expect(bad.body.detail).toBe('sharedDirs 必须为非空字符串数组');
    } finally {
      await call(page, 'put', '/api/admin/settings', restoreBody(before));
    }
  });

  test('UAT-SYS-019 AI 模型配置', async ({ page }, info) => {
    await login(page, 'admin', '/settings');
    const before = await getSettings(page);
    try {
      // 地址必须为 http(s)
      await page.getByLabel('API 地址').fill('ftp://example.invalid');
      await page.getByRole('button', { name: '保存', exact: true }).click();
      await expect(page.getByText('400 invalid_settings', { exact: true })).toBeVisible();
      const badBase = await call(page, 'put', '/api/admin/settings', {
        ...restoreBody(before),
        assistantApiBase: 'ftp://example.invalid',
      });
      expect(badBase.status).toBe(400);
      expect(badBase.body.detail).toBe('API 地址必须为 http:// 或 https:// 开头的 URL');

      // 模型名不能为空
      await page.getByLabel('API 地址').fill(before.assistant.apiBase || 'https://api.deepseek.com');
      await page.getByLabel('模型名称').fill('');
      await page.getByRole('button', { name: '保存', exact: true }).click();
      await expect(page.getByText('400 invalid_settings', { exact: true })).toBeVisible();
      const badModel = await call(page, 'put', '/api/admin/settings', {
        ...restoreBody(before),
        assistantModel: '   ',
      });
      expect(badModel.status).toBe(400);
      expect(badModel.body.detail).toBe('模型名称不能为空');

      // 合法配置保存并回读，API Key 只回传 hasApiKey，绝不回显明文
      const base = 'https://api.deepseek.com';
      const model = `uat-model-${Date.now().toString(36)}`;
      await page.getByLabel('API 地址').fill(base);
      await page.getByLabel('模型名称').fill(model);
      let alertText = '';
      page.once('dialog', (dialog) => {
        alertText = dialog.message();
        void dialog.accept();
      });
      // 等上一轮失败的保存完全结束（按钮从「保存中…」恢复），避免其迟到响应被下方 waitForResponse 捕获
      await expect(page.getByRole('button', { name: '保存', exact: true })).toBeEnabled();
      const put = page.waitForResponse(
        (res) => res.url().includes('/api/admin/settings') && res.request().method() === 'PUT',
      );
      await page.getByRole('button', { name: '保存', exact: true }).click();
      expect((await put).status(), '保存 AI 配置').toBe(200);
      await expect.poll(() => alertText, { timeout: 10_000 }).toContain('保存成功');

      const after = await getSettings(page);
      expect(after.assistant.apiBase).toBe(base);
      expect(after.assistant.model).toBe(model);
      expect(Object.keys(after.assistant).sort()).toEqual(['apiBase', 'hasApiKey', 'model']);
      expect(JSON.stringify(after)).not.toMatch(/sk-/i);

      await page.reload();
      await page.waitForLoadState('networkidle');
      await expect(page.getByLabel('API Key')).toHaveValue('');
      await expect(
        page.getByText(
          before.assistant.hasApiKey ? '已配置。留空表示不修改。' : '尚未配置，填写后才能使用 AI 智能体。',
          { exact: true },
        ),
      ).toBeVisible();
      await shot(page, info, 'UAT-SYS-019', 'AI 配置回读');
    } finally {
      await call(page, 'put', '/api/admin/settings', restoreBody(before));
    }
  });

  test('UAT-SYS-020 界面偏好', async ({ page }) => {
    await login(page, 'admin', '/settings');
    const before = await getSettings(page);
    try {
      const localBlocks = page
        .locator('div.space-y-2.border-t')
        .filter({ hasText: '本机偏好（仅当前浏览器）' });
      await expect(localBlocks).toHaveCount(2);

      // 界面主题本机偏好（第一个区块）与画布主题本机偏好（第二个区块）独立存储
      await localBlocks.nth(0).locator('button').filter({ hasText: '深空' }).click();
      await localBlocks.nth(1).locator('button').filter({ hasText: '深空' }).click();
      await expect
        .poll(() => page.evaluate(() => localStorage.getItem('hustserver.uiTheme')))
        .toBe('midnight');
      await expect
        .poll(() => page.evaluate(() => localStorage.getItem('hustserver.canvasTheme')))
        .toBe('midnight');
      await expect
        .poll(() => page.evaluate(() => document.documentElement.dataset.uiTheme))
        .toBe('midnight');

      // 本机偏好不写入系统设置，系统默认值保持不变
      const after = await getSettings(page);
      expect(after.uiTheme).toBe(before.uiTheme);
      expect(after.canvasTheme).toBe(before.canvasTheme);

      await page.reload();
      await page.waitForLoadState('networkidle');
      await expect
        .poll(() => page.evaluate(() => localStorage.getItem('hustserver.uiTheme')))
        .toBe('midnight');
      await expect
        .poll(() => page.evaluate(() => localStorage.getItem('hustserver.canvasTheme')))
        .toBe('midnight');

      // 恢复「跟随系统设置」清除界面主题的本机覆盖
      await page
        .locator('div.space-y-2.border-t')
        .filter({ hasText: '本机偏好（仅当前浏览器）' })
        .nth(0)
        .locator('button')
        .filter({ hasText: '跟随系统设置' })
        .click();
      await expect
        .poll(() => page.evaluate(() => localStorage.getItem('hustserver.uiTheme')))
        .toBeNull();
      await expect
        .poll(() => page.evaluate(() => localStorage.getItem('hustserver.canvasTheme')))
        .toBe('midnight');
    } finally {
      await page.evaluate(() => {
        localStorage.removeItem('hustserver.uiTheme');
        localStorage.removeItem('hustserver.canvasTheme');
      });
      await call(page, 'put', '/api/admin/settings', restoreBody(before));
    }
  });

  test('UAT-SYS-021 非管理员访问设置', async ({ page }) => {
    await login(page, 'wf', '/settings');
    await expect(page.getByText('无权访问。', { exact: true })).toBeVisible();
    const read = await call(page, 'get', '/api/admin/settings');
    expect(read.status, '非管理员读取设置').toBe(403);
    const write = await call(page, 'put', '/api/admin/settings', { maxConcurrentRuns: 2 });
    expect(write.status, '非管理员修改设置').toBe(403);
  });

  test('UAT-SYS-022 审计列表', async ({ page }, info) => {
    const username = uniq('022');
    let id: string | null = null;
    try {
      await login(page, 'admin', '/audit');
      id = await createUser(page, username);
      await call(page, 'delete', `/api/admin/users/${id}`);
      id = null;

      await page.getByRole('button', { name: '刷新', exact: true }).click();
      await expect(page.getByRole('heading', { name: '系统审计', exact: true })).toBeVisible();
      for (const head of ['时间', '用户', '操作', '资源', '资源名', '描述']) {
        await expect(page.getByRole('columnheader', { name: head, exact: true })).toBeVisible();
      }

      const res = await call(page, 'get', '/api/admin/audit-logs?limit=50&offset=0');
      expect(res.status).toBe(200);
      expect(res.body.total).toBeGreaterThan(0);
      expect(res.body.items[0].created_at).toBeGreaterThanOrEqual(res.body.items[1].created_at);
      expect(res.body.items[0]).toMatchObject({ username: 'admin' });
      expect(res.body.items[0].description).toBeTruthy();
      await expect(page.getByText(`共 ${res.body.total} 条`, { exact: true })).toBeVisible();
      await expect(page.getByText(new RegExp(`(创建|删除)了用户「${username}」`)).first()).toBeVisible();
      await shot(page, info, 'UAT-SYS-022', '审计列表');
    } finally {
      await removeUser(page, id);
    }
  });

  test('UAT-SYS-023 条件筛选', async ({ page }) => {
    const username = uniq('023');
    let id: string | null = null;
    try {
      await login(page, 'admin', '/audit');
      id = await createUser(page, username);
      await page.getByRole('button', { name: '刷新', exact: true }).click();

      const filteredApi = await call(
        page,
        'get',
        '/api/admin/audit-logs?limit=50&offset=0&resource=user&action=create',
      );
      expect(filteredApi.status).toBe(200);
      expect(filteredApi.body.items.length).toBeGreaterThan(0);
      expect(
        filteredApi.body.items.every(
          (item: any) => item.resource === 'user' && item.action === 'create',
        ),
      ).toBe(true);

      await page.getByLabel('资源类型').selectOption({ label: '用户' });
      await page.getByLabel('操作类型').selectOption({ label: '创建' });
      await expect(page.getByLabel('资源类型')).toHaveValue('user');
      await expect(page.getByLabel('操作类型')).toHaveValue('create');
      await expect(page.getByText(username, { exact: true }).first()).toBeVisible();

      await page.getByRole('button', { name: '重置', exact: true }).click();
      await expect(page.getByLabel('资源类型')).toHaveValue('');
      await expect(page.getByLabel('操作类型')).toHaveValue('');
      const all = await call(page, 'get', '/api/admin/audit-logs?limit=50&offset=0');
      await expect(page.getByText(`共 ${all.body.total} 条`, { exact: true })).toBeVisible();
    } finally {
      await removeUser(page, id);
    }
  });

  test('UAT-SYS-024 分页', async ({ page }) => {
    await login(page, 'admin', '/audit');
    // 制造足够多的登录失败审计（仅追加审计记录，不影响用户数据）
    await Promise.all(
      Array.from({ length: 60 }, () =>
        page.request.post('/api/auth/login', {
          data: { username: 'uat_sys_024_probe', password: 'Wrong@1234', environment: 'DEV' },
        }),
      ),
    );
    await page.getByRole('button', { name: '刷新', exact: true }).click();

    const first = await call(page, 'get', '/api/admin/audit-logs?limit=50&offset=0');
    expect(first.status).toBe(200);
    expect(first.body.total).toBeGreaterThan(50);
    await expect(page.getByText(`共 ${first.body.total} 条`, { exact: true })).toBeVisible();

    const rows = page.locator('tbody tr');
    await expect(rows).toHaveCount(50);
    await expect(page.getByRole('button', { name: '上一页', exact: true })).toBeDisabled();
    await expect(page.getByRole('button', { name: '下一页', exact: true })).toBeEnabled();

    const nextResponse = page.waitForResponse(
      (res) => res.url().includes('/api/admin/audit-logs') && res.request().method() === 'GET',
    );
    await page.getByRole('button', { name: '下一页', exact: true }).click();
    expect((await nextResponse).status()).toBe(200);
    await expect(page.getByRole('button', { name: '上一页', exact: true })).toBeEnabled();

    const second = await call(page, 'get', '/api/admin/audit-logs?limit=50&offset=50');
    expect(second.status).toBe(200);
    const firstIds = new Set((first.body.items as any[]).map((x) => x.id));
    expect((second.body.items as any[]).every((x) => !firstIds.has(x.id))).toBe(true);
    expect((second.body.items as any[]).length).toBeGreaterThan(0);
  });

  test('UAT-SYS-025 日志加载到模型', async ({ page }, info) => {
    let created = false;
    try {
      await login(page, 'admin', '/audit');
      const before = await call(page, 'get', '/api/admin/audit-logs?limit=1&offset=0');
      expect(before.body.total).toBeGreaterThan(0);

      let confirmText = '';
      page.once('dialog', (dialog) => {
        confirmText = dialog.message();
        void dialog.accept();
      });
      const post = page.waitForResponse(
        (res) =>
          res.url().includes('/api/admin/audit-logs/load-model') &&
          res.request().method() === 'POST',
      );
      await page.getByRole('button', { name: '日志加载到模型', exact: true }).click();
      expect(confirmText).toBe('将全部审计日志加载为数据模型 audit_logs？同名模型会被覆盖。');
      const res = await post;
      expect(res.status(), '加载到模型').toBe(200);
      const body = await res.json();
      expect(body.name).toBe('audit_logs');
      created = true;

      await expect(
        page.getByText(`已加载 ${body.rowCount} 条审计日志到模型「audit_logs」`, { exact: true }),
      ).toBeVisible();

      const models = await call(page, 'get', '/api/models');
      expect(models.status).toBe(200);
      const item = (models.body.items as any[]).find((m) => m.name === 'audit_logs');
      expect(item, '模型列表出现 audit_logs').toBeTruthy();
      expect(item!.rowCount).toBe(body.rowCount);

      const q = await call(page, 'post', '/api/models/query', { name: 'audit_logs', limit: 5 });
      expect(q.status).toBe(200);
      expect(q.body.columns.map((c: any) => c.name)).toEqual([
        'id',
        'username',
        'action',
        'resource',
        'resource_name',
        'description',
        'created_at',
      ]);
      expect(q.body.rows.length).toBeGreaterThan(0);
      await shot(page, info, 'UAT-SYS-025', '加载到模型');
    } finally {
      if (created) await call(page, 'delete', '/api/models/audit_logs');
    }
  });

  test('UAT-SYS-026 非管理员访问审计', async ({ page }) => {
    await login(page, 'wf', '/audit');
    await expect(page.getByText('无权访问。', { exact: true })).toBeVisible();
    const read = await call(page, 'get', '/api/admin/audit-logs?limit=10');
    expect(read.status, '非管理员读取审计').toBe(403);
    const load = await call(page, 'post', '/api/admin/audit-logs/load-model');
    expect(load.status, '非管理员加载审计模型').toBe(403);
  });
});
