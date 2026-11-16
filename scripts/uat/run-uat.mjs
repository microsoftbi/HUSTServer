#!/usr/bin/env node
/**
 * HUSTServer 黑盒 UAT 测试
 * - 在隔离环境运行（独立端口 + 临时数据目录），不触碰真实 ~/.hustserver 数据
 * - 按 REQ.md / FDD.md 功能域逐项验证（HTTP 黑盒，模拟真实用户操作）
 * - 结果输出 JSON：scripts/uat/results/uat-results-<ts>.json
 * 用法：node scripts/uat/run-uat.mjs
 */
import { spawn, execSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const SERVER_ENTRY = path.join(ROOT, 'apps/server/dist/index.js');
const RESULTS_DIR = path.join(ROOT, 'scripts/uat/results');
const ADMIN_USER = 'admin';
/** 隔离模式（UAT_ISOLATED=1）：临时数据目录 + 随机端口 + 注入式初始密码。
 *  默认模式：真实数据目录（~/hustserver/DEV）+ 固定端口 8787 + 沿用桌面版密钥，
 *  测试数据一律带 uat_ 前缀并在结束后清理。 */
const ISOLATED = process.env.UAT_ISOLATED === '1';
const DEFAULT_DATA_DIR = path.join(os.homedir(), 'hustserver', 'DEV');
const DEFAULT_PORT = 8787;
const ADMIN_PASS_CANDIDATES = [process.env.UAT_ADMIN_PASS, 'admin123456', 'Admin@UAT2026'].filter(Boolean);

/* ---------------- 基础工具 ---------------- */

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const port = srv.address().port;
      srv.close(() => resolve(port));
    });
    srv.on('error', reject);
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function poll(fn, { timeoutMs = 90_000, interval = 500 } = {}) {
  const t0 = Date.now();
  for (;;) {
    const v = await fn();
    if (v !== null && v !== undefined) return v;
    if (Date.now() - t0 > timeoutMs) throw new Error(`轮询超时（${timeoutMs}ms）`);
    await sleep(interval);
  }
}

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}
function assertEq(actual, expected, msg) {
  if (actual !== expected) throw new Error(`${msg}：期望 ${JSON.stringify(expected)}，实际 ${JSON.stringify(actual)}`);
}
function assertStatus(res, expected, msg) {
  if (res.status !== expected) {
    throw new Error(`${msg}：期望 HTTP ${expected}，实际 ${res.status}，body=${snippet(res.raw)}`);
  }
}
function assertStatusIn(res, list, msg) {
  if (!list.includes(res.status)) {
    throw new Error(`${msg}：期望 HTTP ${list.join('/')}，实际 ${res.status}，body=${snippet(res.raw)}`);
  }
}
function snippet(s, n = 220) {
  const t = String(s ?? '').replace(/\s+/g, ' ').trim();
  return t.length > n ? t.slice(0, n) + '…' : t;
}

/** 带 cookie 的会话客户端。 */
class Session {
  constructor(base, cookie = '') {
    this.base = base;
    this.cookie = cookie;
  }
  async req(method, urlPath, body, opts = {}) {
    const headers = { ...(opts.headers ?? {}) };
    if (this.cookie) headers.cookie = this.cookie;
    let payload;
    if (body instanceof FormData) {
      payload = body; // fetch 自动设置 multipart boundary
    } else if (body !== undefined) {
      headers['content-type'] = 'application/json';
      payload = JSON.stringify(body);
    }
    const res = await fetch(this.base + urlPath, { method, headers, body: payload, redirect: 'manual' });
    const setCookie = res.headers.get('set-cookie');
    if (setCookie) {
      const token = setCookie.split(';')[0];
      if (token.startsWith('hs_session=') || token.includes('=')) this.cookie = token;
    }
    const raw = await res.text();
    let json = null;
    try { json = JSON.parse(raw); } catch { /* html 等 */ }
    return { status: res.status, headers: res.headers, raw, json };
  }
  get(p, o) { return this.req('GET', p, undefined, o); }
  post(p, b, o) { return this.req('POST', p, b, o); }
  put(p, b, o) { return this.req('PUT', p, b, o); }
  patch(p, b, o) { return this.req('PATCH', p, b, o); }
  del(p, o) { return this.req('DELETE', p, undefined, o); }
}

/* ---------------- 用例记录 ---------------- */

const results = [];
const MODULE_NAMES = new Map();
function moduleName(id) { return MODULE_NAMES.get(id) ?? '未分组'; }

async function testCase(id, mod, name, fn) {
  MODULE_NAMES.set(id, mod);
  const t0 = performance.now();
  let status = 'pass';
  let detail = '';
  try {
    detail = (await fn()) ?? '';
  } catch (err) {
    status = 'fail';
    detail = err instanceof Error ? err.message : String(err);
  }
  const ms = Math.round(performance.now() - t0);
  results.push({ id, module: mod, name, status, detail, ms });
  const icon = status === 'pass' ? 'PASS' : 'FAIL';
  console.log(`  [${icon}] ${id} ${name}${detail ? `  — ${snippet(detail, 160)}` : ''} (${ms}ms)`);
}

/* ---------------- 测试数据 ---------------- */

const ORDERS_CSV = [
  'order_id,region,amount,qty',
  '1,East,120,2',
  '2,East,80,1',
  '3,West,250,3',
  '4,West,60,1',
  '5,North,300,4',
  '6,North,45,1',
  '7,South,150,2',
  '8,South,90,1',
  '9,East,200,2',
  '10,West,110,1',
  '11,North,75,1',
  '12,South,180,2',
].join('\n');

function wfPayload(name, outputPath = 'out.csv', outputMapping = true) {
  const mappings = [
    { node_id: 'n1', direction: 'input', original_ref: 'uat_orders.csv', target_type: 'resource', target_ref: 'uat_orders.csv' },
  ];
  if (outputMapping) {
    mappings.push({ node_id: 'n3', direction: 'output', original_ref: 'out.csv', target_type: 'output_dir', target_ref: null });
  }
  return {
    name,
    workflow: {
      id: 'uat-wf',
      name,
      createdAt: 0,
      updatedAt: 0,
      nodes: [
        { id: 'n1', kind: 'inputCsv', name: '读取订单', position: { x: 40, y: 40 }, config: { path: 'uat_orders.csv' } },
        { id: 'n2', kind: 'filter', name: '过滤大额', position: { x: 240, y: 40 }, config: { expression: 'amount > 100' } },
        { id: 'n3', kind: 'outputCsv', name: '输出结果', position: { x: 440, y: 40 }, config: { path: outputPath } },
      ],
      edges: [
        { id: 'e1', source: 'n1', target: 'n2' },
        { id: 'e2', source: 'n2', target: 'n3' },
      ],
    },
    mappings,
  };
}

/** 默认环境模式：清理 UAT 残留（全部 best-effort，失败忽略），保证可重复执行。 */
async function cleanupUatArtifacts(base, adminPass, dataDir) {
  const s = new Session(base);
  const login = await s.post('/api/auth/login', { username: ADMIN_USER, password: adminPass, environment: 'DEV' });
  if (login.status !== 200) throw new Error('清理用会话登录失败');
  const ignore = (p) => p.catch(() => undefined);
  try {
    const ul = await s.get('/api/admin/users');
    const users = Array.isArray(ul.json) ? ul.json : ul.json?.items ?? [];
    for (const name of ['wfauthor', 'dbviewer', 'tempuser']) {
      const u = users.find((x) => x.username === name);
      if (u) await ignore(s.del(`/api/admin/users/${u.id}`));
    }
  } catch { /* ignore */ }
  await ignore(s.del('/api/models/sales_uat'));
  await ignore(s.del('/api/models/temp_model'));
  try {
    const wl = await s.get('/api/workflows');
    for (const w of Array.isArray(wl.json) ? wl.json : []) {
      if (String(w.name ?? '').startsWith('UAT-')) await ignore(s.del(`/api/workflows/${w.id}`));
    }
  } catch { /* ignore */ }
  try {
    const dl = await s.get('/api/dashboards');
    for (const d of Array.isArray(dl.json) ? dl.json : []) {
      if (String(d.name ?? '').startsWith('UAT 看板')) await ignore(s.del(`/api/dashboards/${d.id}`));
    }
  } catch { /* ignore */ }
  try {
    const cl = await s.get('/api/connections');
    for (const c of Array.isArray(cl.json) ? cl.json : []) {
      if (c.name === 'UAT-演示库') await ignore(s.del(`/api/connections/${c.id}`));
    }
  } catch { /* ignore */ }
  try {
    const jl = await s.get('/api/jobs');
    for (const j of Array.isArray(jl.json) ? jl.json : (jl.json?.items ?? [])) {
      if (String(j.name ?? '') === 'UAT-Job') await ignore(s.del(`/api/jobs/${j.id}`));
    }
  } catch { /* ignore */ }
  // 资源文件不入库，直接清理文件系统
  if (dataDir) {
    for (const rel of ['uat_orders.csv', 'uat_orders2.csv']) {
      try { fs.rmSync(path.join(dataDir, 'resources', rel), { force: true }); } catch { /* ignore */ }
    }
    try { fs.rmSync(path.join(dataDir, 'resources', 'uat_folder'), { recursive: true, force: true }); } catch { /* ignore */ }
  }
}

/* ---------------- 主流程 ---------------- */

async function main() {
  const startedAt = new Date();
  const baseDir = ISOLATED ? path.join(os.tmpdir(), `hustserver-uat-${Date.now()}`) : null;
  const dataDir = ISOLATED ? path.join(baseDir, 'DEV') : DEFAULT_DATA_DIR;
  const port = ISOLATED ? await freePort() : DEFAULT_PORT;
  const base = `http://127.0.0.1:${port}`;
  fs.mkdirSync(RESULTS_DIR, { recursive: true });
  if (baseDir) fs.mkdirSync(baseDir, { recursive: true });

  // 密钥：默认环境沿用桌面版 secrets（保证连接加密一致），缺失时回退脚本内置值
  let sessionSecret = 'uat-session-secret-0123456789abcdef';
  let encryptionKey = '0123456789abcdef'.repeat(4);
  let secretsSource = '脚本内置';
  if (!ISOLATED) {
    try {
      const secrets = JSON.parse(fs.readFileSync(path.join(DEFAULT_DATA_DIR, 'desktop-secrets.json'), 'utf-8'));
      if (secrets.sessionSecret) sessionSecret = secrets.sessionSecret;
      if (secrets.encryptionKey) encryptionKey = secrets.encryptionKey;
      secretsSource = 'desktop-secrets.json（与桌面版一致）';
    } catch { /* 无 secrets 文件则用脚本默认值 */ }
    // 默认模式要求端口空闲（避免与已运行服务抢数据库）
    const busy = await fetch(base + '/api/health').then(() => true).catch(() => false);
    if (busy) throw new Error(`端口 ${port} 已有服务在运行，请先停止后再执行默认环境 UAT`);
  }

  let gitSha = 'unknown';
  try { gitSha = execSync('git rev-parse --short HEAD', { cwd: ROOT }).toString().trim(); } catch { /* 非_git 目录 */ }

  const serverLog = [];
  const server = spawn(process.execPath, [SERVER_ENTRY], {
    cwd: ROOT,
    env: {
      ...process.env,
      HUSTSERVER_DATA_DIR: dataDir,
      HUSTSERVER_HOST: '127.0.0.1',
      HUSTSERVER_PORT: String(port),
      SESSION_SECRET: sessionSecret,
      ENCRYPTION_KEY: encryptionKey,
      ...(ISOLATED ? { BOOTSTRAP_ADMIN_USER: ADMIN_USER, BOOTSTRAP_ADMIN_PASSWORD: ADMIN_PASS_CANDIDATES.at(-1) } : {}),
      HUSTSERVER_WEB_DIR: path.join(ROOT, 'apps/web/dist'),
      MAX_CONCURRENT_RUNS: '2',
      LOG_RETENTION_DAYS: '90',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const pushLog = (chunk) => {
    for (const line of chunk.toString().split('\n')) {
      if (line.trim()) serverLog.push(line);
    }
    if (serverLog.length > 800) serverLog.splice(0, serverLog.length - 800);
  };
  server.stdout.on('data', pushLog);
  server.stderr.on('data', pushLog);

  const stopServer = async () => {
    if (server.exitCode !== null) return;
    server.kill('SIGTERM');
    await new Promise((resolve) => {
      const t = setTimeout(() => { server.kill('SIGKILL'); resolve(); }, 12_000);
      server.once('exit', () => { clearTimeout(t); resolve(); });
    });
  };

  try {
    console.log(`\n=== HUSTServer UAT ===`);
    console.log(`模式: ${ISOLATED ? '隔离环境' : '默认环境（真实数据目录）'}  端口: ${port}  数据目录: ${dataDir}  git: ${gitSha}\n`);

    // 等待健康检查通过（首次启动含迁移 + DuckDB 初始化）
    await poll(async () => {
      if (server.exitCode !== null) throw new Error(`服务进程提前退出（code=${server.exitCode}）：${serverLog.slice(-5).join(' | ')}`);
      try {
        const r = await fetch(`${base}/api/health`);
        return r.status === 200 ? true : null;
      } catch { return null; }
    }, { timeoutMs: 90_000, interval: 600 });
    console.log('服务已启动，开始执行用例…\n');

    // 探测默认环境 admin 密码（隔离模式固定使用注入值）
    let adminPass = ADMIN_PASS_CANDIDATES.at(-1);
    if (!ISOLATED) {
      adminPass = null;
      for (const cand of ADMIN_PASS_CANDIDATES) {
        const r = await fetch(base + '/api/auth/login', {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ username: ADMIN_USER, password: cand, environment: 'DEV' }),
        });
        if (r.status === 200) { adminPass = cand; break; }
      }
      if (!adminPass) throw new Error('默认环境 admin 密码探测失败（admin123456 / Admin@UAT2026 均不正确），请通过环境变量 UAT_ADMIN_PASS 指定后重试');
      console.log(`admin 密码探测成功，预清理上一轮 UAT 残留…`);
      await cleanupUatArtifacts(base, adminPass, dataDir).catch((e) => console.warn('预清理失败（忽略）：', e.message));
    }

    /* ---------- 共享状态 ---------- */
    const admin = new Session(base);
    const wf = new Session(base);      // workflow_author
    const viewer = new Session(base);  // dashboard_viewer
    const st = { wfId: '', runId: '', runId2: '', jobId: '', jobRunId: '', dashId: '', connId: '', viewerId: '', tempUserId: '', scheduleId: '', evilPath: path.join(os.tmpdir(), `hustserver-uat-evil-${Date.now()}.csv`) };

    /* ========== M01 基础服务 ========== */
    console.log('M01 基础服务');
    await testCase('UAT-01-01', 'M01 基础服务', '健康检查 GET /api/health', async () => {
      const r = await fetch(`${base}/api/health`).then((x) => x.json());
      assertEq(r.status, 'ok', '健康检查返回值');
      return 'status=ok';
    });
    await testCase('UAT-01-02', 'M01 基础服务', 'SPA 首页可访问（前端产物已挂载）', async () => {
      const r = await fetch(base + '/');
      assertStatus(r, 200, '首页');
      const ct = r.headers.get('content-type') ?? '';
      assert(ct.includes('html'), `content-type 应为 html，实际 ${ct}`);
      return '200 text/html';
    });
    await testCase('UAT-01-03', 'M01 基础服务', 'API 404 统一 JSON 回退', async () => {
      const r = await admin.get('/api/__not_exist__');
      assertStatus(r, 404, '未知 API');
      assertEq(r.json?.error, 'not_found', '404 响应');
      return '404 not_found';
    });

    /* ========== M02 认证与会话 ========== */
    console.log('M02 认证与会话');
    await testCase('UAT-02-01', 'M02 认证与会话', 'admin 使用正确密码登录 DEV', async () => {
      const r = await admin.post('/api/auth/login', { username: ADMIN_USER, password: adminPass, environment: 'DEV' });
      assertStatus(r, 200, '登录');
      assert(r.json.roles.includes('admin'), 'roles 应含 admin');
      assert(r.json.capabilities.includes('admin'), 'capabilities 应含 admin');
      assert(admin.cookie.includes('hs_session='), '应下发 hs_session cookie');
      return `roles=${r.json.roles.join(',')} caps=${r.json.capabilities.length} 项`;
    });
    await testCase('UAT-02-02', 'M02 认证与会话', 'GET /api/auth/me 返回当前用户', async () => {
      const r = await admin.get('/api/auth/me');
      assertStatus(r, 200, 'me');
      assertEq(r.json.username, ADMIN_USER, '用户名');
      assert(r.json.capabilities.includes('dashboard.export'), 'capabilities 应含新增的 dashboard.export');
      return `username=${r.json.username}`;
    });
    await testCase('UAT-02-03', 'M02 认证与会话', '错误密码登录被拒（401）', async () => {
      const r = await new Session(base).post('/api/auth/login', { username: ADMIN_USER, password: 'wrong-password', environment: 'DEV' });
      assertStatus(r, 401, '错误密码');
      return '401';
    });
    await testCase('UAT-02-04', 'M02 认证与会话', '不存在用户登录被拒（401）', async () => {
      const r = await new Session(base).post('/api/auth/login', { username: 'no_such_user', password: 'x'.repeat(10), environment: 'DEV' });
      assertStatus(r, 401, '不存在用户');
      return '401';
    });
    await testCase('UAT-02-05', 'M02 认证与会话', '未登录访问受保护接口（401）', async () => {
      const r = await new Session(base).get('/api/workflows');
      assertStatus(r, 401, '未登录');
      return '401';
    });
    await testCase('UAT-02-06', 'M02 认证与会话', '非法环境值被参数校验拦截（400）', async () => {
      const r = await new Session(base).post('/api/auth/login', { username: ADMIN_USER, password: adminPass, environment: 'PROD2' });
      assertStatus(r, 400, '非法环境');
      return '400';
    });
    await testCase('UAT-02-07', 'M02 认证与会话', '退出登录', async () => {
      // 用独立会话验证登出，避免注销 admin 主会话影响后续用例
      const s = new Session(base);
      const login = await s.post('/api/auth/login', { username: ADMIN_USER, password: adminPass, environment: 'DEV' });
      assertStatus(login, 200, '登录');
      const r = await s.post('/api/auth/logout');
      assertStatus(r, 200, '登出');
      const me = await s.get('/api/auth/me');
      assertStatus(me, 401, '登出后 me');
      return 'logout ok，会话已失效';
    });

    /* ========== M03 用户管理与 RBAC ========== */
    console.log('M03 用户管理与 RBAC');
    await testCase('UAT-03-01', 'M03 用户管理与 RBAC', '创建 workflow_author 用户', async () => {
      const r = await admin.post('/api/admin/users', { username: 'wfauthor', password: 'Pw12345678', roles: ['workflow_author'] });
      assertStatus(r, 201, '创建 wfauthor');
      return `id=${r.json.id}`;
    });
    await testCase('UAT-03-02', 'M03 用户管理与 RBAC', '创建 dashboard_viewer 用户', async () => {
      const r = await admin.post('/api/admin/users', { username: 'dbviewer', password: 'View123456', roles: ['dashboard_viewer'] });
      assertStatus(r, 201, '创建 dbviewer');
      st.viewerId = r.json.id;
      return `id=${r.json.id}`;
    });
    await testCase('UAT-03-03', 'M03 用户管理与 RBAC', '创建临时用户（供停用/删除用例）', async () => {
      const r = await admin.post('/api/admin/users', { username: 'tempuser', password: 'Temp123456', roles: ['dashboard_viewer'] });
      assertStatus(r, 201, '创建 tempuser');
      st.tempUserId = r.json.id;
      return `id=${r.json.id}`;
    });
    await testCase('UAT-03-04', 'M03 用户管理与 RBAC', '重复用户名被拒（4xx）', async () => {
      const r = await admin.post('/api/admin/users', { username: 'wfauthor', password: 'Pw12345678', roles: ['workflow_author'] });
      assertStatusIn(r, [400, 409], '重复用户名');
      return `HTTP ${r.status}`;
    });
    await testCase('UAT-03-05', 'M03 用户管理与 RBAC', '弱密码（<8 位）被拒（400）', async () => {
      const r = await admin.post('/api/admin/users', { username: 'weakpw', password: 'short', roles: ['dashboard_viewer'] });
      assertStatus(r, 400, '弱密码');
      return '400';
    });
    await testCase('UAT-03-06', 'M03 用户管理与 RBAC', '用户列表包含全部用户', async () => {
      const r = await admin.get('/api/admin/users');
      assertStatus(r, 200, '用户列表');
      const arr = Array.isArray(r.json) ? r.json : r.json.items ?? [];
      assert(arr.length >= 4, `用户数应 >=4（admin+3），实际 ${arr.length}`);
      assert(arr.some((u) => u.username === 'wfauthor'), '列表应含 wfauthor');
      return `共 ${arr.length} 个用户`;
    });
    await testCase('UAT-03-07', 'M03 用户管理与 RBAC', '修改用户角色（viewer → dashboard_author）', async () => {
      const r = await admin.put(`/api/admin/users/${st.tempUserId}`, { roles: ['dashboard_author'] });
      assertStatus(r, 200, '修改角色');
      const list = await admin.get('/api/admin/users');
      const arr = Array.isArray(list.json) ? list.json : list.json.items ?? [];
      const u = arr.find((x) => x.id === st.tempUserId);
      assert(u?.roles?.includes('dashboard_author'), `角色应已更新，实际 ${JSON.stringify(u?.roles)}`);
      return 'roles=[dashboard_author]';
    });
    await testCase('UAT-03-08', 'M03 用户管理与 RBAC', '重置用户密码并可登录', async () => {
      const r = await admin.post(`/api/admin/users/${st.tempUserId}/reset-password`, { password: 'NewPass999' });
      assertStatus(r, 200, '重置密码');
      const login = await new Session(base).post('/api/auth/login', { username: 'tempuser', password: 'NewPass999', environment: 'DEV' });
      assertStatus(login, 200, '新密码登录');
      return '新密码登录成功';
    });
    await testCase('UAT-03-09', 'M03 用户管理与 RBAC', '停用用户后登录被拒（401）', async () => {
      const r = await admin.put(`/api/admin/users/${st.tempUserId}`, { status: 'disabled' });
      assertStatus(r, 200, '停用');
      const login = await new Session(base).post('/api/auth/login', { username: 'tempuser', password: 'NewPass999', environment: 'DEV' });
      assertStatus(login, 401, '停用后登录');
      return '401 已禁用';
    });
    await testCase('UAT-03-10', 'M03 用户管理与 RBAC', '禁止停用当前登录的自己（400）', async () => {
      const me = await admin.get('/api/auth/me');
      const r = await admin.put(`/api/admin/users/${me.json.id}`, { status: 'disabled' });
      assertStatus(r, 400, '停用自己');
      return '400';
    });
    await testCase('UAT-03-11', 'M03 用户管理与 RBAC', 'viewer 访问管理接口被拒（403）', async () => {
      const login = await viewer.post('/api/auth/login', { username: 'dbviewer', password: 'View123456', environment: 'DEV' });
      assertStatus(login, 200, 'viewer 登录');
      const r = await viewer.get('/api/admin/users');
      assertStatus(r, 403, 'viewer 访问用户管理');
      return '403';
    });
    await testCase('UAT-03-12', 'M03 用户管理与 RBAC', 'workflow_author 创建仪表板被拒（403）', async () => {
      const login = await wf.post('/api/auth/login', { username: 'wfauthor', password: 'Pw12345678', environment: 'DEV' });
      assertStatus(login, 200, 'wfauthor 登录');
      const r = await wf.post('/api/dashboards', { name: '越权看板', payload: {} });
      assertStatus(r, 403, 'wfauthor 建仪表板');
      return '403';
    });
    await testCase('UAT-03-13', 'M03 用户管理与 RBAC', '删除用户', async () => {
      const r = await admin.del(`/api/admin/users/${st.tempUserId}`);
      assertStatus(r, 200, '删除用户');
      return 'ok';
    });

    /* ========== M04 资源库 ========== */
    console.log('M04 资源库');
    const uploadCsv = async (session, filename, content) => {
      const fd = new FormData();
      fd.append('path', '');
      fd.append('file', new Blob([content], { type: 'text/csv' }), filename);
      return session.req('POST', '/api/resources/files', fd);
    };
    await testCase('UAT-04-01', 'M04 资源库', '上传 CSV 到资源库根目录', async () => {
      const r = await uploadCsv(admin, 'uat_orders.csv', ORDERS_CSV);
      assertStatus(r, 201, '上传 uat_orders.csv');
      assertEq(r.json.name, 'uat_orders.csv', '返回文件名');
      assert(r.json.size > 0, 'size 应 >0');
      return `size=${r.json.size}B`;
    });
    await testCase('UAT-04-02', 'M04 资源库', '上传非表格文件被拒（400）', async () => {
      const fd = new FormData();
      fd.append('path', '');
      fd.append('file', new Blob(['hello'], { type: 'text/plain' }), 'evil.txt');
      const r = await admin.req('POST', '/api/resources/files', fd);
      assertStatus(r, 400, '上传 .txt');
      return '400';
    });
    await testCase('UAT-04-03', 'M04 资源库', '上传第二份 CSV（供移动/删除用例）', async () => {
      const r = await uploadCsv(admin, 'uat_orders2.csv', ORDERS_CSV);
      assertStatus(r, 201, '上传 uat_orders2.csv');
      return 'ok';
    });
    await testCase('UAT-04-04', 'M04 资源库', '新建文件夹', async () => {
      const r = await admin.post('/api/resources/folders', { path: '', name: 'uat_folder' });
      assertStatusIn(r, [200, 201], '新建文件夹');
      const list = await admin.get('/api/resources?path=');
      assertStatus(list, 200, '列表');
      assert(list.json.entries.some((e) => e.name === 'uat_folder' && e.kind === 'folder'), '列表应含 uat_folder');
      return 'uat_folder 已创建';
    });
    await testCase('UAT-04-05', 'M04 资源库', '资源列表包含上传的文件', async () => {
      const r = await admin.get('/api/resources?path=');
      assertStatus(r, 200, '列表');
      assert(r.json.entries.some((e) => e.name === 'uat_orders.csv' && e.kind === 'file'), '应含 uat_orders.csv');
      return `entries=${r.json.entries.length}`;
    });
    await testCase('UAT-04-06', 'M04 资源库', '资源树（递归文件清单）', async () => {
      const r = await admin.get('/api/resources/tree');
      assertStatus(r, 200, '树');
      assert(r.json.files.some((f) => f.path === 'uat_orders.csv'), '树应含 uat_orders.csv');
      return `files=${r.json.files.length}`;
    });
    await testCase('UAT-04-07', 'M04 资源库', '下载资源内容一致', async () => {
      const r = await admin.get('/api/resources/files/download?path=uat_orders.csv');
      assertStatus(r, 200, '下载');
      assert(r.raw === ORDERS_CSV, '内容应与上传一致');
      return `${r.raw.length} 字节一致`;
    });
    await testCase('UAT-04-08', 'M04 资源库', '移动文件到文件夹并移回', async () => {
      let r = await admin.post('/api/resources/move', { from: 'uat_orders2.csv', to: 'uat_folder' });
      assertStatusIn(r, [200, 201], '移入文件夹');
      let tree = await admin.get('/api/resources/tree');
      assert(tree.json.files.some((f) => f.path === 'uat_folder/uat_orders2.csv'), '树应含 uat_folder/uat_orders2.csv');
      r = await admin.post('/api/resources/move', { from: 'uat_folder/uat_orders2.csv', to: '' });
      assertStatusIn(r, [200, 201], '移回根目录');
      tree = await admin.get('/api/resources/tree');
      assert(tree.json.files.some((f) => f.path === 'uat_orders2.csv'), '树应含 uat_orders2.csv');
      return '移动/移回成功';
    });
    await testCase('UAT-04-09', 'M04 资源库', '删除资源文件', async () => {
      const r = await admin.del('/api/resources/files?path=uat_orders2.csv');
      assertStatus(r, 200, '删除 uat_orders2.csv');
      const tree = await admin.get('/api/resources/tree');
      assert(!tree.json.files.some((f) => f.path === 'uat_orders2.csv'), '删除后不应出现在树中');
      return 'ok';
    });
    await testCase('UAT-04-10', 'M04 资源库', 'viewer 上传资源被拒（403）', async () => {
      const fd = new FormData();
      fd.append('path', '');
      fd.append('file', new Blob([ORDERS_CSV], { type: 'text/csv' }), 'v.csv');
      const r = await viewer.req('POST', '/api/resources/files', fd);
      assertStatus(r, 403, 'viewer 上传');
      return '403';
    });

    /* ========== M05 数据模型 ========== */
    console.log('M05 数据模型');
    await testCase('UAT-05-01', 'M05 数据模型', '从资源库 CSV 创建模型', async () => {
      const r = await admin.post('/api/models', { modelName: 'sales_uat', source: 'file', resourcePath: 'uat_orders.csv', format: 'csv' });
      assertStatus(r, 201, '创建模型');
      assertEq(r.json.rowCount, 12, '行数');
      assertEq(r.json.columns.length, 4, '列数');
      return `12 行 × 4 列`;
    });
    await testCase('UAT-05-02', 'M05 数据模型', '模型列表', async () => {
      const r = await admin.get('/api/models');
      assertStatus(r, 200, '模型列表');
      assert(r.json.items.some((m) => m.name === 'sales_uat'), '应含 sales_uat');
      return `items=${r.json.items.length}`;
    });
    await testCase('UAT-05-03', 'M05 数据模型', '查询模型数据（limit 生效）', async () => {
      const r = await admin.post('/api/models/query', { name: 'sales_uat', limit: 5 });
      assertStatus(r, 200, '查询');
      assertEq(r.json.columns.length, 4, '列');
      assertEq(r.json.rows.length, 5, '行数应为 5');
      return `rows=${r.json.rows.length}`;
    });
    await testCase('UAT-05-04', 'M05 数据模型', '模型统计（stats）', async () => {
      const r = await admin.post('/api/models/stats', { name: 'sales_uat' });
      assertStatus(r, 200, 'stats');
      assertEq(r.json.rowCount, 12, 'rowCount');
      assert(r.json.columns.some((c) => c.name === 'amount'), '应含 amount 列统计');
      return `rowCount=12`;
    });
    await testCase('UAT-05-05', 'M05 数据模型', '透视表（pivot）', async () => {
      const r = await admin.post('/api/models/pivot', { name: 'sales_uat', rows: ['region'], columns: [], values: [{ field: 'amount', agg: 'sum' }], filters: [] });
      assertStatus(r, 200, 'pivot');
      assert(r.raw.includes('East') && r.raw.includes('West'), '透视结果应含 East/West 分组');
      return '按 region 分组成功';
    });
    await testCase('UAT-05-06', 'M05 数据模型', '聚合查询（aggregate）', async () => {
      const r = await admin.post('/api/models/aggregate', { name: 'sales_uat', dimensions: ['region'], measures: [{ field: 'amount', agg: 'sum' }], filters: [] });
      assertStatus(r, 200, 'aggregate');
      assert(r.raw.includes('East'), '结果应含 East');
      return 'ok';
    });
    await testCase('UAT-05-07', 'M05 数据模型', '去重值（distinct）', async () => {
      const r = await admin.post('/api/models/distinct', { name: 'sales_uat', field: 'region', limit: 10 });
      assertStatus(r, 200, 'distinct');
      assert(r.raw.includes('East') && r.raw.includes('South'), '应含 East/South');
      return '4 个区域';
    });
    await testCase('UAT-05-08', 'M05 数据模型', '列类型配置（PUT column-config）', async () => {
      const r = await admin.put('/api/models/sales_uat/column-config', { columns: [
        { name: 'order_id', type: 'number' }, { name: 'region', type: 'string' },
        { name: 'amount', type: 'number' }, { name: 'qty', type: 'number' },
      ] });
      assertStatus(r, 200, '列配置');
      return `count=${r.json?.count ?? '?'}`;
    });
    await testCase('UAT-05-09', 'M05 数据模型', '非法模型名被拒（400）', async () => {
      const r = await admin.post('/api/models', { modelName: '1badname', source: 'file', resourcePath: 'orders.csv', format: 'csv' });
      assertStatus(r, 400, '非法模型名');
      return '400';
    });
    await testCase('UAT-05-10', 'M05 数据模型', '模型重命名并改回', async () => {
      let r = await admin.patch('/api/models/sales_uat', { newName: 'sales_uat2' });
      assertStatus(r, 200, '重命名');
      r = await admin.patch('/api/models/sales_uat2', { newName: 'sales_uat' });
      assertStatus(r, 200, '改回');
      return 'ok';
    });
    await testCase('UAT-05-11', 'M05 数据模型', '创建并删除临时模型', async () => {
      let r = await admin.post('/api/models', { modelName: 'temp_model', source: 'file', resourcePath: 'uat_orders.csv', format: 'csv' });
      assertStatus(r, 201, '创建 temp_model');
      r = await admin.del('/api/models/temp_model');
      assertStatus(r, 200, '删除 temp_model');
      return 'ok';
    });

    /* ========== M06 工作流与运行 ========== */
    console.log('M06 工作流与运行');
    await testCase('UAT-06-01', 'M06 工作流与运行', '导入工作流（CSV→过滤→输出）', async () => {
      const r = await admin.post('/api/workflows', wfPayload('UAT-清洗流水线'));
      assertStatus(r, 201, '导入工作流');
      st.wfId = r.json.id;
      return `id=${st.wfId}`;
    });
    await testCase('UAT-06-02', 'M06 工作流与运行', '工作流列表', async () => {
      const r = await admin.get('/api/workflows');
      assertStatus(r, 200, '列表');
      assert(r.json.some((w) => w.id === st.wfId), '列表应含导入的工作流');
      return `共 ${r.json.length} 个`;
    });
    await testCase('UAT-06-03', 'M06 工作流与运行', '工作流详情（节点/边完整）', async () => {
      const r = await admin.get(`/api/workflows/${st.wfId}`);
      assertStatus(r, 200, '详情');
      assertEq(r.json.workflow.nodes.length, 3, '节点数');
      assertEq(r.json.workflow.edges.length, 2, '边数');
      return '3 节点 2 边';
    });
    await testCase('UAT-06-04', 'M06 工作流与运行', '更新工作流名称（完整工作流体）', async () => {
      const r = await admin.put(`/api/workflows/${st.wfId}`, wfPayload('UAT-清洗流水线-v2'));
      assertStatus(r, 200, '更新');
      const d = await admin.get(`/api/workflows/${st.wfId}`);
      assertEq(d.json.name, 'UAT-清洗流水线-v2', '名称应已更新');
      return 'ok';
    });
    await testCase('UAT-06-05', 'M06 工作流与运行', '触发运行（202 + runId）', async () => {
      const r = await admin.post(`/api/workflows/${st.wfId}/runs`, {});
      assertStatus(r, 202, '触发运行');
      st.runId = r.json.runId;
      return `runId=${st.runId}`;
    });
    await testCase('UAT-06-06', 'M06 工作流与运行', '运行至成功终态', async () => {
      const status = await poll(async () => {
        const r = await admin.get(`/api/runs/${st.runId}`);
        if (!['success', 'error', 'canceled'].includes(r.json?.run?.status)) return null;
        return r.json.run.status;
      }, { timeoutMs: 90_000 });
      assertEq(status, 'success', '运行终态');
      return 'success';
    });
    await testCase('UAT-06-07', 'M06 工作流与运行', '全部节点成功且过滤行数正确（7/12）', async () => {
      const r = await admin.get(`/api/runs/${st.runId}`);
      const nodes = r.json.nodes;
      assertEq(nodes.length, 3, '节点数');
      for (const n of nodes) assertEq(n.status, 'success', `节点 ${n.name} 状态`);
      const filterNode = nodes.find((n) => n.node_id === 'n2');
      assertEq(filterNode.row_count, 7, '过滤后行数（amount>100 应为 7）');
      return '3 节点 success，过滤 12→7 行';
    });
    await testCase('UAT-06-08', 'M06 工作流与运行', '运行日志（游标拉取）', async () => {
      const r = await admin.get(`/api/runs/${st.runId}/logs?after=0&limit=200`);
      assertStatus(r, 200, '日志');
      assert(r.json.items.length > 0, '应有日志');
      return `items=${r.json.items.length}`;
    });
    await testCase('UAT-06-09', 'M06 工作流与运行', '日志增量拉取不重复', async () => {
      const first = await admin.get(`/api/runs/${st.runId}/logs?after=0&limit=200`);
      const lastId = Math.max(...first.json.items.map((i) => i.id));
      const second = await admin.get(`/api/runs/${st.runId}/logs?after=${lastId}&limit=200`);
      assert(second.json.items.every((i) => i.id > lastId), '增量日志不应包含已拉取条目');
      return `first=${first.json.items.length} 条，增量=${second.json.items.length} 条`;
    });
    await testCase('UAT-06-10', 'M06 工作流与运行', '节点数据预览（preview）', async () => {
      const r = await admin.get(`/api/runs/${st.runId}/preview?nodeId=n2&limit=3`);
      assertStatus(r, 200, '预览');
      assert(r.raw.includes('region'), '预览应含 region 列');
      return 'ok';
    });
    await testCase('UAT-06-11', 'M06 工作流与运行', 'SSE 事件流实时推送', async () => {
      const run = await admin.post(`/api/workflows/${st.wfId}/runs`, {});
      assertStatus(run, 202, '触发第二次运行');
      st.runId2 = run.json.runId;
      const ac = new AbortController();
      const sse = await fetch(`${base}/api/runs/${st.runId2}/events`, { headers: { cookie: admin.cookie }, signal: ac.signal });
      assert((sse.headers.get('content-type') ?? '').includes('text/event-stream'), `content-type 应为 event-stream`);
      const reader = sse.body.getReader();
      const dec = new TextDecoder();
      let buf = '';
      const events = [];
      const deadline = Date.now() + 30_000;
      while (Date.now() < deadline) {
        const { done, value } = await Promise.race([
          reader.read(),
          sleep(2_000).then(() => ({ done: false, value: undefined })),
        ]);
        if (done) break;
        if (value) {
          buf += dec.decode(value, { stream: true });
          for (const m of buf.match(/event:\s*(\S+)/g) ?? []) events.push(m.replace('event:', '').trim());
          buf = buf.length > 100_000 ? '' : buf;
        }
        if (events.includes('done') || events.includes('run-status')) break;
      }
      ac.abort();
      assert(events.length > 0, '应收到至少一个 SSE 事件');
      return `收到事件：${[...new Set(events)].slice(0, 4).join(', ')}`;
    });
    await testCase('UAT-06-12', 'M06 工作流与运行', '运行历史列表', async () => {
      const r = await admin.get(`/api/workflows/${st.wfId}/runs?limit=20&offset=0`);
      assertStatus(r, 200, '历史');
      assert(r.json.total >= 2, `应 >=2 次运行，实际 ${r.json.total}`);
      return `total=${r.json.total}`;
    });
    await testCase('UAT-06-13', 'M06 工作流与运行', '上传工作流节点文件', async () => {
      const fd = new FormData();
      fd.append('file', new Blob([ORDERS_CSV], { type: 'text/csv' }), 'uat_wf-orders.csv');
      fd.append('nodeId', 'n1');
      const r = await admin.req('POST', `/api/workflows/${st.wfId}/files`, fd);
      assertStatus(r, 201, '上传节点文件');
      return `stored=${r.json.stored_name}`;
    });
    await testCase('UAT-06-14', 'M06 工作流与运行', '输出文件真实落盘且内容正确', async () => {
      const outPath = path.join(dataDir, 'outputs', st.wfId, st.runId, 'out.csv');
      assert(fs.existsSync(outPath), `输出文件应存在：${outPath}`);
      const content = fs.readFileSync(outPath, 'utf-8').trim();
      const lines = content.split('\n');
      assertEq(lines.length, 8, '输出行数（表头+7 行）');
      assert(content.includes('East') && !content.split('\n').some((l, i) => i > 0 && /,East,(80|45),/.test(l)), '应只含 amount>100 的行');
      return `outputs/${st.wfId}/${st.runId}/out.csv（8 行）`;
    });

    /* ========== M07 Job ========== */
    console.log('M07 Job');
    await testCase('UAT-07-01', 'M07 Job', '创建 Job（单工作流步骤）', async () => {
      const r = await admin.post('/api/jobs', { name: 'UAT-Job', description: 'UAT 验证用', steps: [{ type: 'workflow', name: '步骤1', workflowId: st.wfId, onFailure: 'abort' }] });
      assertStatus(r, 201, '创建 Job');
      st.jobId = r.json.id;
      return `id=${st.jobId}`;
    });
    await testCase('UAT-07-02', 'M07 Job', '手动触发 Job（202）', async () => {
      const r = await admin.post(`/api/jobs/${st.jobId}/runs`, {});
      assertStatus(r, 202, '触发 Job');
      st.jobRunId = r.json.jobRunId;
      return `jobRunId=${st.jobRunId}`;
    });
    await testCase('UAT-07-03', 'M07 Job', 'Job 运行至成功终态', async () => {
      const status = await poll(async () => {
        const r = await admin.get(`/api/job-runs/${st.jobRunId}`);
        if (!r.json?.jobRun?.status || ['queued', 'running'].includes(r.json.jobRun.status)) return null;
        return r.json.jobRun.status;
      }, { timeoutMs: 90_000 });
      assertEq(status, 'success', 'Job 终态');
      return 'success';
    });
    await testCase('UAT-07-04', 'M07 Job', 'Job 步骤结果明细', async () => {
      const r = await admin.get(`/api/job-runs/${st.jobRunId}`);
      assertStatus(r, 200, 'Job 运行详情');
      assert(r.json.steps?.length === 1, `steps 应为 1，实际 ${r.json.steps?.length}`);
      return `steps=1 ${snippet(JSON.stringify(r.json.steps?.[0] ?? {}), 80)}`;
    });
    await testCase('UAT-07-05', 'M07 Job', 'Job 运行历史', async () => {
      const r = await admin.get(`/api/jobs/${st.jobId}/runs?limit=10&offset=0`);
      assertStatus(r, 200, 'Job 历史');
      assert(r.json.total >= 1, `total 应 >=1`);
      return `total=${r.json.total}`;
    });
    await testCase('UAT-07-06', 'M07 Job', '全局 Job 运行列表', async () => {
      const r = await admin.get('/api/job-runs?limit=10&offset=0');
      assertStatus(r, 200, '全局列表');
      assert(r.json.total >= 1, 'total 应 >=1');
      return `total=${r.json.total}`;
    });
    await testCase('UAT-07-07', 'M07 Job', '导出 Job 定义', async () => {
      const r = await admin.get(`/api/jobs/${st.jobId}/export`);
      assertStatus(r, 200, '导出');
      return `${r.raw.length} 字节`;
    });
    await testCase('UAT-07-08', 'M07 Job', '删除 Job', async () => {
      const r = await admin.del(`/api/jobs/${st.jobId}`);
      assertStatus(r, 200, '删除 Job');
      return 'ok';
    });

    /* ========== M08 调度 ========== */
    console.log('M08 调度');
    await testCase('UAT-08-01', 'M08 调度', '创建每日调度（含 nextRunAt）', async () => {
      const r = await admin.post(`/api/workflows/${st.wfId}/schedules`, { freqType: 'daily', time: '23:59' });
      assertStatus(r, 201, '创建调度');
      st.scheduleId = r.json.id;
      assert(r.json.nextRunAt, '应计算下次运行时间');
      return `nextRunAt=${r.json.nextRunAt}`;
    });
    await testCase('UAT-08-02', 'M08 调度', '调度列表', async () => {
      const r = await admin.get(`/api/workflows/${st.wfId}/schedules`);
      assertStatus(r, 200, '调度列表');
      assert(r.json.items.some((s) => s.id === st.scheduleId), '应含新调度');
      return `items=${r.json.items.length}`;
    });
    await testCase('UAT-08-03', 'M08 调度', '停用调度（enabled=0）', async () => {
      const r = await admin.put(`/api/schedules/${st.scheduleId}`, { enabled: false });
      assertStatus(r, 200, '停用');
      assertEq(r.json.enabled, 0, 'enabled 应为 0');
      return 'enabled=0';
    });
    await testCase('UAT-08-04', 'M08 调度', '重新启用调度（enabled=1）', async () => {
      const r = await admin.put(`/api/schedules/${st.scheduleId}`, { enabled: true });
      assertStatus(r, 200, '启用');
      assertEq(r.json.enabled, 1, 'enabled 应为 1');
      return 'enabled=1';
    });
    await testCase('UAT-08-05', 'M08 调度', '删除调度', async () => {
      const r = await admin.del(`/api/schedules/${st.scheduleId}`);
      assertStatus(r, 200, '删除调度');
      return 'ok';
    });

    /* ========== M09 仪表板 ========== */
    console.log('M09 仪表板');
    const dashPayload = { version: 2, dashboards: [{ id: 'd1', name: '仪表盘 1', widgets: [] }], activeId: 'd1', datasets: [] };
    await testCase('UAT-09-01', 'M09 仪表板', '创建仪表板', async () => {
      const r = await admin.post('/api/dashboards', { name: 'UAT 看板', payload: dashPayload });
      assertStatus(r, 201, '创建');
      st.dashId = r.json.id;
      return `id=${st.dashId}`;
    });
    await testCase('UAT-09-02', 'M09 仪表板', '仪表板列表（admin）', async () => {
      const r = await admin.get('/api/dashboards');
      assertStatus(r, 200, '列表');
      assert(r.json.some((d) => d.id === st.dashId), '应含 UAT 看板');
      return `共 ${r.json.length} 个`;
    });
    await testCase('UAT-09-03', 'M09 仪表板', '仪表板详情（payload 完整）', async () => {
      const r = await admin.get(`/api/dashboards/${st.dashId}`);
      assertStatus(r, 200, '详情');
      assertEq(r.json.payload.dashboards[0].name, '仪表盘 1', 'payload 应完整');
      return 'ok';
    });
    await testCase('UAT-09-04', 'M09 仪表板', '更新仪表板名称', async () => {
      const r = await admin.put(`/api/dashboards/${st.dashId}`, { name: 'UAT 看板 v2' });
      assertStatus(r, 200, '更新');
      const d = await admin.get(`/api/dashboards/${st.dashId}`);
      assertEq(d.json.name, 'UAT 看板 v2', '名称应已更新');
      return 'ok';
    });
    await testCase('UAT-09-05', 'M09 仪表板', '共享仪表板给 viewer', async () => {
      const r = await admin.post(`/api/dashboards/${st.dashId}/shares`, { userId: st.viewerId, permission: 'view' });
      assertStatusIn(r, [200, 201], '共享');
      return 'ok';
    });
    await testCase('UAT-09-06', 'M09 仪表板', 'viewer 可见共享的仪表板（permission=view）', async () => {
      const r = await viewer.get('/api/dashboards');
      assertStatus(r, 200, 'viewer 列表');
      const dash = r.json.find((d) => d.id === st.dashId);
      assert(dash, 'viewer 列表应含被共享的仪表板');
      return `permission=${dash.permission ?? 'view'}`;
    });
    await testCase('UAT-09-07', 'M09 仪表板', 'viewer 查看共享仪表板详情（200）', async () => {
      const r = await viewer.get(`/api/dashboards/${st.dashId}`);
      assertStatus(r, 200, 'viewer 详情');
      return '200';
    });
    await testCase('UAT-09-08', 'M09 仪表板', 'viewer 编辑仪表板被拒（403）', async () => {
      const r = await viewer.put(`/api/dashboards/${st.dashId}`, { name: '越权改名' });
      assertStatus(r, 403, 'viewer 编辑');
      return '403';
    });
    await testCase('UAT-09-09', 'M09 仪表板', 'viewer 创建仪表板被拒（403）', async () => {
      const r = await viewer.post('/api/dashboards', { name: '越权看板', payload: {} });
      assertStatus(r, 403, 'viewer 创建');
      return '403';
    });
    await testCase('UAT-09-10', 'M09 仪表板', '删除仪表板', async () => {
      const r = await admin.del(`/api/dashboards/${st.dashId}`);
      assertStatus(r, 200, '删除');
      return 'ok';
    });

    /* ========== M10 数据探索 ========== */
    console.log('M10 数据探索');
    await testCase('UAT-10-01', 'M10 数据探索', '探索页模型列表', async () => {
      const r = await admin.get('/api/explore/models');
      assertStatus(r, 200, '模型列表');
      assert(r.json.items.some((m) => m.name === 'sales_uat'), '应含 sales_uat');
      return 'ok';
    });
    await testCase('UAT-10-02', 'M10 数据探索', '模型 SQL 查询（聚合）', async () => {
      const r = await admin.post('/api/explore/query', { source: 'model', sql: 'select region, sum(amount) as total from sales_uat group by region order by region', limit: 10 });
      assertStatus(r, 200, '查询');
      assert(r.raw.includes('East'), '结果应含 East');
      return `rows=${r.json.rows?.length ?? '?'}`;
    });
    await testCase('UAT-10-03', 'M10 数据探索', '探索页 DROP 语句被拒（400）', async () => {
      const r = await admin.post('/api/explore/query', { source: 'model', sql: 'DROP TABLE sales_uat', limit: 10 });
      assertStatus(r, 400, 'DROP');
      return '400（sqlGuard 拦截）';
    });
    await testCase('UAT-10-04', 'M10 数据探索', '多语句注入被拒（400）', async () => {
      const r = await admin.post('/api/explore/query', { source: 'model', sql: 'select 1; drop table sales_uat', limit: 10 });
      assertStatus(r, 400, '多语句');
      return '400';
    });
    await testCase('UAT-10-05', 'M10 数据探索', '查询不存在的表（优雅报错 4xx）', async () => {
      const r = await admin.post('/api/explore/query', { source: 'model', sql: 'select * from no_such_table_xyz', limit: 10 });
      assert(r.status >= 400 && r.status < 500, `应 4xx，实际 ${r.status}`);
      return `HTTP ${r.status}`;
    });

    /* ========== M11 连接管理 ========== */
    console.log('M11 连接管理');
    await testCase('UAT-11-01', 'M11 连接管理', '创建连接（密码加密存储、返回掩码）', async () => {
      const r = await admin.post('/api/connections', { name: 'UAT-演示库', config: { server: '127.0.0.1', port: 1433, database: 'uat_demo', user: 'sa', password: 'Secret123' }, shared: false });
      assertStatus(r, 201, '创建连接');
      st.connId = r.json.id;
      const masked = JSON.stringify(r.json.config ?? {});
      assert(!masked.includes('Secret123'), '返回配置不应含明文密码');
      return '密码已掩码';
    });
    await testCase('UAT-11-02', 'M11 连接管理', '连接列表', async () => {
      const r = await admin.get('/api/connections');
      assertStatus(r, 200, '连接列表');
      assert(r.json.some((c) => c.id === st.connId), '应含 UAT-演示库');
      return 'ok';
    });
    await testCase('UAT-11-03', 'M11 连接管理', '测试连接（不可达时优雅返回 ok=false）', async () => {
      const r = await admin.post(`/api/connections/${st.connId}/test`, {});
      assertStatus(r, 200, '测试连接');
      assertEq(r.json.ok, false, '本机 1433 不可达应返回 ok=false');
      return 'ok=false（未崩溃）';
    });
    await testCase('UAT-11-04', 'M11 连接管理', 'viewer 创建连接被拒（403）', async () => {
      const r = await viewer.post('/api/connections', { name: '越权连接', config: { server: 'x', port: 1433, database: 'x', user: 'x', password: 'x' } });
      assertStatus(r, 403, 'viewer 建连接');
      return '403';
    });

    /* ========== M12 数据查询与安全（P1-1 专项） ========== */
    console.log('M12 数据查询安全（P1-1）');
    const roErr = '只允许 SELECT';
    await testCase('UAT-12-01', 'M12 数据查询安全', 'SELECT 查询在连接不可达时优雅失败', async () => {
      const r = await admin.post('/api/data/query', { connectionId: st.connId, query: 'SELECT 1 AS x' });
      assert(r.status >= 400 && r.json?.error, `应返回 4xx + error，实际 ${r.status}`);
      assert(!String(r.json.error).includes(roErr), 'SELECT 不应被只读校验拦截');
      return `HTTP ${r.status}（连接失败被捕获）`;
    });
    await testCase('UAT-12-02', 'M12 数据查询安全', 'DELETE 语句被只读校验拦截（400）', async () => {
      const r = await admin.post('/api/data/query', { connectionId: st.connId, query: 'DELETE FROM orders' });
      assertStatus(r, 400, 'DELETE');
      assert(String(r.json.error).includes(roErr), `error 应含「${roErr}」，实际 ${r.json.error}`);
      return '400 已拦截';
    });
    await testCase('UAT-12-03', 'M12 数据查询安全', '注释伪装的 DROP 被拦截（400）', async () => {
      const r = await admin.post('/api/data/query', { connectionId: st.connId, query: 'SELECT 1 /* x */; DROP TABLE t' });
      assertStatus(r, 400, '注释伪装');
      assert(String(r.json.error).includes(roErr), '应被只读校验拦截');
      return '400 已拦截';
    });
    await testCase('UAT-12-04', 'M12 数据查询安全', '字符串字面量含 DELETE 不误报', async () => {
      const r = await admin.post('/api/data/query', { connectionId: st.connId, query: "SELECT 'DELETE FROM x' AS s" });
      assert(!String(r.json?.error ?? '').includes(roErr), '字符串中的关键字不应触发只读拦截');
      assert(r.status >= 400, '后续因连接不可达失败是预期');
      return '未被误报（进入连接阶段）';
    });
    await testCase('UAT-12-05', 'M12 数据查询安全', 'aggregate 接口注入 INSERT 被拦截（400）', async () => {
      const r = await admin.post('/api/data/aggregate', { connectionId: st.connId, query: "INSERT INTO t VALUES (1); SELECT 1 AS x", dimensions: ['x'], measures: [{ field: 'x', agg: 'sum' }] });
      assertStatus(r, 400, 'aggregate 注入');
      assert(String(r.json.error).includes(roErr), '应被只读校验拦截');
      return '400 已拦截';
    });
    await testCase('UAT-12-06', 'M12 数据查询安全', 'distinct 接口注入 TRUNCATE 被拦截（400）', async () => {
      const r = await admin.post('/api/data/distinct', { connectionId: st.connId, query: 'TRUNCATE TABLE t; SELECT 1 AS x', field: 'x' });
      assertStatus(r, 400, 'distinct 注入');
      assert(String(r.json.error).includes(roErr), '应被只读校验拦截');
      return '400 已拦截';
    });
    await testCase('UAT-12-07', 'M12 数据查询安全', '表清单接口在连接不可达时优雅失败', async () => {
      const r = await admin.post('/api/data/tables', { connectionId: st.connId });
      assert(r.status >= 400 && r.json?.error, `应 4xx + error，实际 ${r.status}`);
      return `HTTP ${r.status}`;
    });
    await testCase('UAT-12-08', 'M12 数据查询安全', '删除测试连接', async () => {
      const r = await admin.del(`/api/connections/${st.connId}`);
      assertStatus(r, 200, '删除连接');
      return 'ok';
    });

    /* ========== M13 引擎输出路径安全（P1-6 专项） ========== */
    console.log('M13 输出路径安全（P1-6）');
    await testCase('UAT-13-01', 'M13 输出路径安全', '恶意工作流绝对路径输出被拒且不落盘', async () => {
      const imp = await admin.post('/api/workflows', wfPayload('UAT-恶意输出', st.evilPath, false));
      assertStatus(imp, 201, '导入恶意工作流');
      const evilWfId = imp.json.id;
      const run = await admin.post(`/api/workflows/${evilWfId}/runs`, {});
      assertStatus(run, 202, '触发运行');
      const status = await poll(async () => {
        const r = await admin.get(`/api/runs/${run.json.runId}`);
        if (!['success', 'error', 'canceled'].includes(r.json?.run?.status)) return null;
        return r.json;
      }, { timeoutMs: 90_000 });
      assertEq(status.run.status, 'error', '恶意运行应以 error 终止');
      const badNode = status.nodes.find((n) => n.node_id === 'n3');
      assert(badNode?.status === 'error', '输出节点应失败');
      assert(String(badNode?.error ?? '').includes('路径越界'), `节点错误应含「路径越界」，实际 ${badNode?.error}`);
      assert(!fs.existsSync(st.evilPath), '恶意目标文件不应被创建');
      await admin.del(`/api/workflows/${evilWfId}`);
      return '运行 error，目标文件未创建';
    });

    /* ========== M14 AI 助手 ========== */
    console.log('M14 AI 助手');
    await testCase('UAT-14-01', 'M14 AI 助手', '助手状态接口（未配置时可用）', async () => {
      const r = await admin.get('/api/assistant/status');
      assertStatus(r, 200, 'assistant status');
      return snippet(r.raw, 100);
    });

    /* ========== M15 系统审计 ========== */
    console.log('M15 系统审计');
    await testCase('UAT-15-01', 'M15 系统审计', '审计日志列表（记录了此前操作）', async () => {
      const r = await admin.get('/api/admin/audit-logs?limit=5&offset=0');
      assertStatus(r, 200, '审计列表');
      assert(r.json.total > 0, 'total 应 >0');
      assert(r.json.items.length <= 5, 'limit 应生效');
      return `total=${r.json.total}`;
    });
    await testCase('UAT-15-02', 'M15 系统审计', '按 action 过滤（login）', async () => {
      const r = await admin.get('/api/admin/audit-logs?limit=50&action=login');
      assertStatus(r, 200, '过滤');
      assert(r.json.items.length > 0, '应含登录审计');
      assert(r.json.items.every((i) => i.action === 'login'), '过滤结果应全部为 login');
      return `${r.json.items.length} 条登录审计`;
    });
    await testCase('UAT-15-03', 'M15 系统审计', '分页（offset 翻页）', async () => {
      const p1 = await admin.get('/api/admin/audit-logs?limit=2&offset=0');
      const p2 = await admin.get('/api/admin/audit-logs?limit=2&offset=2');
      assertStatus(p1, 200, '第一页'); assertStatus(p2, 200, '第二页');
      if (p1.json.items.length === 2 && p2.json.items.length > 0) {
        assert(p1.json.items[0].id !== p2.json.items[0].id, '两页首条应不同');
        return '翻页正常';
      }
      return `数据量不足（p1=${p1.json.items.length} p2=${p2.json.items.length}），跳过对比`;
    });

    /* ========== M16 主页概览 ========== */
    console.log('M16 主页概览');
    await testCase('UAT-16-01', 'M16 主页概览', '近 7 天统计（结构与长度）', async () => {
      const r = await admin.get('/api/admin/overview?days=7');
      assertStatus(r, 200, 'overview');
      assertEq(r.json.days, 7, 'days');
      assertEq(r.json.dates.length, 7, 'dates 长度');
      for (const key of ['workflows', 'dashboards', 'models', 'connections', 'jobs', 'users', 'audits']) {
        assertEq(r.json.counts[key].length, 7, `counts.${key} 长度`);
      }
      return '7×7 结构完整';
    });

    /* ========== M17 系统设置 ========== */
    console.log('M17 系统设置');
    await testCase('UAT-17-01', 'M17 系统设置', '读取系统设置', async () => {
      const r = await admin.get('/api/admin/settings');
      assertStatus(r, 200, '读取设置');
      assertEq(r.json.maxConcurrentRuns, 2, '默认并发');
      return `并发=${r.json.maxConcurrentRuns}`;
    });
    await testCase('UAT-17-02', 'M17 系统设置', '修改并还原最大并发数', async () => {
      let r = await admin.put('/api/admin/settings', { maxConcurrentRuns: 3 });
      assertStatus(r, 200, '修改设置');
      let g = await admin.get('/api/admin/settings');
      assertEq(g.json.maxConcurrentRuns, 3, '修改后应生效');
      r = await admin.put('/api/admin/settings', { maxConcurrentRuns: 2 });
      assertStatus(r, 200, '还原设置');
      return '3→2 往返生效';
    });
    await testCase('UAT-17-03', 'M17 系统设置', '非管理员读取设置被拒（403）', async () => {
      const r = await wf.get('/api/admin/settings');
      assertStatus(r, 403, 'wfauthor 读设置');
      return '403';
    });

    /* ========== M18 桌面端（信息性） ========== */
    console.log('M18 桌面端');
    await testCase('UAT-18-01', 'M18 桌面端', '桌面端打包产物存在（信息性检查）', async () => {
      const appPath = path.join(ROOT, 'apps/desktop/release/mac-arm64/HUSTServer.app');
      assert(fs.existsSync(appPath), `未找到打包产物：${appPath}（如未打包则不适用）`);
      return 'HUSTServer.app 存在';
    });

    /* ========== M19 通知与偏好 ========== */
    console.log('M19 通知与界面偏好');
    await testCase('UAT-19-01', 'M19 通知与偏好', '通知列表', async () => {
      const r = await admin.get('/api/notifications');
      assertStatus(r, 200, '通知');
      return 'ok';
    });
    await testCase('UAT-19-02', 'M19 通知与偏好', '界面偏好', async () => {
      const r = await admin.get('/api/ui/preferences');
      assertStatus(r, 200, '偏好');
      return 'ok';
    });

    /* ========== M20 清理 ========== */
    console.log('M20 清理');
    await testCase('UAT-20-01', 'M20 清理', '删除 UAT 工作流', async () => {
      const r = await admin.del(`/api/workflows/${st.wfId}`);
      assertStatus(r, 200, '删除工作流');
      return 'ok';
    });

    /* ---------- 汇总 ---------- */
    const finishedAt = new Date();
    const pass = results.filter((r) => r.status === 'pass').length;
    const fail = results.filter((r) => r.status === 'fail').length;
    const moduleSummary = {};
    for (const r of results) {
      moduleSummary[r.module] ??= { total: 0, pass: 0, fail: 0 };
      moduleSummary[r.module].total++;
      moduleSummary[r.module][r.status]++;
    }
    const summary = {
      meta: {
        system: 'HUSTServer 个人数据工作台',
        type: 'UAT（黑盒验收测试）',
        startedAt: startedAt.toISOString(),
        finishedAt: finishedAt.toISOString(),
        durationSec: Math.round((finishedAt - startedAt) / 1000),
        gitSha,
        node: process.version,
        platform: `${os.platform()} ${os.arch()}`,
        port,
        mode: ISOLATED ? '隔离环境（临时数据目录）' : '默认环境（真实数据目录）',
        dataDir,
        secretsSource,
        adminUser: ADMIN_USER,
        serverEntry: 'apps/server/dist/index.js（当前工作区构建）',
      },
      summary: { total: results.length, pass, fail, passRate: `${((pass / results.length) * 100).toFixed(1)}%` },
      moduleSummary,
      results,
      serverLogTail: serverLog.slice(-120),
    };
    const outFile = path.join(RESULTS_DIR, `uat-results-${startedAt.getTime()}.json`);
    fs.writeFileSync(outFile, JSON.stringify(summary, null, 2), 'utf-8');
    fs.writeFileSync(path.join(RESULTS_DIR, 'server.log'), serverLog.join('\n'), 'utf-8');

    console.log(`\n=== 结果：${pass} 通过 / ${fail} 失败 / 共 ${results.length}（通过率 ${summary.summary.passRate}）===`);
    console.log(`结果 JSON：${outFile}`);

    // 默认环境模式：结束后清理本轮测试数据（审计/登录日志保留——留痕是预期行为）
    if (!ISOLATED) {
      await cleanupUatArtifacts(base, adminPass, dataDir).catch((e) => console.warn('收尾清理失败（忽略）：', e.message));
      console.log('默认环境测试数据已清理（uat_ 资源 / 测试用户 / 测试模型 / UAT-* 工作流等）');
    }
    await stopServer();
    if (baseDir) {
      // 隔离模式：清理临时数据目录（日志已在 results 目录）
      try { fs.rmSync(baseDir, { recursive: true, force: true }); } catch { /* ignore */ }
    }
    process.exitCode = fail > 0 ? 1 : 0;
  } catch (err) {
    console.error('\nUAT 执行中断：', err);
    fs.writeFileSync(path.join(RESULTS_DIR, 'server.log'), serverLog.join('\n'), 'utf-8');
    await stopServer();
    process.exitCode = 2;
  }
}

main();
