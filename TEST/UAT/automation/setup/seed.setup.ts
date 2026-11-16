import fs from 'node:fs';
import path from 'node:path';
import { expect, test as setup } from '@playwright/test';
import { PASSWORD, USERS } from '../support/ui.js';

const DATA_DIR = path.resolve('.runtime/data/DEV');

function fixture(name: string): Buffer {
  return fs.readFileSync(path.resolve('fixtures', name));
}

async function ensureUser(
  request: import('@playwright/test').APIRequestContext,
  username: string,
  roles: string[],
): Promise<{ id: string }> {
  const res = await request.post('/api/admin/users', {
    data: { username, password: PASSWORD, roles },
  });
  if (res.status() === 409) {
    // 已存在：列出用户并取出 id
    const list = await request.get('/api/admin/users');
    const users = (await list.json()) as Array<{ id: string; username: string }>;
    const found = users.find((u) => u.username === username);
    if (!found) throw new Error(`用户 ${username} 已存在但未在列表中找到`);
    return { id: found.id };
  }
  expect(res.status(), `创建用户 ${username}`).toBe(201);
  return (await res.json()) as { id: string };
}

setup('准备 UAT 基础数据', async ({ request }) => {
  // 1) 管理员登录（Cookie 保存在该 request context，后续请求自动携带）
  const admin = await request.post('/api/auth/login', {
    data: { username: USERS.admin.username, password: USERS.admin.password, environment: 'DEV' },
  });
  expect(admin.status(), '管理员登录').toBe(200);

  // 2) 账号矩阵
  await ensureUser(request, 'uat_wf', ['workflow_author']);
  const dashAuthor = await ensureUser(request, 'uat_dash', ['dashboard_author']);
  const viewer = await ensureUser(request, 'uat_view', ['dashboard_viewer']);

  // 3) 资源文件
  const sales = await request.post('/api/resources/files', {
    multipart: {
      path: '',
      file: { name: 'sales.csv', mimeType: 'text/csv', buffer: fixture('sales.csv') },
    },
  });
  expect(sales.status(), '上传 sales.csv').toBe(201);
  const customers = await request.post('/api/resources/files', {
    multipart: {
      path: '',
      file: { name: 'customers.csv', mimeType: 'text/csv', buffer: fixture('customers.csv') },
    },
  });
  expect(customers.status(), '上传 customers.csv').toBe(201);

  // 4) 数据模型：直接从资源文件载入
  const model = await request.post('/api/models', {
    data: { source: 'file', resourcePath: 'sales.csv', format: 'csv', modelName: 'uat_sales' },
  });
  expect(model.status(), '创建数据模型 uat_sales').toBe(201);

  // 5) 工作流：CSV 输入 → 数据模型 → CSV 输出（可被运行用例直接执行）
  const resourceAbs = path.join(DATA_DIR, 'resources', 'sales.csv');
  const workflow = {
    id: 'wf-uat-sales',
    name: 'UAT 销售清洗',
    createdAt: 0,
    updatedAt: 0,
    nodes: [
      { id: 'n1', kind: 'inputCsv', name: '读取销售明细', position: { x: 0, y: 0 }, config: { path: resourceAbs } },
      { id: 'n2', kind: 'dataModel', name: '输出模型 uat_sales_flow', position: { x: 260, y: 0 }, config: { modelName: 'uat_sales_flow', onDuplicate: 'overwrite' } },
      { id: 'n3', kind: 'outputCsv', name: '导出结果', position: { x: 520, y: 0 }, config: { path: 'uat_sales_out.csv' } },
    ],
    edges: [
      { id: 'e1', source: 'n1', target: 'n2', sourceHandle: 'out', targetHandle: 'in' },
      // Data Model 节点只写出模型、不产出可被下游读取的临时表，因此 CSV 输出直接读取 n1
      { id: 'e2', source: 'n1', target: 'n3', sourceHandle: 'out', targetHandle: 'in' },
    ],
  };
  const wf = await request.post('/api/workflows', {
    data: { name: workflow.name, workflow, mappings: [] },
  });
  expect(wf.status(), '创建 UAT 工作流').toBe(201);
  const workflowId = (await wf.json()).id as string;

  // 6) 仪表板：一张按区域汇总销售额的柱形图，数据集来自 uat_sales 模型
  const payload = {
    version: 2,
    dashboards: [
      {
        id: 'page-1',
        name: '销售概览',
        widgets: [
          {
            id: 'w-bar',
            type: 'bar',
            title: '各区域销售额',
            datasetId: 'ds-sales',
            encoding: { dimension: 'Region', measures: [{ field: 'Amount', agg: 'sum' }] },
            layout: { x: 24, y: 24, w: 560, h: 360 },
          },
        ],
      },
    ],
    activeId: 'page-1',
    datasets: [{ id: 'ds-sales', name: 'uat_sales', def: { kind: 'model', modelName: 'uat_sales' } }],
    filters: [],
    syncSlicers: false,
  };
  const dash = await request.post('/api/dashboards', {
    data: { name: 'UAT 销售看板', payload },
  });
  expect(dash.status(), '创建 UAT 仪表板').toBe(201);
  const dashboardId = (await dash.json()).id as string;

  // 将销售看板共享给仪表板作者（编辑）和查看者（只读），便于多角色用例访问
  const shareDash = await request.post(`/api/dashboards/${dashboardId}/shares`, {
    data: { userId: dashAuthor.id, permission: 'edit' },
  });
  expect(shareDash.status(), '共享看板给仪表板作者').toBe(201);
  const shareView = await request.post(`/api/dashboards/${dashboardId}/shares`, {
    data: { userId: viewer.id, permission: 'view' },
  });
  expect(shareView.status(), '共享看板给查看者').toBe(201);

  const emptyDash = await request.post('/api/dashboards', {
    data: {
      name: 'UAT 空白看板',
      payload: { version: 2, dashboards: [{ id: 'p1', name: '页面 1', widgets: [] }], activeId: 'p1', datasets: [], filters: [], syncSlicers: false },
    },
  });
  expect(emptyDash.status(), '创建空白仪表板').toBe(201);

  fs.mkdirSync(path.resolve('artifacts'), { recursive: true });
  fs.writeFileSync(
    path.resolve('artifacts/seed.json'),
    JSON.stringify(
      {
        resourcePath: 'sales.csv',
        resourceAbsPath: resourceAbs,
        modelName: 'uat_sales',
        workflowId,
        workflowName: workflow.name,
        dashboardId,
        dashboardName: 'UAT 销售看板',
        emptyDashboardId: (await emptyDash.json()).id,
      },
      null,
      2,
    ),
  );

  // 健康探测：确认前端产物已被服务端托管
  const page = await request.get('/login');
  expect(page.status()).toBe(200);
});
