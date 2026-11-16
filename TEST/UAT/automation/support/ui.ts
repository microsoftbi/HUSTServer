import fs from 'node:fs';
import path from 'node:path';
import { type Page, type TestInfo } from '@playwright/test';

export const PASSWORD = 'Uat@123456';

/** UAT 账号矩阵（见测试用例文档「账号与角色」）。 */
export const USERS = {
  admin: { username: 'admin', password: PASSWORD },
  wf: { username: 'uat_wf', password: PASSWORD },
  dash: { username: 'uat_dash', password: PASSWORD },
  view: { username: 'uat_view', password: PASSWORD },
} as const;

export type Role = keyof typeof USERS;

const SHOT_DIR = path.resolve('artifacts/screenshots');

/**
 * 通过 API 登录（写入 hs_session Cookie），再打开指定页面。
 * 使用 page.request 保证 Cookie 与页面上下文共享。
 */
export async function login(page: Page, role: Role = 'admin', target = '/workflows'): Promise<void> {
  const user = USERS[role];
  const res = await page.request.post('/api/auth/login', {
    data: { username: user.username, password: user.password, environment: 'DEV' },
  });
  if (!res.ok()) {
    throw new Error(`登录失败（${role}）：${res.status()} ${await res.text()}`);
  }
  await page.goto(target);
  await page.waitForLoadState('networkidle');
}

export async function logout(page: Page): Promise<void> {
  await page.context().clearCookies();
  await page.goto('/login');
  await page.waitForLoadState('networkidle');
}

/** 打开页面并等待首屏请求完成。 */
export async function open(page: Page, url: string): Promise<void> {
  await page.goto(url);
  await page.waitForLoadState('networkidle');
}

/** 采集关键步骤截图：落盘到 artifacts/screenshots 并附加到测试报告。 */
export async function shot(
  page: Page,
  info: TestInfo,
  caseId: string,
  step: string,
): Promise<string> {
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const safe = step.replace(/[^\w\u4e00-\u9fa5]+/g, '_').slice(0, 48);
  const file = path.join(SHOT_DIR, `${caseId}-${safe}.png`);
  await page.screenshot({ path: file });
  await info.attach(`${caseId}｜${step}`, { path: file, contentType: 'image/png' });
  return file;
}

/** 直接调用接口，便于在 UI 用例中准备/校验数据。 */
export async function call(
  page: Page,
  method: 'get' | 'post' | 'put' | 'patch' | 'delete',
  url: string,
  data?: unknown,
): Promise<{ status: number; body: any }> {
  const res = await page.request[method](url, data === undefined ? {} : { data });
  const text = await res.text();
  let body: any = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = text;
  }
  return { status: res.status(), body };
}

/** 当前页面是否处于登录页。 */
export async function atLogin(page: Page): Promise<boolean> {
  return /\/login/.test(new URL(page.url()).pathname);
}
