import { expect, test, type Page } from '@playwright/test';
import { call, login, shot } from '../support/ui.js';
import { seed } from '../support/seed.js';

/**
 * 模块 06：Job 编排（UAT-JOB-001 ~ 025）
 * 说明：Job 的节点配置、校验、调度、失败策略、跳过/禁用、串行执行均由接口建 Job + 运行 + 页面文案断言；
 * Job 编辑器交互（点击添加、检查器、设置弹窗、保存/运行、⌘S）走 UI。
 * SQL Server 相关用例因 seed 未提供连接而 skip。
 */

const IS_MAC = process.platform === 'darwin';
const MOD = IS_MAC ? 'Meta' : 'Control';
const uniq = (tag: string): string => `UAT-JOB-${tag}-${Date.now()}-${Math.floor(Math.random() * 1000)}`;

interface JNode {
  key: string;
  type: string;
  name: string;
  onFailure?: 'abort' | 'continue';
  mode?: 'run' | 'skip' | 'disable';
  x?: number;
  y?: number;
  [key: string]: unknown;
}

interface JEdge {
  source: string;
  target: string;
}

/** 加载模型节点（资源库 sales.csv）。 */
function modelNode(key: string, modelName: string, extra: Partial<JNode> = {}): JNode {
  return { key, type: 'load_model', name: key, source: 'file', modelName, resourcePath: 'sales.csv', ...extra };
}

/** 工作流节点。 */
function wfNode(key: string, workflowId: string, extra: Partial<JNode> = {}): JNode {
  return { key, type: 'workflow', name: key, workflowId, ...extra };
}

async function createJob(
  page: Page,
  name: string,
  nodes: JNode[],
  edges: JEdge[] = [],
  schedule?: Record<string, unknown>,
): Promise<any> {
  const body: Record<string, unknown> = { name, nodes, edges };
  if (schedule) body.schedule = schedule;
  const res = await call(page, 'post', '/api/jobs', body);
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body;
}

async function removeJob(page: Page, id: string | null | undefined): Promise<void> {
  if (!id) return;
  await call(page, 'delete', `/api/jobs/${id}`);
}

async function removeWorkflow(page: Page, id: string | null | undefined): Promise<void> {
  if (!id) return;
  await call(page, 'delete', `/api/workflows/${id}`);
}

async function removeModel(page: Page, name: string | null | undefined): Promise<void> {
  if (!name) return;
  await call(page, 'delete', `/api/models/${name}`);
}

async function createWorkflow(page: Page, name: string, nodes: unknown[], edges: unknown[]): Promise<string> {
  const workflow = { id: `wf-${Date.now()}`, name, nodes, edges, createdAt: 0, updatedAt: 0 };
  const res = await call(page, 'post', '/api/workflows', { name, workflow, mappings: [] });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.id as string;
}

async function startJob(page: Page, id: string): Promise<string> {
  const res = await call(page, 'post', `/api/jobs/${id}/runs`);
  expect(res.status, JSON.stringify(res.body)).toBe(202);
  return res.body.jobRunId as string;
}

async function waitJobRun(page: Page, runId: string, timeout = 45_000): Promise<any> {
  const deadline = Date.now() + timeout;
  let last: any = null;
  while (Date.now() < deadline) {
    const res = await call(page, 'get', `/api/job-runs/${runId}`);
    if (res.status === 200) {
      last = res.body;
      if (['success', 'error', 'canceled'].includes(res.body.jobRun.status)) return last;
    }
    await page.waitForTimeout(500);
  }
  return last;
}

/** 打开 Job 设置并保存名称/调度草稿。 */
async function openSettings(page: Page): Promise<void> {
  await page.getByTitle('Job 名称、描述与调度').click();
  await expect(page.getByText('Job 设置', { exact: true })).toBeVisible();
}

async function dragJobNode(page: Page, type: 'workflow' | 'sql' | 'load_model', dx = 320, dy = 280): Promise<void> {
  const label = type === 'workflow' ? '运行工作流' : type === 'sql' ? '运行 SQL' : '加载成模型';
  await page.getByTitle(`拖入画布或点击添加「${label}」`).click();
}

test.describe('06 Job 编排', () => {
  test('UAT-JOB-001 Job 列表', async ({ page }, info) => {
    const name = uniq('001');
    let jobId: string | null = null;
    try {
      await login(page, 'wf');
      jobId = (await createJob(page, name, [modelNode('n1', `uat_job_model_${Date.now()}`)])).id;
      await page.goto('/jobs');
      await page.waitForLoadState('networkidle');
      await expect(page.getByRole('heading', { name: 'Job 编排' })).toBeVisible();
      await expect(page.getByText('把工作流、SQL 与加载模型串成可定时运行的流水线。')).toBeVisible();
      await expect(page.getByRole('button', { name: '导入 Job', exact: true })).toBeVisible();
      await expect(page.getByRole('link', { name: '新建 Job', exact: true })).toBeVisible();
      for (const head of ['名称', '节点数', '调度', '最近运行', '更新时间', '操作']) {
        await expect(page.getByRole('columnheader', { name: head })).toBeVisible();
      }
      await expect(page.getByRole('link', { name, exact: true })).toBeVisible();
      await expect(page.getByText('从未运行')).toBeVisible();
      await expect(page.getByText('共 1 个 Job')).toBeVisible();
      const list = await call(page, 'get', '/api/jobs');
      expect(list.status).toBe(200);
      expect(list.body.items.some((j: { id: string }) => j.id === jobId)).toBe(true);
      await shot(page, info, 'UAT-JOB-001', 'Job 列表');
    } finally {
      await removeJob(page, jobId);
    }
  });

  test('UAT-JOB-002 新建 Job', async ({ page }) => {
    await login(page, 'wf', '/jobs/new');
    await expect(page.getByText('未命名 Job')).toBeVisible();
    await expect(page.getByText('节点属性')).toBeVisible();
    await page.getByRole('button', { name: '保存', exact: true }).click();
    await expect(page.getByText('请填写 Job 名称')).toBeVisible();
    await openSettings(page);
    await page.getByLabel('名称（必填）').fill(uniq('002'));
    await page.getByRole('button', { name: '确定', exact: true }).click();
    await expect(page.getByText('Job 设置', { exact: true })).toHaveCount(0);
    await page.getByRole('button', { name: '保存', exact: true }).click();
    await expect(page.getByText('请至少添加一个节点')).toBeVisible();
  });

  test('UAT-JOB-003 添加工作流节点', async ({ page }, info) => {
    const name = uniq('003');
    const wfName = `${name}-wf`;
    let jobId: string | null = null;
    let workflowId: string | null = null;
    try {
      await login(page, 'wf');
      workflowId = await createWorkflow(page, wfName, [
        { id: 'a', kind: 'inputCsv', name: '读取', position: { x: 0, y: 0 }, config: { path: 'sales.csv' } },
        { id: 'b', kind: 'outputCsv', name: '写出', position: { x: 300, y: 0 }, config: { path: `${name}.csv` } },
      ], [{ id: 'e-ab', source: 'a', target: 'b' }]);
      // 工作流下拉在页面挂载时加载，先建工作流再进编辑器才能选中
      await page.goto('/jobs/new');
      await page.waitForLoadState('networkidle');
      await dragJobNode(page, 'workflow');
      await expect(page.getByText('已添加「运行工作流」节点')).toBeVisible();
      await expect(page.getByText(/节点 n_/)).toBeVisible();
      await expect(page.getByText('配置未完成：未选择工作流')).toBeVisible();
      // Field 的 label 包裹 select，其文本包含 option 文案，故用 span 精确定位字段
      await page.locator('label:has(span:text-is("工作流")) select').selectOption({ label: wfName });
      await expect(page.getByText('配置未完成：未选择工作流')).toHaveCount(0);
      // 保存前需在 Job 设置中填写名称
      await openSettings(page);
      await page.getByLabel('名称（必填）').fill(name);
      await page.getByRole('button', { name: '确定', exact: true }).click();
      const created = page.waitForResponse(
        (res) => res.url().endsWith('/api/jobs') && res.request().method() === 'POST',
      );
      await page.getByRole('button', { name: '保存', exact: true }).click();
      jobId = (await (await created).json()).id as string;
      await expect(page).toHaveURL(new RegExp(`/jobs/${jobId}$`));
      const detail = await call(page, 'get', `/api/jobs/${jobId}`);
      expect(detail.status).toBe(200);
      expect(detail.body.nodes[0].config.workflowId).toBe(workflowId);
      await shot(page, info, 'UAT-JOB-003', '工作流节点');
    } finally {
      await removeJob(page, jobId);
      await removeWorkflow(page, workflowId);
    }
  });

  test('UAT-JOB-004 添加 SQL 节点', async ({ page }) => {
    test.skip(true, 'seed 未创建 SQL Server 连接，无法配置并运行 SQL 节点');
    await login(page, 'wf', '/jobs/new');
  });

  test('UAT-JOB-005 添加加载模型节点', async ({ page }) => {
    const name = uniq('005');
    const modelName = `uat_job_model_${Date.now()}`;
    let jobId: string | null = null;
    try {
      await login(page, 'wf', '/jobs/new');
      await dragJobNode(page, 'load_model');
      await expect(page.getByText('已添加「加载成模型」节点')).toBeVisible();
      await expect(page.getByText('数据来源')).toBeVisible();
      await expect(page.getByText('资源文件', { exact: true })).toBeVisible();
      await page.locator('label:has(span:text-is("资源文件")) select').selectOption({ label: 'sales.csv' });
      await page.getByLabel(/模型名/).fill(modelName);
      await expect(page.getByText(/配置未完成/)).toHaveCount(0);
      await openSettings(page);
      await page.getByLabel('名称（必填）').fill(name);
      await page.getByRole('button', { name: '确定', exact: true }).click();
      const created = page.waitForResponse(
        (res) => res.url().endsWith('/api/jobs') && res.request().method() === 'POST',
      );
      await page.getByRole('button', { name: '保存', exact: true }).click();
      jobId = (await (await created).json()).id as string;
      await expect(page).toHaveURL(new RegExp(`/jobs/${jobId}$`));
      const detail = await call(page, 'get', `/api/jobs/${jobId}`);
      expect(detail.status).toBe(200);
      expect(detail.body.nodes[0].config).toMatchObject({
        source: 'file',
        modelName,
        resourcePath: 'sales.csv',
      });
    } finally {
      await removeJob(page, jobId);
    }
  });

  test('UAT-JOB-006 节点检查器', async ({ page }) => {
    let jobId: string | null = null;
    try {
      await login(page, 'wf', '/jobs/new');
      await dragJobNode(page, 'load_model');
      await expect(page.getByText('节点 n_', { exact: false })).toBeVisible();
      await expect(page.getByText('节点名称')).toBeVisible();
      await expect(page.getByText('失败策略')).toBeVisible();
      await expect(page.getByText('运行模式')).toBeVisible();
      await expect(page.getByRole('button', { name: '删除节点', exact: true })).toBeVisible();
      await page.getByLabel('失败策略').selectOption('continue');
      await expect(page.getByText('失败继续')).toBeVisible();
      await page.getByLabel('运行模式').selectOption('skip');
      await expect(page.getByText('跳过', { exact: true }).first()).toBeVisible();
      await page.getByLabel('运行模式').selectOption('disable');
      await expect(page.getByText('禁用（含下游）')).toBeVisible();

      // 上游禁用提示：接口创建 n1(禁用) → n2 的 Job，选中下游节点检查提示
      await page.goto('/jobs');
      const created = await createJob(page, uniq('006'), [
        modelNode('n1', `uat_job_m_${Date.now()}`, { mode: 'disable' }),
        modelNode('n2', `uat_job_m2_${Date.now()}`),
      ], [{ source: 'n1', target: 'n2' }]);
      jobId = created.id;
      await page.goto(`/jobs/${jobId}`);
      await page.waitForLoadState('networkidle');
      await expect(page.locator('.react-flow__node[data-id="n2"]')).toBeVisible();
      await page.locator('.react-flow__node[data-id="n2"]').click();
      await expect(page.getByText('上游存在禁用节点，本节点不会执行。')).toBeVisible();
    } finally {
      await removeJob(page, jobId);
    }
  });

  test('UAT-JOB-007 保存校验', async ({ page }) => {
    const modelName = `uat_job_model_${Date.now()}`;
    await login(page, 'wf', '/jobs/new');
    await page.getByRole('button', { name: '保存', exact: true }).click();
    await expect(page.getByText('请填写 Job 名称')).toBeVisible();
    await openSettings(page);
    await page.getByLabel('名称（必填）').fill(uniq('007'));
    await page.getByRole('button', { name: '确定', exact: true }).click();
    await page.getByRole('button', { name: '保存', exact: true }).click();
    await expect(page.getByText('请至少添加一个节点')).toBeVisible();

    await dragJobNode(page, 'load_model');
    await page.locator('label:has(span:text-is("资源文件")) select').selectOption({ label: 'sales.csv' });
    await page.getByLabel(/模型名/).fill(modelName);
    await openSettings(page);
    await page.getByRole('checkbox').check();
    await page.locator('label:has(span:text-is("频次")) select').selectOption('cron');
    await page.getByLabel('cron 表达式（5 段）').fill('');
    await page.getByRole('button', { name: '确定', exact: true }).click();
    await page.getByRole('button', { name: '保存', exact: true }).click();
    await expect(page.getByText('请填写 cron 表达式')).toBeVisible();
  });

  test('UAT-JOB-008 环路检测', async ({ page }) => {
    await login(page, 'wf');
    const nodes = [modelNode('a', `uat_job_cycle_${Date.now()}`), modelNode('b', `uat_job_cycle2_${Date.now()}`)];
    const cycle = await call(page, 'post', '/api/jobs', { name: uniq('008-cycle'), nodes, edges: [{ source: 'a', target: 'b' }, { source: 'b', target: 'a' }] });
    expect(cycle.status).toBe(400);
    expect(cycle.body.error).toContain('存在循环依赖');
    const self = await call(page, 'post', '/api/jobs', { name: uniq('008-self'), nodes, edges: [{ source: 'a', target: 'a' }] });
    expect(self.status).toBe(400);
    expect(self.body.error).toBe('不能连接到自身');
    const dup = await call(page, 'post', '/api/jobs', { name: uniq('008-dup'), nodes, edges: [{ source: 'a', target: 'b' }, { source: 'a', target: 'b' }] });
    expect(dup.status).toBe(400);
    expect(dup.body.error).toBe('存在重复连线');
  });

  test('UAT-JOB-009 节点 key 与规模限制', async ({ page }) => {
    await login(page, 'wf');
    const valid = modelNode('n_ok', `uat_job_key_${Date.now()}`);
    const badKey = await call(page, 'post', '/api/jobs', { name: uniq('009-key'), nodes: [{ ...valid, key: 'bad key!' }] });
    expect(badKey.status).toBe(400);
    expect(badKey.body.error).toBe('节点标识不合法或重复');
    const dupKey = await call(page, 'post', '/api/jobs', { name: uniq('009-dup'), nodes: [valid, { ...valid, name: 'dup' }] });
    expect(dupKey.status).toBe(400);
    expect(dupKey.body.error).toBe('节点标识不合法或重复');
    const tooMany = await call(page, 'post', '/api/jobs', {
      name: uniq('009-many'),
      nodes: Array.from({ length: 201 }, (_, i) => modelNode(`k${i}`, `uat_many_${i}`)),
    });
    expect(tooMany.status).toBe(400);
    expect(tooMany.body.error).toBe('节点数量需在 1-200 之间');
  });

  test('UAT-JOB-010 每天调度', async ({ page }) => {
    const name = uniq('010');
    let id: string | null = null;
    try {
      await login(page, 'wf');
      id = (await createJob(page, name, [modelNode('n1', `uat_job_daily_${Date.now()}`)], [], {
        enabled: true, freqType: 'daily', time: '08:00', timezone: 'Asia/Shanghai',
      })).id;
      const detail = await call(page, 'get', `/api/jobs/${id}`);
      expect(detail.body.schedule.enabled).toBe(true);
      expect(detail.body.schedule.freqType).toBe('daily');
      expect(detail.body.schedule.cronExpr).toBe('0 8 * * *');
      expect(detail.body.nextRunAt).toBeGreaterThan(0);
      await page.goto('/jobs');
      await page.waitForLoadState('networkidle');
      await expect(page.getByText(/每天 08:00/)).toBeVisible();
    } finally {
      await removeJob(page, id);
    }
  });

  test('UAT-JOB-011 每周与每月调度', async ({ page }) => {
    const weekly = uniq('011-weekly');
    const monthly = uniq('011-monthly');
    let id1: string | null = null;
    let id2: string | null = null;
    try {
      await login(page, 'wf');
      id1 = (await createJob(page, weekly, [modelNode('n1', `uat_job_week_${Date.now()}`)], [], {
        enabled: true, freqType: 'weekly', time: '09:30', weekday: 1, timezone: 'Asia/Shanghai',
      })).id;
      id2 = (await createJob(page, monthly, [modelNode('n1', `uat_job_month_${Date.now()}`)], [], {
        enabled: true, freqType: 'monthly', time: '08:00', monthDay: 15, timezone: 'Asia/Shanghai',
      })).id;
      const w = await call(page, 'get', `/api/jobs/${id1}`);
      expect(w.body.schedule.cronExpr).toBe('30 9 * * 1');
      const m = await call(page, 'get', `/api/jobs/${id2}`);
      expect(m.body.schedule.cronExpr).toBe('0 8 15 * *');
      await page.goto('/jobs');
      await page.waitForLoadState('networkidle');
      await expect(page.getByText(/每周一 09:30/)).toBeVisible();
      await expect(page.getByText(/每月 15 日 08:00/)).toBeVisible();
    } finally {
      await removeJob(page, id1);
      await removeJob(page, id2);
    }
  });

  test('UAT-JOB-012 自定义 cron', async ({ page }) => {
    let id: string | null = null;
    try {
      await login(page, 'wf');
      id = (await createJob(page, uniq('012'), [modelNode('n1', `uat_job_cron_${Date.now()}`)], [], {
        enabled: true, freqType: 'cron', cronExpr: '*/15 * * * *', timezone: 'Asia/Shanghai',
      })).id;
      const detail = await call(page, 'get', `/api/jobs/${id}`);
      expect(detail.body.schedule.freqType).toBe('cron');
      expect(detail.body.schedule.cronExpr).toBe('*/15 * * * *');
      const invalid = await call(page, 'post', '/api/jobs', {
        name: uniq('012-invalid'),
        nodes: [modelNode('n1', `uat_job_cron_bad_${Date.now()}`)],
        schedule: { enabled: true, freqType: 'cron', cronExpr: '0 0 * *' },
      });
      expect(invalid.status).toBe(400);
      expect(invalid.body.error).toBe('cron 表达式或时区无效');
    } finally {
      await removeJob(page, id);
    }
  });

  test('UAT-JOB-014 ⌘S 保存', async ({ page }) => {
    const name = uniq('014');
    let id: string | null = null;
    try {
      await login(page, 'wf');
      id = (await createJob(page, name, [modelNode('n1', `uat_job_cmd_${Date.now()}`)])).id;
      await page.goto(`/jobs/${id}`);
      await page.waitForLoadState('networkidle');
      await openSettings(page);
      const renamed = `${name}-saved`;
      await page.getByLabel('名称（必填）').fill(renamed);
      await page.getByRole('button', { name: '确定', exact: true }).click();
      await expect(page.getByText('未保存')).toBeVisible();
      await page.keyboard.press(`${MOD}+S`);
      await expect(page.getByText('保存成功')).toBeVisible();
      await expect.poll(async () => (await call(page, 'get', `/api/jobs/${id}`)).body.name, { timeout: 10_000 }).toBe(renamed);
    } finally {
      await removeJob(page, id);
    }
  });

  test('UAT-JOB-015 未保存禁止运行', async ({ page }) => {
    const name = uniq('015');
    let id: string | null = null;
    try {
      await login(page, 'wf');
      id = (await createJob(page, name, [modelNode('n1', `uat_job_run_${Date.now()}`)])).id;
      await page.goto(`/jobs/${id}`);
      await page.waitForLoadState('networkidle');
      await openSettings(page);
      await page.getByLabel('名称（必填）').fill(`${name}-dirty`);
      await page.getByRole('button', { name: '确定', exact: true }).click();
      const run = page.getByRole('button', { name: '运行', exact: true });
      await expect(run).toBeDisabled();
      await expect(run).toHaveAttribute('title', '请先保存');
      await page.getByRole('button', { name: '保存', exact: true }).click();
      await expect(page.getByText('保存成功')).toBeVisible();
      await expect(run).toBeEnabled();
      await expect(run).toHaveAttribute('title', '运行 Job');
    } finally {
      await removeJob(page, id);
    }
  });

  test('UAT-JOB-016 手动运行 Job', async ({ page }) => {
    const modelName = `uat_job_run_model_${Date.now()}`;
    let id: string | null = null;
    let runId: string | null = null;
    try {
      await login(page, 'wf');
      id = (await createJob(page, uniq('016'), [modelNode('n1', modelName)])).id;
      await page.goto(`/jobs/${id}`);
      await page.waitForLoadState('networkidle');
      await page.getByRole('button', { name: '运行', exact: true }).click();
      await expect(page.getByText('运行成功', { exact: true })).toBeVisible({ timeout: 25_000 });
      const runs = await call(page, 'get', `/api/jobs/${id}/runs?limit=1`);
      expect(runs.status).toBe(200);
      runId = runs.body.items[0].id;
      const detail = await waitJobRun(page, runId!);
      expect(detail.jobRun.status).toBe('success');
      expect(detail.steps[0].status).toBe('success');
      expect(detail.steps[0].type).toBe('load_model');
    } finally {
      await removeJob(page, id);
      await removeModel(page, modelName);
    }
  });

  test('UAT-JOB-017 失败策略（中止与继续）', async ({ page }) => {
    const s = seed();
    const badWfName = uniq('017-bad-wf');
    let badWf: string | null = null;
    let abortJob: string | null = null;
    let continueJob: string | null = null;
    try {
      await login(page, 'wf');
      badWf = await createWorkflow(page, badWfName, [
        { id: 'a', kind: 'inputCsv', name: '读取', position: { x: 0, y: 0 }, config: { path: `/tmp/uat-job-missing-${Date.now()}.csv` } },
        { id: 'b', kind: 'browser', name: '浏览', position: { x: 300, y: 0 }, config: {} },
      ], [{ id: 'e-ab', source: 'a', target: 'b' }]);
      const base = [
        modelNode('n0', `uat_job_ok_${Date.now()}`),
        wfNode('n1', badWf),
        modelNode('n2', `uat_job_down_${Date.now()}`),
        modelNode('n3', `uat_job_sibling_${Date.now()}`),
      ];
      const edges = [
        { source: 'n0', target: 'n1' },
        { source: 'n1', target: 'n2' },
        { source: 'n0', target: 'n3' },
      ];
      base[1]!.onFailure = 'abort';
      abortJob = (await createJob(page, uniq('017-abort'), base, edges)).id;
      const abortRun = await waitJobRun(page, await startJob(page, abortJob));
      expect(abortRun.jobRun.status).toBe('error');
      const steps = abortRun.steps;
      expect(steps.find((x: any) => x.node_key === 'n0').status).toBe('success');
      expect(steps.find((x: any) => x.node_key === 'n1').status).toBe('error');
      expect(steps.find((x: any) => x.node_key === 'n2').status).toBe('skipped');
      expect(steps.find((x: any) => x.node_key === 'n3').status).toBe('success');

      base[1]!.onFailure = 'continue';
      continueJob = (await createJob(page, uniq('017-continue'), base, edges)).id;
      const contRun = await waitJobRun(page, await startJob(page, continueJob));
      expect(contRun.jobRun.status).toBe('error');
      expect(contRun.steps.find((x: any) => x.node_key === 'n1').status).toBe('error');
      expect(contRun.steps.find((x: any) => x.node_key === 'n2').status).toBe('success');
    } finally {
      await removeJob(page, abortJob);
      await removeJob(page, continueJob);
      await removeWorkflow(page, badWf);
      expect(s.workflowId).toBeTruthy();
    }
  });

  test('UAT-JOB-018 跳过与禁用节点', async ({ page }) => {
    let skipJob: string | null = null;
    let disableJob: string | null = null;
    try {
      await login(page, 'wf');
      const nodes = [
        modelNode('n1', `uat_job_skip_${Date.now()}`),
        modelNode('n2', `uat_job_skip2_${Date.now()}`),
      ];
      const edges = [{ source: 'n1', target: 'n2' }];
      nodes[0]!.mode = 'skip';
      skipJob = (await createJob(page, uniq('018-skip'), nodes, edges)).id;
      const skipped = await waitJobRun(page, await startJob(page, skipJob));
      expect(skipped.jobRun.status).toBe('success');
      expect(skipped.steps.find((x: any) => x.node_key === 'n1').status).toBe('skipped');
      expect(skipped.steps.find((x: any) => x.node_key === 'n2').status).toBe('success');

      // 禁用 n1 会级联禁用下游 n2；服务端在「无可执行节点」时拒绝触发，
      // 因此另加一个独立节点 n3，保证 Job 仍可运行并观察禁用节点的跳过结果。
      nodes[0]!.mode = 'disable';
      nodes.push(modelNode('n3', `uat_job_skip3_${Date.now()}`));
      disableJob = (await createJob(page, uniq('018-disable'), nodes, edges)).id;
      const disabled = await waitJobRun(page, await startJob(page, disableJob));
      expect(disabled.steps.find((x: any) => x.node_key === 'n1').status).toBe('skipped');
      expect(disabled.steps.find((x: any) => x.node_key === 'n2').status).toBe('skipped');
      expect(disabled.steps.find((x: any) => x.node_key === 'n3').status).toBe('success');
    } finally {
      await removeJob(page, skipJob);
      await removeJob(page, disableJob);
    }
  });

  test('UAT-JOB-019 取消 Job 运行（重复取消 409）', async ({ page }) => {
    let id: string | null = null;
    let runId: string | null = null;
    try {
      await login(page, 'wf');
      id = (await createJob(page, uniq('019'), [modelNode('n1', `uat_job_cancel_${Date.now()}`)])).id;
      runId = await startJob(page, id);
      const detail = await waitJobRun(page, runId);
      expect(detail.jobRun.status).toBe('success');
      const cancel = await call(page, 'post', `/api/job-runs/${runId}/cancel`);
      expect(cancel.status).toBe(409);
      expect(cancel.body.code).toBe('JOB_RUN_NOT_CANCELABLE');
      expect(cancel.body.error).toBe('当前运行不可取消');
      await page.goto(`/job-runs/${runId}`);
      await page.waitForLoadState('networkidle');
      await expect(page.getByRole('heading', { name: 'Job 运行详情' })).toBeVisible();
      await expect(page.getByText('步骤明细')).toBeVisible();
      await expect(page.getByText('成功').first()).toBeVisible();
    } finally {
      await removeJob(page, id);
    }
  });

  test('UAT-JOB-020 Job 日志', async ({ page }, info) => {
    const name = uniq('020');
    let id: string | null = null;
    try {
      await login(page, 'wf');
      id = (await createJob(page, name, [modelNode('n1', `uat_job_log_${Date.now()}`)])).id;
      await waitJobRun(page, await startJob(page, id));
      await page.goto('/jobs?tab=logs');
      await page.waitForLoadState('networkidle');
      await expect(page.getByRole('heading', { name: 'Job 日志' })).toBeVisible();
      for (const head of ['运行时间', 'Job 名称', '触发方式', '运行结果', '耗时', '错误', '操作']) {
        await expect(page.getByRole('columnheader', { name: head })).toBeVisible();
      }
      await expect(page.getByRole('cell', { name, exact: true })).toBeVisible();
      await expect(page.getByText(/共 \d+ 条运行记录，已显示 \d+ 条/)).toBeVisible();
      await page.getByRole('button', { name: '详细', exact: true }).first().click();
      await expect(page.getByText('运行详情', { exact: true })).toBeVisible();
      // 详情弹窗内有两个「关闭」（标题栏图标 + 底部按钮），底部按钮用文本定位
      await expect(page.getByText('关闭', { exact: true })).toBeVisible();
      await expect(page.getByRole('link', { name: '完整页面', exact: true })).toBeVisible();
      await shot(page, info, 'UAT-JOB-020', '日志详情');
    } finally {
      await removeJob(page, id);
    }
  });

  test('UAT-JOB-021 导入 Job', async ({ page }) => {
    const name = uniq('021');
    let original: string | null = null;
    let imported: string | null = null;
    try {
      await login(page, 'wf');
      original = (await createJob(page, name, [modelNode('n1', `uat_job_import_${Date.now()}`)])).id;
      const exported = await call(page, 'get', `/api/jobs/${original}/export`);
      expect(exported.status).toBe(200);
      const res = await call(page, 'post', '/api/jobs/import', exported.body);
      expect(res.status).toBe(201);
      expect(res.body.name).toBe(`${name} (2)`);
      expect(res.body.warnings.length).toBeGreaterThan(0);
      expect(res.body.warnings.join('\n')).toMatch(/已存在同名 Job/);
      imported = res.body.id;

      await page.goto('/jobs');
      await page.waitForLoadState('networkidle');
      await page.locator('input[type="file"]').setInputFiles({
        name: 'broken.json',
        mimeType: 'application/json',
        buffer: Buffer.from('{not-json'),
      });
      await expect(page.getByText('文件不是合法的 JSON')).toBeVisible();
    } finally {
      await removeJob(page, imported);
      await removeJob(page, original);
    }
  });

  test('UAT-JOB-022 导出 Job', async ({ page }) => {
    const name = uniq('022');
    let id: string | null = null;
    try {
      await login(page, 'wf');
      id = (await createJob(page, name, [modelNode('n1', `uat_job_export_${Date.now()}`)])).id;
      const exported = await call(page, 'get', `/api/jobs/${id}/export`);
      expect(exported.status).toBe(200);
      expect(exported.body.kind).toBe('hustserver.job');
      expect(exported.body.version).toBe(2);
      expect(exported.body.job.name).toBe(name);
      expect(exported.body.job.nodes).toHaveLength(1);
      expect(exported.body.job.nodes[0].type).toBe('load_model');
      expect(exported.body.job.nodes[0].config.modelName).toBeTruthy();
      await page.goto('/jobs');
      await page.waitForLoadState('networkidle');
      await page.getByRole('row', { name: new RegExp(name) }).getByRole('button', { name: '导出', exact: true }).click();
      await expect(page.getByText(`已导出「${name}」`)).toBeVisible();
    } finally {
      await removeJob(page, id);
    }
  });

  test('UAT-JOB-023 删除 Job', async ({ page }) => {
    const name = uniq('023');
    let id: string | null = null;
    try {
      await login(page, 'wf');
      id = (await createJob(page, name, [modelNode('n1', `uat_job_del_${Date.now()}`)])).id;
      await page.goto('/jobs');
      await page.waitForLoadState('networkidle');
      const row = page.getByRole('row', { name: new RegExp(name) });
      await expect(row).toBeVisible();
      page.once('dialog', (dialog) => void dialog.accept());
      await row.getByRole('button', { name: '删除', exact: true }).click();
      await expect(row).toHaveCount(0);
      const list = await call(page, 'get', '/api/jobs');
      expect(list.body.items.some((j: { id: string }) => j.id === id)).toBe(false);
      id = null;
    } finally {
      await removeJob(page, id);
    }
  });

  test('UAT-JOB-024 Job 串行执行', async ({ page }) => {
    const ids: string[] = [];
    try {
      await login(page, 'wf');
      for (let i = 0; i < 4; i += 1) {
        const job = await createJob(page, uniq(`024-${i}`), [
          modelNode('n1', `uat_job_serial_${i}_${Date.now()}`),
        ]);
        ids.push(job.id);
      }
      const runIds = [];
      for (const id of ids) runIds.push(await startJob(page, id));
      let maxActive = 0;
      for (let i = 0; i < 12; i += 1) {
        const statuses = await Promise.all(
          runIds.map(async (rid) => (await call(page, 'get', `/api/job-runs/${rid}`)).body.jobRun.status),
        );
        maxActive = Math.max(maxActive, statuses.filter((x) => x === 'running').length);
        await page.waitForTimeout(400);
      }
      expect(maxActive).toBeLessThanOrEqual(1);
      for (const rid of runIds) {
        const detail = await waitJobRun(page, rid);
        expect(detail.jobRun.status).toBe('success');
      }
    } finally {
      for (const id of ids) await removeJob(page, id);
    }
  });

  test('UAT-JOB-025 无权限访问', async ({ page }) => {
    await login(page, 'dash', '/jobs');
    await expect(page.getByText('无权访问。')).toBeVisible();
    await expect(page.getByRole('link', { name: 'Job', exact: true })).toHaveCount(0);
    const res = await call(page, 'get', '/api/jobs');
    expect(res.status).toBe(403);
  });

  // 放在模块末尾执行：服务端对非法时区返回内部错误且会把非法任务落库，
  // 该记录会污染后续调度同步（使其余 Job 创建/运行返回 500），因此本用例最后运行。
  test('UAT-JOB-013 时区配置', async ({ page }) => {
    let id: string | null = null;
    const badName = uniq('013-invalid');
    try {
      await login(page, 'wf');
      id = (await createJob(page, uniq('013'), [modelNode('n1', `uat_job_tz_${Date.now()}`)], [], {
        enabled: true, freqType: 'daily', time: '08:00', timezone: 'UTC',
      })).id;
      const detail = await call(page, 'get', `/api/jobs/${id}`);
      expect(detail.body.schedule.timezone).toBe('UTC');
      const invalid = await call(page, 'post', '/api/jobs', {
        name: badName,
        nodes: [modelNode('n1', `uat_job_tz_bad_${Date.now()}`)],
        schedule: { enabled: true, freqType: 'daily', time: '08:00', timezone: 'Bad/Zone' },
      });
      expect(invalid.status).toBe(400);
      expect(invalid.body.error).toBe('cron 表达式或时区无效');
    } finally {
      await removeJob(page, id);
      // 服务端对非法时区返回 500 且可能已落库，清理掉以防污染后续调度
      const list = await call(page, 'get', '/api/jobs');
      const bad = (list.body.items ?? []).find((j: { name: string; id: string }) => j.name === badName);
      if (bad) await removeJob(page, bad.id);
    }
  });

  // 多个 Job 运行用例通过 load_model 节点创建了 uat_job_* 模型，finally 仅删 Job。
  // 这里统一清理，避免残留模型影响后续模块（如仪表板 AI 智能体的模型自动识别）。
  test.afterAll(async ({ browser }) => {
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    await login(page, 'admin');
    const res = await call(page, 'get', '/api/models');
    for (const m of (res.body.items ?? []) as Array<{ name: string }>) {
      if (m.name.startsWith('uat_job_')) {
        await call(page, 'delete', `/api/models/${encodeURIComponent(m.name)}`);
      }
    }
    await ctx.close();
  });
});
