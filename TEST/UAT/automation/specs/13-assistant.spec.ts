import { expect, test, type Page } from '@playwright/test';
import { call, login, shot } from '../support/ui.js';
import { seed } from '../support/seed.js';

/**
 * 模块 13：AI 智能体（UAT-AI-001 ~ 020）
 * 说明：
 * - 是否配置大模型由 GET /api/assistant/status 决定；未配置时依赖大模型的用例跳过，
 *   但保留完整调用与断言代码。
 * - 会话按用户隔离，用例结束时通过接口删除自建会话。
 * - 血缘追溯 API（UAT-AI-016 ~ 018）不依赖大模型，始终执行。
 */


const ASK_PLACEHOLDER = '输入问题，Enter 发送，Shift + Enter 换行';

async function isConfigured(page: Page): Promise<boolean> {
  const res = await call(page, 'get', '/api/assistant/status');
  expect(res.status, '读取 AI 配置状态').toBe(200);
  return Boolean(res.body?.configured);
}

/** 发送问题并等待回答（返回会话 id 与结果集）。 */
async function ask(
  page: Page,
  question: string,
): Promise<{ conversationId: string; result: any }> {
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
  await expect(page.getByText('生成的 SQL').first()).toBeVisible();
  return { conversationId: body.conversationId, result: body.message?.result ?? null };
}

async function deleteConversation(page: Page, id: string): Promise<void> {
  await call(page, 'delete', `/api/assistant/conversations/${id}`);
}

test.describe('13 AI 智能体', () => {
  test('UAT-AI-001 会话列表与新建', async ({ page }, info) => {
    await login(page, 'admin', '/assistant');
    test.skip(
      !(await isConfigured(page)),
      '未配置 AI 模型（缺少 API Key），无法生成新会话',
    );
    await expect(page.locator('aside').getByRole('button', { name: '新建对话', exact: true })).toBeVisible();
    await page.getByRole('button', { name: '新建对话', exact: true }).click();
    await expect(page.getByText('用自然语言提问，助手会生成 SQL 并查询数据模型。')).toBeVisible();
    await shot(page, info, 'UAT-AI-001', '新建对话后的空态');

    const { conversationId } = await ask(page, 'UAT-AI-001 各区域销售额是多少');
    expect(conversationId, '生成会话').toBeTruthy();
    // 新会话出现在左侧列表
    await expect(
      page.locator('aside').getByRole('button', { name: /UAT-AI-001 各区域销售额是多少/ }),
    ).toBeVisible();
    await deleteConversation(page, conversationId);
  });

  test('UAT-AI-002 未配置 API Key', async ({ page }) => {
    await login(page, 'admin', '/assistant');
    const configured = await isConfigured(page);
    test.skip(configured, '当前环境已配置 AI 模型，无法验证未配置提示');

    await expect(page.getByText('尚未配置大模型 API Key。')).toBeVisible();
    await expect(page.getByRole('link', { name: '前往设置页配置', exact: true })).toBeVisible();
    await expect(page.getByPlaceholder(ASK_PLACEHOLDER)).toBeDisabled();
    await expect(page.getByRole('button', { name: '发送', exact: true })).toBeDisabled();

    const chat = await call(page, 'post', '/api/assistant/chat', {
      question: '各区域销售额是多少',
    });
    expect(chat.status, '未配置时拒绝提问').toBe(400);
    expect(chat.body.error).toBe('assistant_not_configured');
  });

  test('UAT-AI-003 自然语言提问', async ({ page }) => {
    await login(page, 'admin', '/assistant');
    test.skip(
      !(await isConfigured(page)),
      '未配置 AI 模型（缺少 API Key），无法验证自然语言问答',
    );
    const { conversationId, result } = await ask(page, '各区域销售额是多少');
    expect(result, '返回结果集').toBeTruthy();
    expect(result.rows.length, '结果包含数据行').toBeGreaterThan(0);
    expect(
      result.columns.some((c: any) => /region/i.test(String(c.name))),
      '结果包含区域列',
    ).toBe(true);
    const sql = await page.locator('pre code').first().innerText();
    expect(sql).toMatch(/\b(select|with)\b/i);
    await expect(page.getByText('华东').first()).toBeVisible();
    await deleteConversation(page, conversationId);
  });

  test('UAT-AI-004 SQL 卡片复制', async ({ page }) => {
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
    await login(page, 'admin', '/assistant');
    test.skip(
      !(await isConfigured(page)),
      '未配置 AI 模型（缺少 API Key），无法生成 SQL 卡片',
    );
    const { conversationId } = await ask(page, '各区域销售额是多少');
    const sql = await page.locator('pre code').first().innerText();
    await page.getByRole('button', { name: '复制', exact: true }).click();
    await expect(page.getByText('已复制')).toBeVisible();
    // 剪贴板写入是异步的，轮询直到内容与 SQL 一致
    await expect
      .poll(async () => (await page.evaluate(() => navigator.clipboard.readText())).trim(), {
        timeout: 5_000,
      })
      .toBe(sql.trim());
    await deleteConversation(page, conversationId);
  });

  test('UAT-AI-005 重跑 SQL', async ({ page }) => {
    await login(page, 'admin', '/assistant');
    test.skip(
      !(await isConfigured(page)),
      '未配置 AI 模型（缺少 API Key），无法生成 SQL 卡片',
    );
    const { conversationId } = await ask(page, '各区域销售额是多少');
    const rerun = page.waitForRequest(
      (req) => req.url().includes('/api/explore/query') && req.method() === 'POST',
    );
    await page.getByRole('button', { name: '运行', exact: true }).click();
    const req = await rerun;
    const body = req.postDataJSON() as { source?: string; sql?: string };
    expect(body.source, '模型库只读查询').toBe('model');
    expect(body.sql ?? '').toMatch(/\b(select|with)\b/i);
    await expect(page.getByText('华东').first()).toBeVisible();
    await deleteConversation(page, conversationId);
  });

  test('UAT-AI-006 结果分页与截断', async ({ page }) => {
    await login(page, 'admin', '/assistant');
    test.skip(
      !(await isConfigured(page)),
      '未配置 AI 模型（缺少 API Key），无法查询结果',
    );
    const { conversationId, result } = await ask(page, '列出 uat_sales 模型中的全部销售明细');
    const rows: any[] = result?.rows ?? [];
    expect(rows.length, '返回结果行数').toBeGreaterThan(0);
    // 结果表每页 20 行：超过一页才渲染翻页按钮
    const pageCount = Math.ceil(rows.length / 20);
    const next = page.getByRole('button', { name: '下一页' });
    if (pageCount > 1) {
      await expect(next).toBeEnabled();
      await next.click();
      await expect(page.getByRole('button', { name: '上一页' })).toBeEnabled();
    } else {
      await expect(next).toHaveCount(0);
    }
    if (result?.truncated) {
      await expect(page.getByText('结果已截断，仅显示前 200 行。')).toBeVisible();
    } else {
      await expect(page.getByText('结果已截断，仅显示前 200 行。')).toHaveCount(0);
    }
    await deleteConversation(page, conversationId);
  });

  test('UAT-AI-007 指定数据模型', async ({ page }) => {
    await login(page, 'admin', '/assistant');
    test.skip(!(await isConfigured(page)), '未配置 AI 模型（缺少 API Key），无法发送问题');

    const modelSelect = page.getByLabel('数据模型', { exact: true });
    await modelSelect.selectOption('uat_sales');
    await expect(page.getByText('问题仅针对所选模型')).toBeVisible();
    const request = page.waitForRequest(
      (req) => req.url().includes('/api/assistant/chat') && req.method() === 'POST',
    );
    const { conversationId } = await ask(page, '各区域销售额是多少');
    const body = (await request).postDataJSON() as { modelName?: string };
    expect(body.modelName, '仅查询所选模型').toBe('uat_sales');
    await deleteConversation(page, conversationId);
  });

  test('UAT-AI-008 多轮上下文', async ({ page }) => {
    await login(page, 'admin', '/assistant');
    test.skip(!(await isConfigured(page)), '未配置 AI 模型（缺少 API Key），无法进行多轮对话');

    const first = await ask(page, '各区域销售额是多少');
    expect(first.conversationId).toBeTruthy();
    await ask(page, '按品类拆分');
    const messages = await call(
      page,
      'get',
      `/api/assistant/conversations/${first.conversationId}/messages`,
    );
    expect(messages.status).toBe(200);
    expect((messages.body.items as any[]).length, '同一会话按顺序累积消息').toBeGreaterThanOrEqual(4);
    await expect(page.getByText('按品类拆分').first()).toBeVisible();
    await deleteConversation(page, first.conversationId);
  });

  test('UAT-AI-009 会话长度与压缩', async ({ page }) => {
    await login(page, 'admin', '/assistant');
    test.skip(
      !(await isConfigured(page)),
      '未配置 AI 模型（缺少 API Key），无法生成可压缩的对话',
    );
    const { conversationId } = await ask(page, '各区域销售额是多少');
    await page.getByRole('button', { name: '查看会话长度', exact: true }).click();
    const modal = page.getByText('会话长度', { exact: true });
    await expect(modal).toBeVisible();
    await expect(page.getByText('总长度')).toBeVisible();
    await expect(page.getByText('消息条数')).toBeVisible();
    await expect(page.getByText('待压缩')).toBeVisible();

    const compress = page.waitForResponse(
      (res) =>
        res.url().includes(`/api/assistant/conversations/${conversationId}/compress`) &&
        res.request().method() === 'POST',
      { timeout: 60_000 },
    );
    await page.getByRole('button', { name: '压缩历史对话', exact: true }).click();
    expect((await compress).status(), '压缩接口返回 200').toBe(200);
    await expect(page.getByText(/已压缩 .* 条历史消息/)).toBeVisible();
    await expect(page.getByText(/已压缩至第 .* 条/)).toBeVisible();
    await deleteConversation(page, conversationId);
  });

  test('UAT-AI-010 输入限制', async ({ page }) => {
    await login(page, 'admin', '/assistant');
    const configured = await isConfigured(page);

    // 服务端校验：空问题与超长问题均被拒绝
    const empty = await call(page, 'post', '/api/assistant/chat', { question: '   ' });
    expect(empty.status).toBe(400);
    expect(empty.body.error).toBe('请输入问题');
    const tooLong = await call(page, 'post', '/api/assistant/chat', {
      question: 'x'.repeat(4001),
    });
    expect(tooLong.status).toBe(400);
    expect(tooLong.body.error).toContain('问题过长（最多 4000 字）');

    // 空内容不可发送
    await expect(page.getByRole('button', { name: '发送', exact: true })).toBeDisabled();
    if (configured) {
      const box = page.getByPlaceholder(ASK_PLACEHOLDER);
      await box.fill('第一行');
      await box.press('Shift+Enter');
      await box.type('第二行');
      await expect(box).toHaveValue(/第一行\n+第二行/);
      await expect(page.getByRole('button', { name: '发送', exact: true })).toBeEnabled();
    }
  });

  test('UAT-AI-011 调试信息', async ({ page }) => {
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
    await login(page, 'admin', '/assistant');
    test.skip(!(await isConfigured(page)), '未配置 AI 模型（缺少 API Key），没有调试信息');
    const { conversationId } = await ask(page, '各区域销售额是多少');
    await page.getByRole('button', { name: '调试', exact: true }).click();
    await expect(page.getByText('调试：发送给智能体的内容')).toBeVisible();
    await expect(page.getByText('模型', { exact: true })).toBeVisible();
    await expect(page.getByText('接口地址', { exact: true })).toBeVisible();
    await expect(page.getByText('调用轮次', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: '复制 JSON', exact: true }).click();
    let clipboard = '';
    await expect
      .poll(
        async () => {
          clipboard = await page.evaluate(() => navigator.clipboard.readText());
          return clipboard;
        },
        { timeout: 5_000 },
      )
      .toContain('"rounds"');
    const debug = JSON.parse(clipboard);
    expect(debug.model, '调试信息包含模型').toBeTruthy();
    expect(Array.isArray(debug.rounds), '调试信息包含调用轮次').toBe(true);
    expect(debug.rounds.length).toBeGreaterThan(0);
    await deleteConversation(page, conversationId);
  });

  test('UAT-AI-012 模型异常', async () => {
    // 需要把系统设置中的 API Key / 地址改为错误值，会污染共享环境，交由人工执行。
    test.skip(true, '需要配置错误 API Key，UAT 自动化不修改共享系统设置');
  });

  test('UAT-AI-013 只读约束', async ({ page }) => {
    await login(page, 'admin', '/assistant');

    const del = await call(page, 'post', '/api/explore/query', {
      source: 'model',
      sql: 'DELETE FROM uat_sales',
      limit: 200,
    });
    expect(del.status, '写操作被拒绝').toBe(400);
    expect(del.body.error).toContain('仅支持只读查询');

    const update = await call(page, 'post', '/api/explore/query', {
      source: 'model',
      sql: "UPDATE uat_sales SET Region = 'X'",
      limit: 200,
    });
    expect(update.status).toBe(400);
    expect(update.body.error).toContain('仅支持只读查询');

    const multi = await call(page, 'post', '/api/explore/query', {
      source: 'model',
      sql: 'SELECT 1; DELETE FROM uat_sales',
      limit: 200,
    });
    expect(multi.status, '多语句被拒绝').toBe(400);
    expect(multi.body.error).toContain('一次只能执行一条语句');

    const ok = await call(page, 'post', '/api/explore/query', {
      source: 'model',
      sql: 'SELECT Region, SUM(Amount) AS Amount FROM uat_sales GROUP BY Region',
      limit: 200,
    });
    expect(ok.status, '只读 SELECT 可执行').toBe(200);
  });

  test('UAT-AI-014 会话隔离', async ({ page }) => {
    await login(page, 'admin', '/assistant');
    test.skip(
      !(await isConfigured(page)),
      '未配置 AI 模型（缺少 API Key），无法创建会话以验证隔离',
    );
    const adminConv = (await ask(page, 'UAT-AI-014 管理员会话 各区域销售额')).conversationId;

    await login(page, 'dash', '/assistant');
    const dashConv = (await ask(page, 'UAT-AI-014 作者会话 各区域销售额')).conversationId;

    const dashList = await call(page, 'get', '/api/assistant/conversations');
    const ids = (dashList.body.items as Array<{ id: string }>).map((c) => c.id);
    expect(ids).toContain(dashConv);
    expect(ids, '看不到他人会话').not.toContain(adminConv);
    const otherMessages = await call(
      page,
      'get',
      `/api/assistant/conversations/${adminConv}/messages`,
    );
    expect(otherMessages.status, '访问他人会话返回 404').toBe(404);

    await login(page, 'admin', '/assistant');
    const adminList = await call(page, 'get', '/api/assistant/conversations');
    const adminIds = (adminList.body.items as Array<{ id: string }>).map((c) => c.id);
    expect(adminIds, '管理员也看不到他人会话').not.toContain(dashConv);
    expect(
      (await call(page, 'get', `/api/assistant/conversations/${dashConv}/messages`)).status,
    ).toBe(404);

    await deleteConversation(page, adminConv);
    await login(page, 'dash', '/assistant');
    await deleteConversation(page, dashConv);
  });

  test('UAT-AI-015 删除会话', async ({ page }) => {
    await login(page, 'admin', '/assistant');
    test.skip(
      !(await isConfigured(page)),
      '未配置 AI 模型（缺少 API Key），无法创建可删除的会话',
    );
    await ask(page, 'UAT-AI-015 会话 A 各区域销售额');
    await page.getByRole('button', { name: '新建对话', exact: true }).click();
    const second = await ask(page, 'UAT-AI-015 会话 B 各区域销售额');

    const item = page.locator('aside li').filter({ hasText: 'UAT-AI-015 会话 A 各区域销售额' });
    await expect(item).toBeVisible();
    page.once('dialog', (dialog) => void dialog.accept());
    await item.getByTitle('删除对话').click({ force: true });
    await expect(item).toHaveCount(0);
    // 删除非当前会话后，当前对话保留在会话 B 上
    await expect(page.getByText('UAT-AI-015 会话 B 各区域销售额').first()).toBeVisible();

    await deleteConversation(page, second.conversationId);
  });

  // ──────────────────────────────────────────────
  // 字段级数据血缘（UAT-AI-016 ~ 020）
  // ──────────────────────────────────────────────

  test('UAT-AI-016 血缘追溯 API - 模型无工作流产出', async ({ page }) => {
    await login(page, 'admin', '/assistant');
    const s = seed();
    const res = await call(page, 'post', '/api/lineage/trace', {
      modelName: s.modelName,
      fieldName: 'Amount',
    });
    expect(res.status, '血缘接口返回 200').toBe(200);
    const body = res.body as {
      modelName: string;
      fieldName: string;
      producers: unknown[];
      nodes: unknown[];
      edges: unknown[];
      jobs: unknown[];
    };
    expect(body.modelName).toBe(s.modelName);
    expect(body.fieldName).toBe('Amount');
    expect(Array.isArray(body.producers), 'producers 为数组').toBe(true);
    expect(Array.isArray(body.nodes), 'nodes 为数组').toBe(true);
    expect(Array.isArray(body.edges), 'edges 为数组').toBe(true);
    expect(Array.isArray(body.jobs), 'jobs 为数组').toBe(true);
    expect(body.producers.length, '无工作流产出时 producers 为空').toBe(0);
  });

  test('UAT-AI-017 血缘 API 参数校验', async ({ page }) => {
    await login(page, 'admin', '/assistant');
    const missing = await call(page, 'post', '/api/lineage/trace', { fieldName: 'Amount' });
    expect(missing.status).toBe(400);
    expect(missing.body.error).toContain('modelName');
    const notFound = await call(page, 'post', '/api/lineage/trace', {
      modelName: 'no_such_model_xyz',
      fieldName: 'Amount',
    });
    expect(notFound.status).toBe(404);
    expect(notFound.body.error).toContain('不存在');
  });

  test('UAT-AI-018 血缘追溯 API - 模型由工作流产出', async ({ page }) => {
    await login(page, 'admin', '/assistant');
    const s = seed();
    const start = await call(page, 'post', `/api/workflows/${s.workflowId}/runs`, {});
    expect(start.status, '启动工作流运行').toBe(202);
    const runId = start.body.runId as string;
    const deadline = Date.now() + 30_000;
    let status = '';
    while (Date.now() < deadline) {
      const r = await call(page, 'get', `/api/runs/${runId}`);
      status = r.body?.run?.status ?? '';
      if (['success', 'error', 'canceled'].includes(status)) break;
      await page.waitForTimeout(400);
    }
    expect(status, '工作流运行成功').toBe('success');
    const res = await call(page, 'post', '/api/lineage/trace', {
      modelName: 'uat_sales_flow',
      fieldName: 'Amount',
    });
    expect(res.status, '血缘追溯返回 200').toBe(200);
    const body = res.body as {
      producers: Array<{ workflowId: string; nodeId: string }>;
      nodes: Array<{ id: string; kind: string; name: string; resolved: boolean; source?: string }>;
      edges: Array<{ from: string; to: string; field: string; reason: string }>;
    };
    expect(body.producers.length, '存在产出该模型的工作流节点').toBeGreaterThan(0);
    expect(body.producers[0].workflowId).toBe(s.workflowId);
    const inputNode = body.nodes.find((n) => n.kind === 'inputCsv');
    expect(inputNode, '血缘链路包含输入 CSV 节点').toBeTruthy();
    expect(inputNode!.source, '输入节点标注数据源路径').toContain('sales.csv');
    expect(inputNode!.resolved, '输入节点来源可确定').toBe(true);
    const amountEdge = body.edges.find((e) => e.field === 'Amount');
    expect(amountEdge, 'Amount 字段沿链路传递').toBeTruthy();
    expect(amountEdge!.reason, '传递原因非空').toBeTruthy();
  });

  test('UAT-AI-019 智能体血缘问答（需 AI）', async ({ page }) => {
    await login(page, 'admin', '/assistant');
    test.skip(!(await isConfigured(page)), '未配置 AI 模型，无法触发血缘意图识别');
    const s = seed();
    await page.getByLabel('数据模型', { exact: true }).selectOption(s.modelName);
    const response = page.waitForResponse(
      (res) => res.url().includes('/api/assistant/chat') && res.request().method() === 'POST',
      { timeout: 60_000 },
    );
    const box = page.getByPlaceholder(ASK_PLACEHOLDER);
    await box.fill('Amount 字段是怎么来的？经过了哪些加工？');
    await box.press('Enter');
    const res = await response;
    expect(res.status()).toBe(200);
    const body = await res.json();
    expect(body.message?.sql, '血缘回答不包含 SQL').toBeNull();
    const answer = body.message?.content ?? '';
    expect(answer.length, '血缘回答有内容').toBeGreaterThan(0);
    await deleteConversation(page, body.conversationId);
  });

  test('UAT-AI-020 血缘问答未选模型时提示（需 AI）', async ({ page }) => {
    await login(page, 'admin', '/assistant');
    test.skip(!(await isConfigured(page)), '未配置 AI 模型，无法触发血缘意图识别');
    const response = page.waitForResponse(
      (res) => res.url().includes('/api/assistant/chat') && res.request().method() === 'POST',
      { timeout: 60_000 },
    );
    const box = page.getByPlaceholder(ASK_PLACEHOLDER);
    await box.fill('销售额字段的来源是什么？');
    await box.press('Enter');
    const res = await response;
    expect(res.status()).toBe(200);
    const body = await res.json();
    const answer = body.message?.content ?? '';
    expect(answer, '未选模型时提示选择模型').toContain('模型');
    expect(body.message?.sql, '不生成 SQL').toBeNull();
    await deleteConversation(page, body.conversationId);
  });

  // UAT-AI-018 运行 seed 工作流会创建 uat_sales_flow 模型，清理以避免污染后续
  // 测试（如仪表板 AI 智能体的模型自动识别会优先匹配到该模型）。
  test.afterAll(async ({ browser }) => {
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    await login(page, 'admin');
    await call(page, 'delete', '/api/models/uat_sales_flow');
    await ctx.close();
  });
});
