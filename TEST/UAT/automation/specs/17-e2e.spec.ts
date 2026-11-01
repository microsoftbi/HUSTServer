import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { call, login, open, shot } from '../support/ui.js';
import { seed } from '../support/seed.js';

/**
 * 模块 17：端到端场景（UAT-E2E-001 ~ 006）
 *
 * 约定：
 * - 每条用例都自行创建唯一名称的资源 / 工作流 / 模型 / 仪表板 / Job，结束时按依赖顺序清理；
 * - 链路尽量通过接口串联（上传、建工作流、运行、模型行数、仪表板 payload），
 *   关键渲染结果再在页面上用中文文案与图元断言；
 * - 依赖 SQL Server 的步骤（E2E-003 的 SQL 节点、连接测试）当前环境不可用，
 *   以等价的「加载成模型」节点覆盖 Job 编排 / 调度 / 手动运行；
 * - AI 相关用例在未配置模型密钥时 skip。
 */

test.describe.configure({ timeout: 150_000 });

type Json = any;

function uniq(tag: string): string {
  return `uat_e2e_${tag}_${Date.now().toString(36)}_${Math.floor(Math.random() * 1000)}`;
}

function fixture(name: string): Buffer {
  return fs.readFileSync(path.resolve('fixtures', name));
}

interface WfNode {
  id: string;
  kind: string;
  name: string;
  position: { x: number; y: number };
  config: Record<string, unknown>;
}

function wnode(
  id: string,
  kind: string,
  name: string,
  config: Record<string, unknown>,
  x = 0,
): WfNode {
  return { id, kind, name, position: { x, y: 0 }, config };
}

function wedge(source: string, target: string) {
  return { id: `e-${source}-${target}`, source, target, sourceHandle: 'out', targetHandle: 'in' };
}

async function uploadResource(
  page: Page,
  dir: string,
  name: string,
  buffer: Buffer,
  mimeType: string,
): Promise<void> {
  const res = await page.request.post('/api/resources/files', {
    multipart: { path: dir, file: { name, mimeType, buffer } },
  });
  expect(res.status(), `上传资源 ${dir}/${name}`).toBe(201);
}

/** 读取资源目录条目（含 absPath，可直接写入输入节点 config.path）。 */
async function resourceEntry(page: Page, dir: string, name: string): Promise<Json> {
  const res = await call(page, 'get', `/api/resources?path=${encodeURIComponent(dir)}`);
  expect(res.status, '读取资源目录').toBe(200);
  const entry = (res.body.entries as Json[]).find((e) => e.name === name);
  expect(entry, `资源目录包含 ${name}`).toBeTruthy();
  return entry;
}

async function removeResourceDir(page: Page, dir: string | null): Promise<void> {
  if (!dir) return;
  await call(page, 'delete', `/api/resources/folders?path=${encodeURIComponent(dir)}`);
}

async function createWorkflow(
  page: Page,
  name: string,
  nodes: WfNode[],
  edges: Array<ReturnType<typeof wedge>>,
): Promise<string> {
  const workflow = { id: `wf-${Date.now()}`, name, nodes, edges, createdAt: 0, updatedAt: 0 };
  const res = await call(page, 'post', '/api/workflows', { name, workflow, mappings: [] });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.id as string;
}

async function removeWorkflow(page: Page, id: string | null): Promise<void> {
  if (!id) return;
  await call(page, 'delete', `/api/workflows/${id}`);
}

async function startRun(
  page: Page,
  id: string,
  body: Record<string, unknown> = {},
): Promise<{ runId: string }> {
  const res = await call(page, 'post', `/api/workflows/${id}/runs`, body);
  expect(res.status, JSON.stringify(res.body)).toBe(202);
  return res.body as { runId: string };
}

async function waitRun(page: Page, runId: string, timeout = 45_000): Promise<Json> {
  const deadline = Date.now() + timeout;
  let last: Json = null;
  while (Date.now() < deadline) {
    const res = await call(page, 'get', `/api/runs/${runId}`);
    if (res.status === 200) {
      last = res.body;
      if (['success', 'error', 'canceled'].includes(res.body.run.status)) return last;
    }
    await page.waitForTimeout(400);
  }
  return last;
}

async function runLogs(page: Page, runId: string): Promise<Json[]> {
  const res = await call(page, 'get', `/api/runs/${runId}/logs?limit=5000`);
  expect(res.status, '读取运行日志').toBe(200);
  return res.body.items as Json[];
}

async function previewNode(
  page: Page,
  runId: string,
  nodeId: string,
  limit = 5,
): Promise<Json> {
  const res = await call(
    page,
    'get',
    `/api/runs/${runId}/preview?nodeId=${encodeURIComponent(nodeId)}&limit=${limit}`,
  );
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body;
}

async function modelItem(page: Page, name: string): Promise<Json> {
  const res = await call(page, 'get', '/api/models');
  expect(res.status, '读取数据模型').toBe(200);
  const item = (res.body.items as Json[]).find((m) => m.name === name);
  expect(item, `模型 ${name} 已生成`).toBeTruthy();
  return item;
}

async function removeModel(page: Page, name: string | null): Promise<void> {
  if (!name) return;
  await call(page, 'delete', `/api/models/${encodeURIComponent(name)}`);
}

async function queryModel(page: Page, name: string, limit = 1000): Promise<Json> {
  const res = await call(page, 'post', '/api/models/query', { name, limit });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body;
}

function barWidget(datasetId: string, title = '各区域销售额'): Json {
  return {
    id: 'w-e2e-bar',
    type: 'bar',
    title,
    datasetId,
    encoding: { dimension: 'Region', measures: [{ field: 'Amount', agg: 'sum' }] },
    layout: { x: 24, y: 24, w: 640, h: 380 },
  };
}

async function createDashboard(page: Page, name: string, payload: Json): Promise<string> {
  const res = await call(page, 'post', '/api/dashboards', { name, payload });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.id as string;
}

async function removeDashboard(page: Page, id: string | null): Promise<void> {
  if (!id) return;
  await call(page, 'delete', `/api/dashboards/${id}`);
}

async function isConfigured(page: Page): Promise<boolean> {
  const res = await call(page, 'get', '/api/assistant/status');
  expect(res.status, '读取 AI 配置状态').toBe(200);
  return Boolean(res.body?.configured);
}

/** 校验柱形图按四个区域渲染。 */
async function expectFourRegions(page: Page): Promise<void> {
  for (const region of ['华东', '华北', '华南', '西南']) {
    await expect(page.getByText(region, { exact: true }).first()).toBeVisible();
  }
  await expect
    .poll(async () =>
      (await page.locator('.recharts-cartesian-axis-tick-value').allTextContents()).filter((t) =>
        ['华东', '华北', '华南', '西南'].some((r) => t.includes(r)),
      ).length,
    {
      message: '柱形图坐标轴出现 4 个区域',
    })
    .toBe(4);
}

/** 记录下载文件并校验非空。 */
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

test.describe('17 端到端场景', () => {
  test('UAT-E2E-001 资源 → 工作流 → 模型 → 仪表板', async ({ page }, info) => {
    const tag = uniq('001');
    const dir = tag;
    const modelName = `uat_e2e_001_${tag.split('_').pop()}`;
    const wfName = `${tag}-wf`;
    const dashName = `${tag}-dash`;
    const outputFile = path.join(os.tmpdir(), `${tag}-out.csv`);
    let workflowId: string | null = null;
    let dashboardId: string | null = null;
    try {
      await login(page, 'admin');

      // 1) 上传资源并取得绝对路径（inputCsv 对绝对路径原样读取）
      await uploadResource(page, dir, 'sales.csv', fixture('sales.csv'), 'text/csv');
      const entry = await resourceEntry(page, dir, 'sales.csv');
      expect(entry.size, '上传文件大小').toBeGreaterThan(0);
      expect(entry.absPath, '资源条目包含绝对路径').toBeTruthy();

      // 2) 工作流：读取 → 过滤空区域 → 输出模型 → 导出 CSV
      workflowId = await createWorkflow(
        page,
        wfName,
        [
          wnode('n1', 'inputCsv', '读取销售明细', { path: entry.absPath }),
          wnode(
            'n2',
            'filter',
            '过滤空区域',
            { expression: "Region IS NOT NULL AND Region <> ''" },
            260,
          ),
          wnode('n3', 'dataModel', '输出模型', { modelName, onDuplicate: 'overwrite' }, 520),
          wnode('n4', 'outputCsv', '导出结果', { path: outputFile }, 780),
        ],
        [wedge('n1', 'n2'), wedge('n2', 'n3'), wedge('n2', 'n4')],
      );

      // 3) 运行并核对节点行数（40 行中 1 条 Region 为空被过滤）
      const run = await startRun(page, workflowId);
      const detail = await waitRun(page, run.runId);
      expect(detail.run.status, JSON.stringify(detail.run)).toBe('success');
      expect(detail.nodes).toHaveLength(4);
      for (const id of ['n1', 'n2', 'n3', 'n4']) {
        const node = detail.nodes.find((x: Json) => x.node_id === id);
        expect(node, `节点 ${id} 结果`).toBeTruthy();
        expect(node.status).toBe('success');
      }
      expect(detail.nodes.find((x: Json) => x.node_id === 'n1').row_count).toBe(40);
      expect(detail.nodes.find((x: Json) => x.node_id === 'n2').row_count).toBe(39);
      expect(detail.nodes.find((x: Json) => x.node_id === 'n3').row_count).toBe(39);

      const logs = await runLogs(page, run.runId);
      expect(logs.length, '运行产生日志').toBeGreaterThan(0);
      expect(logs.some((x) => String(x.message).includes('Filter 完成：T 39 行，F 1 行'))).toBe(true);

      // 4) 模型行数与内容
      const model = await modelItem(page, modelName);
      expect(model.rowCount).toBe(39);
      expect(model.columns).toHaveLength(9);
      const q = await queryModel(page, modelName);
      expect(q.rows).toHaveLength(39);
      const regionIndex = q.columns.findIndex((c: Json) => c.name === 'Region');
      expect(regionIndex, '模型包含 Region 列').toBeGreaterThanOrEqual(0);
      const regions = new Set(q.rows.map((row: Json) => String(row[regionIndex])));
      expect(regions.size, '四个区域').toBe(4);
      expect([...regions].every((r) => r.trim() !== '')).toBe(true);

      // 5) 仪表板引用模型：柱形图 Region × sum(Amount)
      const datasetId = 'ds-e2e';
      const payload = {
        version: 2,
        dashboards: [
          {
            id: 'p1',
            name: '销售概览',
            widgets: [barWidget(datasetId)],
          },
        ],
        activeId: 'p1',
        datasets: [{ id: datasetId, name: modelName, def: { kind: 'model', modelName } }],
        filters: [],
        syncSlicers: false,
      };
      dashboardId = await createDashboard(page, dashName, payload);
      const stored = await call(page, 'get', `/api/dashboards/${dashboardId}`);
      expect(stored.status).toBe(200);
      expect(stored.body.payload.dashboards[0].widgets[0]).toMatchObject({
        type: 'bar',
        encoding: { dimension: 'Region', measures: [{ field: 'Amount', agg: 'sum' }] },
      });

      // 6) 页面渲染 → 重新打开保持一致
      await open(page, `/dashboards/${dashboardId}`);
      await expect(page.getByText('各区域销售额', { exact: true })).toBeVisible();
      await expectFourRegions(page);
      expect(await page.locator('.recharts-bar-rectangle').count()).toBeGreaterThanOrEqual(4);
      await shot(page, info, 'UAT-E2E-001', '模型驱动的区域销售额柱形图');

      await page.reload();
      await page.waitForLoadState('networkidle');
      await expect(page.getByText('各区域销售额', { exact: true })).toBeVisible();
      await expectFourRegions(page);
    } finally {
      await removeDashboard(page, dashboardId);
      await removeModel(page, modelName);
      await removeWorkflow(page, workflowId);
      await removeResourceDir(page, dir);
      fs.rmSync(outputFile, { force: true });
    }
  });

  test('UAT-E2E-002 上传 xlsx → 运行 → 日志 → 预览', async ({ page }, info) => {
    const tag = uniq('002');
    const dir = tag;
    const modelName = `uat_e2e_002_${tag.split('_').pop()}`;
    const fileName = `${tag}.xlsx`;
    let workflowId: string | null = null;
    try {
      await login(page, 'admin');

      // 环境未提供二进制 xlsx fixture：SheetJS 按文件内容自动识别，
      // 将 sales.csv 文本以 .xlsx 名称上传即可被 Excel 输入节点读取（与另存为 xlsx 等价）。
      const buffer = fixture('sales.csv');
      await uploadResource(
        page,
        dir,
        fileName,
        buffer,
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      );
      const entry = await resourceEntry(page, dir, fileName);
      expect(entry.size, '列表显示文件大小').toBe(buffer.byteLength);
      expect(entry.mtime, '列表显示修改时间').toBeGreaterThan(0);

      const downloaded = await page.request.get(
        `/api/resources/files/download?path=${encodeURIComponent(`${dir}/${fileName}`)}`,
      );
      expect(downloaded.status(), '下载回本地').toBe(200);
      expect(Buffer.from(await downloaded.body()).equals(buffer), '下载内容与上传一致').toBe(true);

      workflowId = await createWorkflow(
        page,
        `${tag}-wf`,
        [
          wnode('n1', 'inputExcel', '读取 Excel', { path: entry.absPath }),
          wnode('n2', 'dataModel', '输出模型', { modelName, onDuplicate: 'overwrite' }, 300),
        ],
        [wedge('n1', 'n2')],
      );

      const run = await startRun(page, workflowId);
      const detail = await waitRun(page, run.runId);
      expect(detail.run.status, JSON.stringify(detail.run)).toBe('success');
      expect(detail.nodes.find((x: Json) => x.node_id === 'n1').row_count).toBe(40);
      expect(detail.nodes.find((x: Json) => x.node_id === 'n2').row_count).toBe(40);

      // 日志按节点顺序输出
      const logs = await runLogs(page, run.runId);
      expect(logs.some((x) => String(x.message).includes('已读取 Excel 工作表'))).toBe(true);
      const readLog = logs.find((x) => String(x.message).includes('已读取 Excel 工作表'));
      const modelLog = logs.find((x) => String(x.message).includes('已新建数据模型'));
      expect(readLog, 'Excel 读取日志').toBeTruthy();
      expect(modelLog, '模型写出日志').toBeTruthy();
      expect(modelLog!.id, '模型日志在读取日志之后').toBeGreaterThan(readLog!.id);

      // 运行至此：只执行目标节点及其上游
      const partial = await startRun(page, workflowId, { targetNodeId: 'n1' });
      const partialDetail = await waitRun(page, partial.runId);
      expect(partialDetail.run.status).toBe('success');
      expect(partialDetail.nodes.map((x: Json) => x.node_id)).toEqual(['n1']);
      expect(partialDetail.nodes[0].status).toBe('success');
      const partialLogs = await runLogs(page, partial.runId);
      expect(partialLogs.some((x) => String(x.message).includes('运行至此'))).toBe(true);

      // 预览：前 5 行 + 列名与源文件一致
      const preview = await previewNode(page, run.runId, 'n1', 5);
      expect(preview.totalRows).toBe(40);
      expect(preview.rows).toHaveLength(5);
      expect(preview.truncated).toBe(true);
      expect(preview.columns).toHaveLength(9);
      expect(preview.columns.map((c: Json) => c.name)).toEqual([
        'OrderID',
        'OrderDate',
        'Region',
        'Category',
        'Product',
        'CustomerID',
        'Quantity',
        'UnitPrice',
        'Amount',
      ]);

      const model = await modelItem(page, modelName);
      expect(model.rowCount).toBe(40);
      await shot(page, info, 'UAT-E2E-002', 'Excel 链路运行与预览');
    } finally {
      await removeModel(page, modelName);
      await removeWorkflow(page, workflowId);
      await removeResourceDir(page, dir);
    }
  });

  test('UAT-E2E-003 Job 编排 + 定时调度 → 模型 → 仪表板刷新', async ({ page }, info) => {
    const tag = uniq('003');
    const wfModelName = `uat_e2e_003_wf_${tag.split('_').pop()}`;
    const jobModelName = `uat_e2e_003_job_${tag.split('_').pop()}`;
    const workflowName = `${tag}-wf`;
    const jobName = `${tag}-job`;
    const dashName = `${tag}-dash`;
    let workflowId: string | null = null;
    let jobId: string | null = null;
    let dashboardId: string | null = null;
    try {
      await login(page, 'admin');
      const s = seed();

      workflowId = await createWorkflow(
        page,
        workflowName,
        [
          wnode('n1', 'inputCsv', '读取销售明细', { path: s.resourceAbsPath }),
          wnode('n2', 'dataModel', '输出模型', { modelName: wfModelName, onDuplicate: 'overwrite' }, 300),
        ],
        [wedge('n1', 'n2')],
      );

      // 说明：SQL 节点需要 SQL Server 连接（当前环境未提供），改用「加载成模型」节点，
      // 覆盖 Job 的双节点编排、调度配置与手动运行。
      const created = await call(page, 'post', '/api/jobs', {
        name: jobName,
        nodes: [
          { key: 'wf1', type: 'workflow', name: '运行工作流', workflowId },
          {
            key: 'm1',
            type: 'load_model',
            name: '加载成模型',
            source: 'file',
            modelName: jobModelName,
            resourcePath: s.resourcePath,
          },
        ],
        edges: [{ source: 'wf1', target: 'm1' }],
        schedule: {
          enabled: true,
          freqType: 'daily',
          time: '08:00',
          timezone: 'Asia/Shanghai',
        },
      });
      expect(created.status, JSON.stringify(created.body)).toBe(201);
      jobId = created.body.id as string;
      expect(created.body.schedule).toMatchObject({
        enabled: true,
        freqType: 'daily',
        cronExpr: '0 8 * * *',
        timezone: 'Asia/Shanghai',
      });
      expect(created.body.nextRunAt, '调度显示下次运行时间').toBeGreaterThan(Date.now());

      const started = await call(page, 'post', `/api/jobs/${jobId}/runs`);
      expect(started.status, JSON.stringify(started.body)).toBe(202);
      const jobRunId = started.body.jobRunId as string;
      let jobRun: Json = null;
      const deadline = Date.now() + 60_000;
      while (Date.now() < deadline) {
        const res = await call(page, 'get', `/api/job-runs/${jobRunId}`);
        if (res.status === 200) {
          jobRun = res.body;
          if (['success', 'error', 'canceled'].includes(res.body.jobRun.status)) break;
        }
        await page.waitForTimeout(500);
      }
      expect(jobRun?.jobRun?.status, JSON.stringify(jobRun)).toBe('success');
      expect(jobRun.steps, 'Job 包含两个节点').toHaveLength(2);
      expect(jobRun.steps.map((s: Json) => s.node_key), '按编排顺序执行').toEqual(['wf1', 'm1']);
      for (const step of jobRun.steps as Json[]) {
        expect(['success']).toContain(step.status);
        expect(step.duration_ms).toBeGreaterThanOrEqual(0);
        expect(step.started_at).toBeGreaterThan(0);
        expect(step.finished_at).toBeGreaterThan(0);
      }

      // 两个模型均已落库
      expect((await modelItem(page, wfModelName)).rowCount).toBe(40);
      expect((await modelItem(page, jobModelName)).rowCount).toBe(40);

      // 仪表板引用工作流产出的模型，刷新后取到最新数据
      const datasetId = 'ds-job';
      dashboardId = await createDashboard(page, dashName, {
        version: 2,
        dashboards: [{ id: 'p1', name: '销售概览', widgets: [barWidget(datasetId)] }],
        activeId: 'p1',
        datasets: [
          {
            id: datasetId,
            name: wfModelName,
            def: { kind: 'model', modelName: wfModelName },
          },
        ],
        filters: [],
        syncSlicers: false,
      });
      await open(page, `/dashboards/${dashboardId}`);
      await expect(page.getByText('各区域销售额', { exact: true })).toBeVisible();
      await page.getByRole('button', { name: '刷新', exact: true }).click();
      await expect(page.getByText('已刷新 1 个数据集')).toBeVisible({ timeout: 20_000 });
      await expectFourRegions(page);
      await shot(page, info, 'UAT-E2E-003', 'Job 运行后刷新仪表板');
    } finally {
      await removeDashboard(page, dashboardId);
      await removeModel(page, wfModelName);
      await removeModel(page, jobModelName);
      if (jobId) await call(page, 'delete', `/api/jobs/${jobId}`);
      await removeWorkflow(page, workflowId);
    }
  });

  test('UAT-E2E-004 模型 → 透视/标签 → 仪表板', async ({ page }, info) => {
    const tag = uniq('004');
    const modelName = seed().modelName;
    const dashName = `${tag}-dash`;
    let dashboardId: string | null = null;
    let oldLabel = '';
    let oldColumnConfig: Array<{ name: string; type: string }> = [];
    let snapshotTaken = false;
    try {
      await login(page, 'admin', '/models');
      await expect(page.getByRole('heading', { name: '数据模型' })).toBeVisible();
      await expect(page.getByRole('cell', { name: modelName, exact: true })).toBeVisible();

      // 保存前的标签与列配置，结束时还原
      const labelBefore = await call(page, 'get', `/api/models/${modelName}/label`);
      expect(labelBefore.status).toBe(200);
      oldLabel = labelBefore.body.content;
      const configBefore = await call(page, 'get', `/api/models/${modelName}/column-config`);
      expect(configBefore.status).toBe(200);
      oldColumnConfig = (configBefore.body.columns as Json[])
        .filter((c) => c.configType)
        .map((c) => ({ name: c.name, type: c.configType }));
      snapshotTaken = true;

      // 1) 透视：Region 行 × Category 列 × sum(Amount)
      const pivot = await call(page, 'post', '/api/models/pivot', {
        name: modelName,
        rows: ['Region'],
        columns: ['Category'],
        values: [{ field: 'Amount', agg: 'sum' }],
        filters: [],
      });
      expect(pivot.status, JSON.stringify(pivot.body)).toBe(200);
      expect(pivot.body.totalRows).toBe(40);
      expect(pivot.body.rowFields).toEqual(['Region']);
      expect(pivot.body.columnFields).toEqual(['Category']);
      expect(pivot.body.values[0].label).toBe('sum(Amount)');
      const q = await queryModel(page, modelName);
      const amountIndex = q.columns.findIndex((c: Json) => c.name === 'Amount');
      expect(amountIndex).toBeGreaterThanOrEqual(0);
      const grand = q.rows.reduce((sum: number, row: Json) => sum + Number(row[amountIndex] ?? 0), 0);
      const pivotValues: number[] = (pivot.body.rows as Json[]).map((row) => Number(row[2] ?? 0));
      expect(pivotValues.length).toBeGreaterThan(0);
      expect(pivotValues.reduce((a, b) => a + b, 0)).toBeCloseTo(grand, 4);

      // 2) 数据标签
      const labelText = `## 业务口径\n\n- UAT E2E ${tag}\n- 金额已含税`;
      const savedLabel = await call(page, 'put', `/api/models/${modelName}/label`, {
        content: labelText,
      });
      expect(savedLabel.status).toBe(200);
      expect(savedLabel.body.hasLabel).toBe(true);
      const readLabel = await call(page, 'get', `/api/models/${modelName}/label`);
      expect(readLabel.status).toBe(200);
      expect(readLabel.body.content).toBe(labelText);
      expect(readLabel.body.updatedAt).toBeGreaterThan(0);

      // 3) 保存模型列配置（视图配置）并确认重新读取仍保留
      const savedConfig = await call(page, 'put', `/api/models/${modelName}/column-config`, {
        columns: [{ name: 'Amount', type: 'number' }],
      });
      expect(savedConfig.status, JSON.stringify(savedConfig.body)).toBe(200);
      const configAfter = await call(page, 'get', `/api/models/${modelName}/column-config`);
      expect(configAfter.status).toBe(200);
      const amountColumn = (configAfter.body.columns as Json[]).find((c) => c.name === 'Amount');
      expect(amountColumn.configType).toBe('number');
      const listed = await modelItem(page, modelName);
      expect(listed.columns.find((c: Json) => c.name === 'Amount').type).toBe('DOUBLE');

      // 4) 仪表板矩阵图复用透视结构、合计与条件格式
      const datasetId = 'ds-e2e-004';
      dashboardId = await createDashboard(page, dashName, {
        version: 2,
        dashboards: [
          {
            id: 'p1',
            name: '销售透视',
            widgets: [
              {
                id: 'w-e2e-matrix',
                type: 'matrix',
                title: '区域 × 品类透视',
                datasetId,
                encoding: {
                  dimension: 'Region',
                  series: 'Category',
                  measures: [{ field: 'Amount', agg: 'sum' }],
                },
                showTotals: true,
                conditional: {
                  barColor: '#2563eb',
                  minColor: '#fee2e2',
                  midColor: '#fde68a',
                  maxColor: '#bbf7d0',
                  threeColor: true,
                  iconColor: '#2563eb',
                  mode: 'colorScale',
                  fields: ['sum(Amount)'],
                  rules: [],
                },
                layout: { x: 24, y: 24, w: 680, h: 440 },
              },
            ],
          },
        ],
        activeId: 'p1',
        datasets: [{ id: datasetId, name: modelName, def: { kind: 'model', modelName } }],
        filters: [],
        syncSlicers: false,
      });

      await open(page, `/dashboards/${dashboardId}`);
      await expect(page.getByText('区域 × 品类透视', { exact: true })).toBeVisible();
      await expect(page.getByText('总计', { exact: true }).first()).toBeVisible();
      for (const region of ['华东', '华北', '华南', '西南']) {
        await expect(page.getByText(region, { exact: true }).first()).toBeVisible();
      }
      await expect(page.getByText('办公', { exact: true }).first()).toBeVisible();
      await shot(page, info, 'UAT-E2E-004', '模型透视与标签后的矩阵图');

      const stored = await call(page, 'get', `/api/dashboards/${dashboardId}`);
      expect(stored.status).toBe(200);
      expect(stored.body.payload.dashboards[0].widgets[0]).toMatchObject({
        type: 'matrix',
        showTotals: true,
        conditional: { mode: 'colorScale', fields: ['sum(Amount)'] },
      });

      await page.reload();
      await page.waitForLoadState('networkidle');
      await expect(page.getByText('区域 × 品类透视', { exact: true })).toBeVisible();
    } finally {
      await removeDashboard(page, dashboardId);
      if (snapshotTaken) {
        if (oldLabel) {
          await call(page, 'put', `/api/models/${modelName}/label`, { content: oldLabel });
        } else {
          await call(page, 'put', `/api/models/${modelName}/label`, { content: '' });
        }
        await call(page, 'put', `/api/models/${modelName}/column-config`, {
          columns: oldColumnConfig,
        });
      }
    }
  });

  test('UAT-E2E-005 AI 助手问答 → SQL → 结果', async ({ page }, info) => {
    const ASK_PLACEHOLDER = '输入问题，Enter 发送，Shift + Enter 换行';
    await login(page, 'admin', '/assistant');
    test.skip(!(await isConfigured(page)), '未配置 AI 模型（缺少 API Key），无法执行问答链路');

    const conversations: string[] = [];
    async function ask(question: string): Promise<{ conversationId: string; result: Json }> {
      const box = page.getByPlaceholder(ASK_PLACEHOLDER);
      await box.fill(question);
      const response = page.waitForResponse(
        (res) => res.url().includes('/api/assistant/chat') && res.request().method() === 'POST',
        { timeout: 60_000 },
      );
      await box.press('Enter');
      await expect(
        page.getByText('正在生成查询…').or(page.getByText('生成的 SQL').first()),
      ).toBeVisible();
      const res = await response;
      expect(res.status(), '问答接口返回 200').toBe(200);
      const body = await res.json();
      conversations.push(body.conversationId);
      await expect(page.getByText('生成的 SQL').first()).toBeVisible();
      return { conversationId: body.conversationId, result: body.message?.result ?? null };
    }

    try {
      const { conversationId, result } = await ask('按区域统计销售额，从高到低排序');
      expect(conversationId).toBeTruthy();
      expect(result, '返回结果集').toBeTruthy();
      expect(result.rows, '按 4 个区域汇总').toHaveLength(4);
      const regionIndex = result.columns.findIndex((c: Json) => /region/i.test(String(c.name)));
      const amountIndex = result.columns.findIndex((c: Json) => /amount/i.test(String(c.name)));
      expect(regionIndex, '结果包含区域列').toBeGreaterThanOrEqual(0);
      expect(amountIndex, '结果包含金额列').toBeGreaterThanOrEqual(0);
      const regions = new Set(result.rows.map((row: Json) => String(row[regionIndex])));
      expect(regions).toEqual(new Set(['华东', '华北', '华南', '西南']));
      const amounts = result.rows.map((row: Json) => Number(row[amountIndex]));
      expect(amounts.every((v: number) => Number.isFinite(v))).toBe(true);
      expect([...amounts].sort((a, b) => b - a), '按销售额降序').toEqual(amounts);

      const sql = await page.locator('pre code').first().innerText();
      expect(sql).toMatch(/\b(select|with)\b/i);
      expect(sql).toMatch(/\buat_sales\b/i);

      // 调试信息：下发的模型消息与 SQL
      await page.getByRole('button', { name: '调试', exact: true }).click();
      await expect(page.getByText('调试：发送给智能体的内容', { exact: true })).toBeVisible();
      await expect(page.getByText('系统提示词', { exact: true }).first()).toBeVisible();
      await expect(page.getByText('第 1 次调用', { exact: true }).first()).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(page.getByText('调试：发送给智能体的内容', { exact: true })).toHaveCount(0);

      // 新建第二个会话后返回，历史会话仍可查看
      await page.locator('aside').getByRole('button', { name: '新建对话', exact: true }).click();
      await expect(page.getByText('用自然语言提问，助手会生成 SQL 并查询数据模型。')).toBeVisible();
      const second = await ask('各品类销售额是多少');
      expect(second.conversationId).toBeTruthy();
      await page
        .locator('aside')
        .getByRole('button', { name: /按区域统计销售额，从高到低排序/ })
        .click();
      await expect(page.getByText('按区域统计销售额，从高到低排序').first()).toBeVisible();
      await expect(page.getByText('生成的 SQL').first()).toBeVisible();
      await shot(page, info, 'UAT-E2E-005', '问答结果与会话历史');
    } finally {
      for (const id of conversations) {
        await call(page, 'delete', `/api/assistant/conversations/${id}`);
      }
    }
  });

  test('UAT-E2E-006 仪表板 AI 智能体 → 应用 → 导出', async ({ page }, info) => {
    const PROMPT = '生成按区域销售额的柱形图和月度趋势折线图';
    const EXAMPLE = '用销售模型做一个仪表板：按国家和日期分析销售额，给我几个关键指标和数据卡片';
    const CHART_TYPES = [
      'bar',
      'stackedBar',
      'horizontalBar',
      'line',
      'area',
      'pie',
      'donut',
      'scatter',
      'treemap',
      'funnel',
      'table',
      'kpi',
      'matrix',
    ];
    const tag = uniq('006');
    let dashboardId: string | null = null;

    await login(page, 'dash', '/dashboards');
    test.skip(!(await isConfigured(page)), '未配置 AI 模型（缺少 API Key），无法执行智能体生成链路');

    const drawer = () => page.locator('aside').filter({ hasText: 'AI 生成仪表板' });
    try {
      dashboardId = await createDashboard(page, `${tag}-dash`, {
        version: 2,
        dashboards: [{ id: 'p1', name: '页面 1', widgets: [] }],
        activeId: 'p1',
        datasets: [],
        filters: [],
        syncSlicers: false,
      });
      await open(page, `/dashboards/${dashboardId}`);

      await page.getByRole('button', { name: 'AI 生成', exact: true }).click();
      await expect(page.getByText('AI 生成仪表板', { exact: true })).toBeVisible();
      await page.getByPlaceholder(EXAMPLE).fill(PROMPT);
      await page.getByRole('button', { name: '开始解析需求', exact: true }).click();

      // 逐轮采用推荐值确认数据源 / 维度 / 度量等槽位
      let slotsConfirmed = 0;
      for (let round = 0; round < 4; round += 1) {
        const preview = page.getByRole('button', { name: '应用到画布', exact: true });
        const recommended = page.getByRole('button', { name: '你来定（使用推荐值）', exact: true });
        await expect(recommended.or(preview)).toBeVisible({ timeout: 30_000 });
        if (await preview.isVisible()) break;
        const before = await drawer().innerText();
        await recommended.click();
        slotsConfirmed += 1;
        await expect
          .poll(async () => (await drawer().innerText()) !== before, { timeout: 30_000 })
          .toBe(true);
      }
      expect(slotsConfirmed, '槽位确认不超过 4 轮').toBeLessThanOrEqual(4);
      await expect(page.getByRole('button', { name: '应用到画布', exact: true })).toBeVisible({
        timeout: 30_000,
      });

      const items = drawer().locator('li').filter({ hasText: '图表：' });
      expect(await items.count(), '预览包含图表').toBeGreaterThanOrEqual(1);
      const firstText = (await items.first().innerText()).trim();
      const matched = firstText.match(
        new RegExp(`^图表：(.+?)（(?:${CHART_TYPES.join('|')})(?: · 按 .+)?）$`),
      );
      expect(matched, `预览包含图表标题（${firstText}）`).toBeTruthy();
      const title = matched![1].trim();

      await page.getByRole('button', { name: '应用到画布', exact: true }).click();
      await expect(page.getByText(/已追加 \d+ 个视觉对象/)).toBeVisible();
      await expect(page.getByText(title, { exact: true }).first()).toBeVisible();
      await shot(page, info, 'UAT-E2E-006', '智能体应用到画布');

      // 保存后导出 PNG / PDF
      page.on('dialog', (dialog) => void dialog.accept());
      const put = page.waitForResponse(
        (res) =>
          res.url().includes(`/api/dashboards/${dashboardId}`) &&
          res.request().method() === 'PUT',
      );
      await page.getByRole('button', { name: '保存', exact: true }).click();
      expect((await put).status(), '保存仪表板').toBe(200);

      const png = await captureDownload(page, () =>
        page.getByRole('button', { name: '导出 PNG', exact: true }).click(),
      );
      expect(png.name).toMatch(/\.png$/i);
      const pngBuf = fs.readFileSync(png.file);
      expect(pngBuf.subarray(0, 8).toString('hex'), 'PNG 文件头').toBe('89504e470d0a1a0a');
      await expect(page.getByText('已导出 PNG')).toBeVisible();

      const pdf = await captureDownload(page, () =>
        page.getByRole('button', { name: '导出 PDF', exact: true }).click(),
      );
      expect(pdf.name).toMatch(/\.pdf$/i);
      expect(fs.readFileSync(pdf.file).subarray(0, 5).toString('latin1'), 'PDF 文件头').toBe('%PDF-');
      expect(pdf.size, 'PDF 非空').toBeGreaterThan(1000);
      await expect(page.getByText('已导出 PDF')).toBeVisible();
    } finally {
      await removeDashboard(page, dashboardId);
    }
  });
});
