import { expect, test, type Page } from '@playwright/test';
import { call, login, shot } from '../support/ui.js';
import { seed } from '../support/seed.js';

/**
 * 模块 14：仪表板 AI 智能体（UAT-AGT-001 ~ 014）
 * 说明：
 * - plan / generate 的接口在未配置 API Key 时会走本地模板兜底，因此槽位确认、
 *   生成预览、应用到画布均可离线验证；依赖大模型输出的用例（调试信息、降级对比、
 *   生成失败）按配置状态跳过。
 * - 生成结果只写入前端画布，不自动保存；用例结束不落库，无需清理仪表板。
 */

const PROMPT = '按区域和品类分析销售额，加区域切片器';
const EXAMPLE = '用销售模型做一个仪表板：按国家和日期分析销售额，给我几个关键指标和数据卡片';
const CHART_WHITELIST = [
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

async function openSeedEditor(page: Page): Promise<void> {
  const manifest = seed();
  await login(page, 'admin', `/dashboards/${manifest.dashboardId}`);
  await expect(page.getByText('各区域销售额', { exact: true })).toBeVisible();
}

async function openDrawer(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'AI 生成', exact: true }).click();
  await expect(page.getByText('AI 生成仪表板', { exact: true })).toBeVisible();
}

/** 智能体抽屉（避免匹配到仪表板自身的侧边窗格）。 */
function agentDrawer(page: Page) {
  return page.locator('aside').filter({ hasText: 'AI 生成仪表板' });
}

/** 抽屉预览中的图表条目（每条文案形如「图表：标题（类型 · 按 维度）」）。 */
function chartItems(page: Page) {
  return agentDrawer(page).locator('li').filter({ hasText: '图表：' });
}

/** 取预览中首个图表的标题，用于在画布上断言同名视觉对象。 */
async function firstChartTitle(page: Page): Promise<string> {
  const text = (await chartItems(page).first().innerText()).trim();
  // 标题可能自带括号，用合法图表类型做后缀边界，避免截断
  const matched = text.match(
    new RegExp(`^图表：(.+?)（(?:${CHART_WHITELIST.join('|')})(?: · 按 .+)?）$`),
  );
  expect(matched, `预览包含图表标题（${text}）`).toBeTruthy();
  return matched![1].trim();
}

/** 在抽屉内输入需求并反复采用推荐值，直到出现生成预览。 */
async function driveToPreview(page: Page, prompt = PROMPT): Promise<void> {
  await page.getByPlaceholder(EXAMPLE).fill(prompt);
  await page.getByRole('button', { name: '开始解析需求', exact: true }).click();
  for (let round = 0; round < 4; round += 1) {
    const preview = page.getByRole('button', { name: '应用到画布', exact: true });
    const recommended = page.getByRole('button', { name: '你来定（使用推荐值）', exact: true });
    await expect(recommended.or(preview)).toBeVisible({ timeout: 30_000 });
    if (await preview.isVisible()) return;
    const before = await agentDrawer(page).innerText();
    await recommended.click();
    // 等待本轮解析把旧提问卸载，避免下一轮误点同一个按钮
    await expect
      .poll(async () => (await agentDrawer(page).innerText()) !== before, { timeout: 30_000 })
      .toBe(true);
  }
  await expect(page.getByRole('button', { name: '应用到画布', exact: true })).toBeVisible({
    timeout: 30_000,
  });
}

/** 通过接口走完「解析 → 确认槽位」，返回已确认的槽位与提问轮数。 */
async function confirmSlotsByApi(
  page: Page,
  prompt = PROMPT,
): Promise<{ slots: any; rounds: number; plan: any }> {
  let slots: any = { model: null, slicers: null, kpis: null, charts: null };
  let plan = await call(page, 'post', '/api/dashboard-agent/plan', { prompt, slots });
  expect(plan.status, '解析需求').toBe(200);
  let rounds = 0;
  while (!plan.body.ready && rounds < 4) {
    const question = plan.body.questions[0];
    expect(question, '存在待确认槽位').toBeTruthy();
    slots = plan.body.slots;
    plan = await call(page, 'post', '/api/dashboard-agent/plan', {
      prompt,
      slots,
      answer: {
        slot: question.slot,
        value: question.recommended ?? question.options[0].value,
      },
    });
    expect(plan.status, '确认槽位').toBe(200);
    rounds += 1;
  }
  expect(rounds, '最多 4 步完成确认').toBeLessThanOrEqual(4);
  expect(plan.body.ready, '槽位全部确认').toBe(true);
  return { slots: plan.body.slots, rounds, plan: plan.body };
}

async function generateByApi(page: Page, slots: any, prompt = PROMPT): Promise<any> {
  const res = await call(page, 'post', '/api/dashboard-agent/generate', { prompt, slots });
  expect(res.status, '生成仪表板').toBe(200);
  return res.body;
}

async function aiConfigured(page: Page): Promise<boolean> {
  const res = await call(page, 'get', '/api/assistant/status');
  expect(res.status).toBe(200);
  return Boolean(res.body?.configured);
}

test.describe('14 仪表板 AI 智能体', () => {
  test.describe.configure({ timeout: 90_000 });
  test('UAT-AGT-001 打开智能体抽屉', async ({ page }, info) => {
    await openSeedEditor(page);
    await openDrawer(page);
    await expect(page.getByPlaceholder(EXAMPLE)).toBeVisible();
    await expect(page.getByRole('button', { name: '开始解析需求', exact: true })).toBeDisabled();
    await expect(page.getByRole('button', { name: '关闭', exact: true })).toBeVisible();
    await shot(page, info, 'UAT-AGT-001', '智能体抽屉');
  });

  test('UAT-AGT-002 无可用模型', async ({ page }) => {
    await login(page, 'admin', '/dashboards');
    const models = await call(page, 'get', '/api/models');
    test.skip(
      (models.body.items as any[]).length > 0,
      'UAT 环境已有数据模型，无法验证「尚无模型」提示',
    );
    const plan = await call(page, 'post', '/api/dashboard-agent/plan', { prompt: PROMPT });
    expect(plan.status).toBe(400);
    expect(plan.body.error).toContain('还没有可用的数据模型');
  });

  test('UAT-AGT-003 需求为空/超长', async ({ page }) => {
    await openSeedEditor(page);
    await openDrawer(page);
    const start = page.getByRole('button', { name: '开始解析需求', exact: true });
    await expect(start).toBeDisabled();

    // 超长需求被服务端拒绝，抽屉内展示错误且不进入生成
    await page.getByPlaceholder(EXAMPLE).fill('x'.repeat(4001));
    await expect(start).toBeEnabled();
    await start.click();
    await expect(page.getByText(/需求描述过长（最多 4000 字）/)).toBeVisible();
    await expect(page.getByRole('button', { name: '应用到画布', exact: true })).toHaveCount(0);

    const tooLong = await call(page, 'post', '/api/dashboard-agent/plan', {
      prompt: 'x'.repeat(4001),
    });
    expect(tooLong.status).toBe(400);
    expect(tooLong.body.error).toContain('需求描述过长（最多 4000 字）');
  });

  test('UAT-AGT-004 生成方案与槽位', async ({ page }, info) => {
    await login(page, 'admin', '/dashboards');
    const plan = await call(page, 'post', '/api/dashboard-agent/plan', {
      prompt: PROMPT,
      slots: { model: null, slicers: null, kpis: null, charts: null },
    });
    expect(plan.status, '解析需求').toBe(200);
    expect(plan.body.slots.model, '自动识别数据模型').toBe('uat_sales');
    if (!plan.body.ready) {
      // 未配置大模型时逐项提问，模型之后首先确认切片器
      expect(plan.body.confirmed).toBeGreaterThanOrEqual(1);
      expect(plan.body.questions[0].slot).toBe('slicers');
      expect(plan.body.questions[0].question).toContain('切片器');
    } else {
      // 已配置大模型时可能一次补齐全部槽位
      for (const key of ['slicers', 'kpis', 'charts']) {
        expect(plan.body.slots[key], `槽位 ${key} 已补齐`).not.toBeNull();
      }
    }

    await openSeedEditor(page);
    await openDrawer(page);
    await page.getByPlaceholder(EXAMPLE).fill(PROMPT);
    await page.getByRole('button', { name: '开始解析需求', exact: true }).click();
    const question = page.getByText('要放置哪些筛选器（切片器）？');
    const preview = page.getByRole('button', { name: '应用到画布', exact: true });
    await expect(question.or(preview)).toBeVisible({ timeout: 30_000 });
    // 未配置大模型时逐项提问，第一步应为切片器；已配置时可能直接给出预览
    if (await question.isVisible()) {
      await expect(page.getByText(/第 1 \/ 4 步/)).toBeVisible();
    }
    await shot(page, info, 'UAT-AGT-004', '槽位确认第一步');
  });

  test('UAT-AGT-005 槽位确认流程', async ({ page }) => {
    await login(page, 'admin', '/dashboards');
    const { slots, rounds } = await confirmSlotsByApi(page);
    expect(rounds, '确认轮数不超过 4').toBeLessThanOrEqual(4);
    for (const key of ['model', 'slicers', 'kpis', 'charts']) {
      expect(slots[key], `槽位 ${key} 已确认`).not.toBeNull();
    }

    // UI 流程：连续采用推荐值，最多 4 步进入生成预览
    await openSeedEditor(page);
    await openDrawer(page);
    await driveToPreview(page);
    await expect(page.getByRole('button', { name: '应用到画布', exact: true })).toBeVisible();
  });

  test('UAT-AGT-006 生成预览限制', async ({ page }) => {
    await login(page, 'admin', '/dashboards');
    const { slots } = await confirmSlotsByApi(page);
    expect(slots.model).toBe('uat_sales');

    const limitSlots = {
      model: 'uat_sales',
      slicers: ['OrderID', 'OrderDate', 'Region', 'Category', 'Product', 'CustomerID', 'Quantity'].map(
        (field) => ({ field }),
      ),
      kpis: ['Amount', 'Quantity', 'UnitPrice', 'OrderID'].map((field) => ({
        title: field,
        field,
        agg: 'sum',
      })),
      charts: ['Region', 'Category', 'Product', 'CustomerID', 'OrderDate', 'Region', 'Category'].map(
        (dimension, index) => ({
          type: 'bar',
          title: `图表 ${index + 1}`,
          dimension,
          measures: [{ field: 'Amount', agg: 'sum' }],
        }),
      ),
    };
    const generated = await generateByApi(page, limitSlots);
    expect(generated.spec.slicers.length, '切片器不超过 5').toBeLessThanOrEqual(5);
    expect(generated.spec.kpis.length, '数据卡片不超过 4').toBeLessThanOrEqual(4);
    expect(generated.spec.charts.length, '图表不超过 6').toBeLessThanOrEqual(6);
    expect(generated.spec.slicers.length).toBe(5);
    expect(generated.spec.charts.length).toBe(6);
    expect(generated.warnings.join(' ')).toContain('切片器最多 5 个');
    expect(generated.warnings.join(' ')).toContain('图表最多 6 个');
  });

  test('UAT-AGT-007 应用到画布', async ({ page }, info) => {
    await openSeedEditor(page);
    await openDrawer(page);
    await driveToPreview(page);
    const title = await firstChartTitle(page);
    await expect(page.getByText(/切片器 \d+ · 数据卡片 \d+ · 图表 \d+/)).toBeVisible();
    await page.getByRole('button', { name: '应用到画布', exact: true }).click();
    await expect(page.getByText(/已追加 \d+ 个视觉对象/)).toBeVisible();
    await shot(page, info, 'UAT-AGT-007', '应用到画布');
    await expect(page.getByText('AI 生成仪表板', { exact: true })).toHaveCount(0);
    // 预览里的图表标题原样落到画布上
    await expect(page.getByText(title, { exact: true }).first()).toBeVisible();
  });

  test('UAT-AGT-008 应用后撤销', async ({ page }) => {
    await openSeedEditor(page);
    await openDrawer(page);
    await driveToPreview(page);
    const title = await firstChartTitle(page);
    await page.getByRole('button', { name: '应用到画布', exact: true }).click();
    await expect(page.getByText(/已追加 \d+ 个视觉对象/)).toBeVisible();
    await page.getByRole('button', { name: '撤销', exact: true }).click();
    await expect(page.getByText(title, { exact: true })).toHaveCount(0);
  });

  test('UAT-AGT-009 重新生成', async ({ page }) => {
    await openSeedEditor(page);
    await openDrawer(page);
    await driveToPreview(page);
    const before = await chartItems(page).count();
    expect(before, '预览包含图表').toBeGreaterThan(0);
    const regenerate = page.waitForRequest(
      (req) => req.url().includes('/api/dashboard-agent/generate') && req.method() === 'POST',
    );
    await page.getByRole('button', { name: '重新生成', exact: true }).click();
    const req = await regenerate;
    expect((req.postDataJSON() as { slots?: { model?: string } }).slots?.model).toBe('uat_sales');
    await expect(page.getByRole('button', { name: '应用到画布', exact: true })).toBeVisible();
    // 旧预览被替换而非叠加：摘要只保留一份，图表条目仍然存在
    await expect(page.getByText(/切片器 \d+ · 数据卡片 \d+ · 图表 \d+/)).toHaveCount(1);
    expect(await chartItems(page).count(), '重新生成后仍有预览图表').toBeGreaterThan(0);
  });

  test('UAT-AGT-010 调试信息', async ({ page }) => {
    await login(page, 'admin', '/dashboards');
    test.skip(
      !(await aiConfigured(page)),
      '未配置 AI 模型（缺少 API Key），调试窗口没有大模型调用记录',
    );
    await openSeedEditor(page);
    await openDrawer(page);
    await driveToPreview(page);
    await agentDrawer(page).getByRole('button', { name: /调试/ }).click();
    await expect(page.getByText('调试 · 发送给大模型的内容')).toBeVisible();
    await expect(page.getByText('解析需求', { exact: true }).first()).toBeVisible();
    await expect(page.getByText('生成仪表板', { exact: true }).first()).toBeVisible();
    await expect(page.getByText('system', { exact: true }).first()).toBeVisible();
  });

  test('UAT-AGT-011 无 API Key 降级', async ({ page }) => {
    await login(page, 'admin', '/dashboards');
    test.skip(await aiConfigured(page), '当前环境已配置 AI 模型，无法验证本地模板降级');

    const { slots } = await confirmSlotsByApi(page);
    const generated = await generateByApi(page, slots);
    expect(generated.source, '降级为本地模板').toBe('template');

    await openSeedEditor(page);
    await openDrawer(page);
    await driveToPreview(page);
    await expect(page.getByText('（大模型不可用，使用本地模板）')).toBeVisible();
    await expect(page.getByRole('button', { name: '应用到画布', exact: true })).toBeVisible();
  });

  test('UAT-AGT-012 字段容错与警告', async ({ page }) => {
    await login(page, 'admin', '/dashboards');
    const models = await call(page, 'get', '/api/dashboard-agent/models');
    const model = (models.body.items as any[]).find((m) => m.name === 'uat_sales');
    expect(model, '存在 uat_sales 模型').toBeTruthy();

    const slots = {
      model: 'uat_sales',
      // 大小写/空格偏差应被自动纠偏
      slicers: [{ field: 'region ' }, { field: '不存在的字段' }],
      kpis: [
        { title: '金额', field: 'amount', agg: 'sum' },
        { title: '非法聚合', field: 'Region', agg: 'sum' },
      ],
      charts: [
        {
          type: 'radar',
          title: '雷达图',
          dimension: 'Category',
          measures: [{ field: 'Amount', agg: 'sum' }],
        },
        {
          type: 'bar',
          title: '错误维度',
          dimension: '不存在的维度',
          measures: [{ field: 'Amount', agg: 'sum' }],
        },
      ],
    };
    const generated = await generateByApi(page, slots);
    expect(generated.spec.slicers[0].field, '忽略大小写与空格').toBe('Region');
    expect(generated.spec.slicers.length, '非法字段被剔除').toBe(1);
    expect(generated.warnings.join(' ')).toContain('不存在');
    expect(generated.warnings.join(' ')).toContain('不支持');
    for (const chart of generated.spec.charts) {
      expect(CHART_WHITELIST, '只生成合法图表类型').toContain(chart.type);
    }
    expect(generated.spec.charts.length).toBe(1);
  });

  test('UAT-AGT-013 生成失败处理', async () => {
    // 需要把系统设置中的 API Key / 地址改为错误值，会污染共享环境，交由人工执行。
    test.skip(true, '需要配置错误 API Key，UAT 自动化不修改共享系统设置');
  });

  test('UAT-AGT-014 权限限制', async ({ page }, info) => {
    const manifest = seed();
    await login(page, 'view', `/dashboards/${manifest.dashboardId}/preview`);
    await expect(page.getByText('各区域销售额', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'AI 生成', exact: true })).toHaveCount(0);
    await shot(page, info, 'UAT-AGT-014', '只读用户无 AI 生成入口');

    const plan = await call(page, 'post', '/api/dashboard-agent/plan', { prompt: PROMPT });
    expect(plan.status, '生成方案需要 dashboard.edit').toBe(403);
    const generate = await call(page, 'post', '/api/dashboard-agent/generate', {
      prompt: PROMPT,
      slots: { model: 'uat_sales' },
    });
    expect(generate.status, '生成仪表板需要 dashboard.edit').toBe(403);
  });

  // ---------------------------------------------------------------------------
  // AI 图表解读（UAT-AGT-015 ~ 020）
  // 说明：成功路径通过 page.route() 拦截 /api/dashboard-agent/explain 返回模拟解读，
  // 避免依赖真实 AI 模型；未配置模型与权限用例走真实接口。
  // ---------------------------------------------------------------------------

  /** 右键点击指定标题的视觉对象，触发上下文菜单。 */
  async function rightClickWidget(page: Page, title: string): Promise<void> {
    // 标题元素带 pointer-events-none，需 force 跳过可操作性校验
    await page.getByText(title, { exact: true }).first().click({ button: 'right', force: true });
    await expect(page.getByRole('button', { name: 'AI 解读', exact: true })).toBeVisible();
  }

  test('UAT-AGT-015 AI 解读入口', async ({ page }, info) => {
    await openSeedEditor(page);
    await rightClickWidget(page, '各区域销售额');
    // 右键菜单中「查看数据」与「AI 解读」均可见
    await expect(page.getByRole('button', { name: '查看数据', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'AI 解读', exact: true })).toBeVisible();
    await shot(page, info, 'UAT-AGT-015', '右键菜单含AI解读入口');
  });

  test('UAT-AGT-016 AI 解读加载与结果', async ({ page }, info) => {
    await openSeedEditor(page);
    await page.route('/api/dashboard-agent/explain', async (route) => {
      // 延迟以保证加载态可被截图
      await new Promise((r) => setTimeout(r, 700));
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          explanation:
            '华东区域销售额最高，占比超过 40%；华南与华北紧随其后；西部区域贡献最低，建议关注渠道覆盖与促销投入。',
          source: 'mock',
        }),
      });
    });

    await rightClickWidget(page, '各区域销售额');
    await page.getByRole('button', { name: 'AI 解读', exact: true }).click();
    await expect(page.getByText('AI 图表解读', { exact: true })).toBeVisible();
    // 加载态
    await expect(page.getByText('AI 正在分析图表数据，请稍候…')).toBeVisible();
    await shot(page, info, 'UAT-AGT-016', '加载态');
    // 结果态
    await expect(page.getByText(/华东区域销售额最高/)).toBeVisible();
    await expect(page.getByRole('button', { name: '重新生成', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: '关闭', exact: true })).toBeVisible();
    await shot(page, info, 'UAT-AGT-016', '解读结果');
  });

  test('UAT-AGT-017 空数据提示', async ({ page }, info) => {
    const manifest = seed();
    await login(page, 'admin', `/dashboards/${manifest.dashboardId}`);
    // 把空白看板改成一张带「无匹配值」筛选器的柱形图，使其聚合后无行
    const updated = await call(page, 'put', `/api/dashboards/${manifest.emptyDashboardId}`, {
      payload: {
        version: 2,
        dashboards: [
          {
            id: 'p1',
            name: '页面 1',
            widgets: [
              {
                id: 'w-empty',
                type: 'bar',
                title: '空数据图表',
                datasetId: 'ds-sales',
                encoding: { dimension: 'Region', measures: [{ field: 'Amount', agg: 'sum' }] },
                filters: [
                  { id: 'f-empty', datasetId: 'ds-sales', field: 'Region', values: ['__NO_SUCH_REGION__'] },
                ],
                layout: { x: 24, y: 24, w: 560, h: 360 },
              },
            ],
          },
        ],
        activeId: 'p1',
        datasets: [{ id: 'ds-sales', name: 'uat_sales', def: { kind: 'model', modelName: 'uat_sales' } }],
        filters: [],
        syncSlicers: false,
      },
    });
    expect(updated.status, '更新空白看板为无数据图表').toBe(200);

    await page.goto(`/dashboards/${manifest.emptyDashboardId}`);
    await page.waitForLoadState('networkidle');
    await expect(page.getByText('空数据图表', { exact: true })).toBeVisible();

    await rightClickWidget(page, '空数据图表');
    await page.getByRole('button', { name: 'AI 解读', exact: true }).click();
    await expect(page.getByText('该视觉对象暂无数据，无法生成解读')).toBeVisible();
    // 不应弹出解读对话框
    await expect(page.getByText('AI 图表解读', { exact: true })).toHaveCount(0);
    await shot(page, info, 'UAT-AGT-017', '空数据提示');
  });

  test('UAT-AGT-018 重新生成', async ({ page }, info) => {
    await openSeedEditor(page);
    let count = 0;
    await page.route('/api/dashboard-agent/explain', async (route) => {
      count += 1;
      // 延迟响应，保证按钮禁用态可被断言
      await new Promise((r) => setTimeout(r, 500));
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          explanation: `第 ${count} 次解读：销售额呈阶梯式分布，华东区域领先，建议持续跟踪环比变化。`,
          source: 'mock',
        }),
      });
    });

    await rightClickWidget(page, '各区域销售额');
    await page.getByRole('button', { name: 'AI 解读', exact: true }).click();
    await expect(page.getByText(/第 1 次解读/)).toBeVisible();
    expect(count, '首次解读请求').toBe(1);

    const regenerate = page.getByRole('button', { name: '重新生成', exact: true });
    await regenerate.click();
    // 重新生成期间按钮禁用
    await expect(regenerate).toBeDisabled();
    await expect(page.getByText(/第 2 次解读/)).toBeVisible();
    expect(count, '重新生成再次请求').toBe(2);
    await shot(page, info, 'UAT-AGT-018', '重新生成结果');
  });

  test('UAT-AGT-019 未配置 AI 模型', async ({ page }, info) => {
    await openSeedEditor(page);
    test.skip(await aiConfigured(page), '当前环境已配置 AI 模型，无法验证未配置提示');

    // 不拦截路由，走真实接口（无 API Key → 400）
    await rightClickWidget(page, '各区域销售额');
    await page.getByRole('button', { name: 'AI 解读', exact: true }).click();
    await expect(page.getByText(/未配置 AI 模型/)).toBeVisible();
    await shot(page, info, 'UAT-AGT-019', '未配置AI模型提示');

    // 接口层面校验
    const res = await call(page, 'post', '/api/dashboard-agent/explain', {
      data: { headers: ['Region', 'Amount'], rows: [['华东', 1000]] },
      chartType: 'bar',
      title: '测试图表',
    });
    expect(res.status).toBe(400);
    expect(res.body.error).toContain('未配置 AI 模型');
  });

  test('UAT-AGT-020 查看者可使用解读', async ({ page }) => {
    const manifest = seed();
    await login(page, 'view', `/dashboards/${manifest.dashboardId}/preview`);
    await expect(page.getByText('各区域销售额', { exact: true })).toBeVisible();

    // 解读接口只需 dashboard.view，查看者有权限，不应返回 403
    const res = await call(page, 'post', '/api/dashboard-agent/explain', {
      data: { headers: ['Region', 'Amount'], rows: [['华东', 1000]] },
      chartType: 'bar',
      title: '测试图表',
    });
    expect(res.status, '查看者调用解读不返回 403').not.toBe(403);
    // 未配置 AI 时返回 400；已配置时返回 200
    expect([200, 400]).toContain(res.status);
  });
});
