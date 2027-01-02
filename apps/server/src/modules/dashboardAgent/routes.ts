import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { ColumnInfo } from '@hustserver/engine';
import type { Environment } from '../../config.js';
import type { EnvManager } from '../../envManager.js';
import { requireAuth, requireCap } from '../../plugins/guards.js';
import type { AuditRecorder } from '../audit/repo.js';
import { readAssistantConfig } from '../assistant/config.js';
import type { SessionsRepo } from '../auth/sessions.js';
import { mergeColumnTypes, parseColumnTypeConfig } from '../models/columnTypes.js';
import { dashboardsRepo } from '../dashboards/repo.js';
import { dataModelsRepo, modelColumnConfigsRepo } from '../models/repo.js';
import type { SettingsRepo } from '../settings/repo.js';
import type { UsersRepo } from '../users/repo.js';
import { createDashboardAgentService, type AgentAnswer } from './service.js';
import { createDashboardChatService } from './chat.js';
import { normalizeSlots, specWidgetCount, type AgentModel } from './schema.js';

/** 单次需求描述的字符数上限 */
const MAX_PROMPT_LENGTH = 4000;

export interface DashboardAgentRoutesDeps {
  envManager: EnvManager;
  users: (env: Environment) => UsersRepo;
  sessions: SessionsRepo;
  settings: SettingsRepo;
  audit: (env: Environment) => AuditRecorder;
}

/**
 * 仪表板智能体：自然语言 → 逐项确认 → 仪表板规格。
 * plan 只解析槽位与出题；generate 输出语义结构，坐标与尺寸由前端生成。
 */
export function dashboardAgentRoutes(app: FastifyInstance, deps: DashboardAgentRoutesDeps): void {
  const auth = requireAuth({
    users: deps.users,
    sessions: deps.sessions,
    getEnv: (e) => deps.envManager.getEnvContext(e),
  });
  const service = createDashboardAgentService();
  const chatService = createDashboardChatService();

  /** 可见模型：管理员看全部，其他人看自己的与无归属的公共模型 */
  const visibleModels = (
    repo: ReturnType<typeof dataModelsRepo>,
    columnConfigs: ReturnType<typeof modelColumnConfigsRepo>,
    isAdmin: boolean,
    userId: string,
  ): AgentModel[] =>
    repo
      .list()
      .filter((row) => isAdmin || row.owner_id === userId || row.owner_id === null)
      .map((row) => {
        const overrides = parseColumnTypeConfig(columnConfigs.get(row.name)?.columns ?? null);
        return {
          name: row.name,
          rowCount: row.row_count,
          ownerId: row.owner_id,
          columns: mergeColumnTypes(JSON.parse(row.columns) as ColumnInfo[], overrides),
        };
      });

  const modelsOf = (req: FastifyRequest): AgentModel[] => {
    const db = req.env!.db;
    return visibleModels(dataModelsRepo(db), modelColumnConfigsRepo(db), req.auth!.caps.has('admin'), req.auth!.userId);
  };

  app.get(
    '/api/dashboard-agent/models',
    { preHandler: [auth, requireCap('dashboard.view')] },
    async (req) => ({
      items: modelsOf(req).map((m) => ({
        name: m.name,
        rowCount: m.rowCount,
        columns: m.columns,
      })),
    }),
  );

  app.post(
    '/api/dashboard-agent/plan',
    { preHandler: [auth, requireCap('dashboard.edit')] },
    async (req, reply) => {
      const body = (req.body ?? {}) as {
        prompt?: unknown;
        slots?: unknown;
        answer?: unknown;
        history?: unknown;
      };
      const prompt = typeof body.prompt === 'string' ? body.prompt.trim() : '';
      if (!prompt) return reply.code(400).send({ error: '请输入需求描述' });
      if (prompt.length > MAX_PROMPT_LENGTH) {
        return reply.code(400).send({ error: `需求描述过长（最多 ${MAX_PROMPT_LENGTH} 字）` });
      }

      const models = modelsOf(req);
      if (models.length === 0) {
        return reply.code(400).send({ error: '还没有可用的数据模型，请先加载数据模型' });
      }

      const answer = body.answer as AgentAnswer | undefined;
      const history = Array.isArray(body.history)
        ? (body.history as Array<{ role: 'user' | 'assistant'; content: string }>)
            .filter((m) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string')
            .map((m) => ({ role: m.role, content: m.content }))
        : [];

      try {
        return await service.plan({
          prompt,
          slots: body.slots,
          ...(answer && typeof answer === 'object' ? { answer: answer as AgentAnswer } : {}),
          history,
          models,
          cfg: readAssistantConfig(req.env!.config, deps.settings),
        });
      } catch (err) {
        return reply.code(502).send({
          error: '解析需求失败',
          detail: err instanceof Error ? err.message : String(err),
        });
      }
    },
  );

  /**
   * 仪表板智能体对话：根据用户问题返回要应用到画布的操作（新增/修改/删除视觉对象、重命名等）。
   * 当前画布定义优先取前端传入的 payload（含未保存改动），缺省退回落库定义。
   */
  app.post(
    '/api/dashboard-agent/chat',
    { preHandler: [auth, requireCap('dashboard.edit')] },
    async (req, reply) => {
      const body = (req.body ?? {}) as {
        dashboardId?: unknown;
        question?: unknown;
        payload?: unknown;
        history?: unknown;
      };
      const dashboardId = typeof body.dashboardId === 'string' ? body.dashboardId.trim() : '';
      const question = typeof body.question === 'string' ? body.question.trim() : '';
      if (!dashboardId) return reply.code(400).send({ error: '缺少仪表板 ID' });
      if (!question) return reply.code(400).send({ error: '请输入问题' });
      if (question.length > MAX_PROMPT_LENGTH) {
        return reply.code(400).send({ error: `问题过长（最多 ${MAX_PROMPT_LENGTH} 字）` });
      }

      const row = dashboardsRepo(req.env!.db).findById(dashboardId);
      if (!row) return reply.code(404).send({ error: '仪表板不存在' });
      const canEdit = req.auth!.caps.has('admin') || row.owner_id === req.auth!.userId;
      if (!canEdit) return reply.code(403).send({ error: '无权编辑该仪表板' });

      const cfg = readAssistantConfig(req.env!.config, deps.settings);
      if (!cfg.apiKey) {
        return reply
          .code(400)
          .send({ error: 'assistant_not_configured', detail: '请先在「设置 → AI 智能体」中配置 API Key' });
      }

      const models = modelsOf(req);
      if (models.length === 0) {
        return reply.code(400).send({ error: '还没有可用的数据模型，请先加载数据模型' });
      }

      const payload =
        body.payload && typeof body.payload === 'object' && !Array.isArray(body.payload)
          ? body.payload
          : row.payload;
      const history = Array.isArray(body.history)
        ? (body.history as Array<{ role: 'user' | 'assistant'; content: string }>)
            .filter((m) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string')
            .map((m) => ({ role: m.role, content: m.content }))
        : [];

      try {
        const result = await chatService.chat({
          dashboardId,
          dashboardName: row.name,
          payload,
          question,
          history,
          models,
          cfg,
        });
        deps.audit(req.env!.environment).record({
          userId: req.auth!.userId,
          action: 'other',
          resource: 'dashboard',
          resourceName: row.name,
          description: `仪表板智能体处理问题（${result.operations.length} 个操作）`,
        });
        return result;
      } catch (err) {
        return reply.code(502).send({
          error: '仪表板智能体调用失败',
          detail: err instanceof Error ? err.message : String(err),
        });
      }
    },
  );

  app.post(
    '/api/dashboard-agent/generate',
    { preHandler: [auth, requireCap('dashboard.edit')] },
    async (req, reply) => {
      const body = (req.body ?? {}) as { prompt?: unknown; slots?: unknown };
      const prompt = typeof body.prompt === 'string' ? body.prompt.trim() : '';
      if (!prompt) return reply.code(400).send({ error: '请输入需求描述' });

      const slots = normalizeSlots(body.slots);
      if (!slots.model) return reply.code(400).send({ error: '请先选择要连接的数据模型' });

      const models = modelsOf(req);
      if (!models.some((m) => m.name === slots.model)) {
        return reply.code(400).send({ error: `数据模型「${slots.model}」不存在或无权访问` });
      }

      try {
        const result = await service.generate({
          prompt,
          slots,
          models,
          cfg: readAssistantConfig(req.env!.config, deps.settings),
        });
        deps.audit(req.env!.environment).record({
          userId: req.auth!.userId,
          action: 'other',
          resource: 'dashboard',
          resourceName: result.spec.name,
          description: `AI 生成仪表板「${result.spec.name}」（${specWidgetCount(result.spec)} 个视觉对象，来源：${
            result.source === 'llm' ? '大模型' : '本地模板'
          }）`,
        });
        return result;
      } catch (err) {
        return reply.code(502).send({
          error: '生成仪表板失败',
          detail: err instanceof Error ? err.message : String(err),
        });
      }
    },
  );
}
