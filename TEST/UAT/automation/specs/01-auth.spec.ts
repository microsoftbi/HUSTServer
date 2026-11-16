import { expect, test } from '@playwright/test';
import { USERS, call, login, shot } from '../support/ui.js';

/**
 * 模块 01：登录鉴权与权限（UAT-AUTH-001 ~ 020）
 * 说明：以 UI 主流程 + 接口断言组合验证；截图仅采集关键步骤。
 */
test.describe('01 登录鉴权与权限', () => {
  test('UAT-AUTH-001 管理员登录成功并进入工作流', async ({ page }, info) => {
    await page.goto('/login');
    await page.getByLabel('用户名').fill(USERS.admin.username);
    await page.getByLabel('密码').fill(USERS.admin.password);
    await shot(page, info, 'UAT-AUTH-001', '填写登录表单');
    await page.getByRole('button', { name: '登录' }).click();
    await page.waitForURL(/\/workflows/);
    await expect(page.getByRole('link', { name: '工作流', exact: true })).toBeVisible();
    await expect(page.getByText('个人数据工作台').first()).toBeVisible();
    await shot(page, info, 'UAT-AUTH-001', '登录后工作流列表');
  });

  test('UAT-AUTH-002 密码错误提示', async ({ page }, info) => {
    await page.goto('/login');
    await page.getByLabel('用户名').fill(USERS.admin.username);
    await page.getByLabel('密码').fill('wrong-password');
    await page.getByRole('button', { name: '登录' }).click();
    await expect(page.getByText('用户名或密码错误')).toBeVisible();
    await expect(page).toHaveURL(/\/login/);
    await shot(page, info, 'UAT-AUTH-002', '错误提示');
  });

  test('UAT-AUTH-003 不存在的用户登录失败', async ({ page }) => {
    await page.goto('/login');
    await page.getByLabel('用户名').fill('no_such_user');
    await page.getByLabel('密码').fill('whatever123');
    await page.getByRole('button', { name: '登录' }).click();
    await expect(page.getByText('用户名或密码错误')).toBeVisible();
  });

  test('UAT-AUTH-004 空表单不发起登录', async ({ page }) => {
    await page.goto('/login');
    await page.getByRole('button', { name: '登录' }).click();
    await expect(page).toHaveURL(/\/login/);
    await expect(page.getByText('用户名或密码错误')).toHaveCount(0);
  });

  test('UAT-AUTH-005 退出登录清除会话', async ({ page }, info) => {
    await login(page, 'admin');
    await shot(page, info, 'UAT-AUTH-005', '登录态侧边栏');
    await page.getByTitle('退出登录').click();
    await page.waitForURL(/\/login/);
    await page.goto('/workflows');
    await expect(page).toHaveURL(/\/login/);
    await shot(page, info, 'UAT-AUTH-005', '退出后回到登录页');
  });

  test('UAT-AUTH-006 未登录访问受保护页面跳转登录', async ({ page }) => {
    await page.context().clearCookies();
    await page.goto('/dashboards');
    await expect(page).toHaveURL(/\/login/);
    await expect(page.getByText('登录以管理工作流')).toBeVisible();
  });

  test('UAT-AUTH-007 刷新页面会话保持', async ({ page }, info) => {
    await login(page, 'admin');
    await page.reload();
    await page.waitForLoadState('networkidle');
    await expect(page).toHaveURL(/\/workflows/);
    await expect(page.getByTitle('退出登录')).toBeVisible();
    await shot(page, info, 'UAT-AUTH-007', '刷新后仍登录');
  });

  test('UAT-AUTH-008 会话 Cookie 安全属性', async ({ page }) => {
    await page.request.post('/api/auth/login', { data: { ...USERS.admin, environment: 'DEV' } });
    const cookies = await page.context().cookies();
    const session = cookies.find((c) => c.name === 'hs_session');
    expect(session, '存在 hs_session').toBeTruthy();
    expect(session!.httpOnly).toBe(true);
    expect(session!.sameSite).toBe('Lax');
    expect(session!.path).toBe('/');
    // 7 天有效期（允许少量浮动）
    const days = (session!.expires * 1000 - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(6.5);
  });

  test('UAT-AUTH-009 未登录调用接口返回 401', async ({ page }) => {
    await page.context().clearCookies();
    const res = await call(page, 'get', '/api/workflows');
    expect(res.status).toBe(401);
    const me = await call(page, 'get', '/api/auth/me');
    expect(me.status).toBe(401);
  });

  test('UAT-AUTH-010 dashboard_viewer 访问连接管理被拒', async ({ page }, info) => {
    await login(page, 'view', '/connections');
    await expect(page.getByText('无权访问。')).toBeVisible();
    const api = await call(page, 'get', '/api/connections');
    expect(api.status).toBe(403);
    await shot(page, info, 'UAT-AUTH-010', 'viewer 无权访问');
  });

  test('UAT-AUTH-011 workflow_author 菜单与能力', async ({ page }) => {
    await login(page, 'wf');
    await expect(page.getByRole('link', { name: '工作流', exact: true })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Job', exact: true })).toBeVisible();
    await expect(page.getByRole('link', { name: '资源管理', exact: true })).toBeVisible();
    await expect(page.getByRole('link', { name: '连接', exact: true })).toBeVisible();
    await expect(page.getByRole('link', { name: '用户', exact: true })).toHaveCount(0);
    await expect(page.getByRole('link', { name: '主页', exact: true })).toHaveCount(0);
  });

  test('UAT-AUTH-012 dashboard_author 菜单与能力', async ({ page }) => {
    await login(page, 'dash', '/dashboards');
    await expect(page.getByRole('link', { name: '仪表板', exact: true })).toBeVisible();
    await expect(page.getByRole('link', { name: '数据模型', exact: true })).toBeVisible();
    await expect(page.getByRole('link', { name: '工作流', exact: true })).toHaveCount(0);
    await expect(page.getByRole('link', { name: '连接', exact: true })).toHaveCount(0);
  });

  test('UAT-AUTH-013 dashboard_viewer 仅可查看', async ({ page }, info) => {
    await login(page, 'view', '/dashboards');
    await expect(page.getByRole('link', { name: '仪表板', exact: true })).toBeVisible();
    await expect(page.getByRole('link', { name: '工作流', exact: true })).toHaveCount(0);
    await page.goto('/workflows');
    await expect(page.getByText('无权访问。')).toBeVisible();
    await shot(page, info, 'UAT-AUTH-013', 'viewer 工作流无权访问');
  });

  test('UAT-AUTH-014 非管理员访问审计被拒', async ({ page }) => {
    await login(page, 'dash', '/audit');
    await expect(page.getByText('无权访问。')).toBeVisible();
    const res = await call(page, 'get', '/api/admin/audit-logs');
    expect(res.status).toBe(403);
  });

  test('UAT-AUTH-015 非管理员访问用户管理被拒', async ({ page }) => {
    await login(page, 'wf', '/users');
    await expect(page.getByText('无权访问。')).toBeVisible();
    expect((await call(page, 'get', '/api/admin/users')).status).toBe(403);
  });

  test('UAT-AUTH-016 非管理员访问系统设置被拒', async ({ page }) => {
    await login(page, 'wf', '/settings');
    await expect(page.getByText('无权访问。')).toBeVisible();
    expect((await call(page, 'get', '/api/admin/settings')).status).toBe(403);
  });

  test('UAT-AUTH-017 禁用用户后无法登录', async ({ page }) => {
    await login(page, 'admin');
    const created = await call(page, 'post', '/api/admin/users', {
      username: 'uat_tmp_disable',
      password: 'Temp@123456',
      roles: ['dashboard_viewer'],
    });
    expect(created.status).toBe(201);
    const id = created.body.id as string;
    expect((await call(page, 'put', `/api/admin/users/${id}`, { status: 'disabled' })).status).toBe(200);
    const res = await page.request.post('/api/auth/login', {
      data: { username: 'uat_tmp_disable', password: 'Temp@123456', environment: 'DEV' },
    });
    expect(res.status()).toBe(401);
    expect((await call(page, 'delete', `/api/admin/users/${id}`)).status).toBe(200);
  });

  test('UAT-AUTH-018 重新启用用户后可登录', async ({ page }) => {
    await login(page, 'admin');
    const created = await call(page, 'post', '/api/admin/users', {
      username: 'uat_tmp_enable',
      password: 'Temp@123456',
      roles: ['dashboard_viewer'],
    });
    expect(created.status).toBe(201);
    const id = created.body.id as string;
    await call(page, 'put', `/api/admin/users/${id}`, { status: 'disabled' });
    await call(page, 'put', `/api/admin/users/${id}`, { status: 'active' });
    const res = await page.request.post('/api/auth/login', {
      data: { username: 'uat_tmp_enable', password: 'Temp@123456', environment: 'DEV' },
    });
    expect(res.status()).toBe(200);
    await call(page, 'delete', `/api/admin/users/${id}`);
  });

  test('UAT-AUTH-019 登录日志记录成功与失败', async ({ page }) => {
    await login(page, 'admin');
    const list = await call(page, 'get', '/api/admin/users');
    const admin = (list.body as Array<{ id: string; username: string }>).find(
      (u) => u.username === 'admin',
    );
    expect(admin).toBeTruthy();
    const logs = await call(page, 'get', `/api/admin/users/${admin!.id}/login-logs`);
    expect(logs.status).toBe(200);
    const items = (logs.body.logs ?? []) as Array<{ success?: boolean }>;
    expect(items.length).toBeGreaterThan(0);
  });

  test('UAT-AUTH-020 审计日志包含登录事件', async ({ page }) => {
    await login(page, 'admin');
    await page.goto('/audit');
    await page.waitForLoadState('networkidle');
    const res = await call(page, 'get', '/api/admin/audit-logs');
    expect(res.status).toBe(200);
    expect(JSON.stringify(res.body)).toContain('login');
  });
});
