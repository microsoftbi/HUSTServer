import type { FastifyInstance } from 'fastify';
import { requireAuth, requireCap } from '../../plugins/guards.js';
import type { Environment } from '../../config.js';
import type { EnvManager } from '../../envManager.js';
import type { AuditRecorder } from '../audit/repo.js';
import type { SessionsRepo } from '../auth/sessions.js';
import type { UsersRepo } from '../users/repo.js';
import { dashboardsRepo, type DashboardRow } from './repo.js';

export interface DashboardRouteDeps {
  envManager: EnvManager;
  users: (env: Environment) => UsersRepo;
  sessions: SessionsRepo;
  audit: (env: Environment) => AuditRecorder;
}

const MAX_PAYLOAD_BYTES = 8 * 1024 * 1024;

function validatePayload(raw: unknown): string | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return 'payload 必须是对象';
  if (Buffer.byteLength(JSON.stringify(raw), 'utf8') > MAX_PAYLOAD_BYTES) return 'payload_too_large';
  return null;
}

function toDto(row: DashboardRow, withPayload: boolean) {
  return {
    id: row.id,
    name: row.name,
    owner_id: row.owner_id,
    created_at: row.created_at,
    updated_at: row.updated_at,
    ...(withPayload ? { payload: JSON.parse(row.payload) } : {}),
  };
}

export function dashboardRoutes(app: FastifyInstance, deps: DashboardRouteDeps): void {
  const auth = requireAuth({
    users: deps.users,
    sessions: deps.sessions,
    getEnv: (e) => deps.envManager.getEnvContext(e),
  });
  const canEdit = (req: Parameters<typeof auth>[0], row: DashboardRow) =>
    req.auth!.caps.has('admin') || row.owner_id === req.auth!.userId;

  app.get('/api/dashboards', { preHandler: [auth, requireCap('dashboard.view')] }, async (req) => {
    const repo = dashboardsRepo(req.env!.db);
    return repo.listAll().map((r) => toDto(r, false));
  });

  app.post('/api/dashboards', { preHandler: [auth, requireCap('dashboard.edit')] }, async (req, reply) => {
    const repo = dashboardsRepo(req.env!.db);
    const body = (req.body ?? {}) as { name?: string; payload?: unknown };
    if (!body.name?.trim()) return reply.code(400).send({ error: '缺少仪表板名称' });
    const payloadErr = validatePayload(body.payload);
    if (payloadErr) return reply.code(payloadErr === 'payload_too_large' ? 413 : 400).send({ error: payloadErr });
    const row = repo.create({
      ownerId: req.auth!.userId,
      name: body.name.trim(),
      payload: JSON.stringify(body.payload),
    });
    deps.audit(req.env!.environment).record({
      userId: req.auth!.userId,
      action: 'create',
      resource: 'dashboard',
      resourceName: row.name,
      description: `创建了仪表板「${row.name}」`,
    });
    return reply.code(201).send(toDto(row, true));
  });

  app.get('/api/dashboards/:id', { preHandler: [auth, requireCap('dashboard.view')] }, async (req, reply) => {
    const repo = dashboardsRepo(req.env!.db);
    const { id } = req.params as { id: string };
    const row = repo.findById(id);
    if (!row) return reply.code(404).send({ error: '仪表板不存在' });
    return toDto(row, true);
  });

  app.put('/api/dashboards/:id', { preHandler: [auth, requireCap('dashboard.edit')] }, async (req, reply) => {
    const repo = dashboardsRepo(req.env!.db);
    const { id } = req.params as { id: string };
    const row = repo.findById(id);
    if (!row) return reply.code(404).send({ error: '仪表板不存在' });
    if (!canEdit(req, row)) return reply.code(403).send({ error: '无权编辑该仪表板' });
    const body = (req.body ?? {}) as { name?: string; payload?: unknown };
    let payloadText: string | undefined;
    if (body.payload !== undefined) {
      const payloadErr = validatePayload(body.payload);
      if (payloadErr) return reply.code(payloadErr === 'payload_too_large' ? 413 : 400).send({ error: payloadErr });
      payloadText = JSON.stringify(body.payload);
    }
    const updated = repo.update(id, {
      name: body.name?.trim(),
      payload: payloadText,
    });
    deps.audit(req.env!.environment).record({
      userId: req.auth!.userId,
      action: 'update',
      resource: 'dashboard',
      resourceName: updated!.name,
      description: `修改了仪表板「${updated!.name}」`,
    });
    return toDto(updated!, true);
  });

  app.delete('/api/dashboards/:id', { preHandler: [auth, requireCap('dashboard.edit')] }, async (req, reply) => {
    const repo = dashboardsRepo(req.env!.db);
    const { id } = req.params as { id: string };
    const row = repo.findById(id);
    if (!row) return reply.code(404).send({ error: '仪表板不存在' });
    if (!canEdit(req, row)) return reply.code(403).send({ error: '无权编辑该仪表板' });
    repo.remove(id);
    deps.audit(req.env!.environment).record({
      userId: req.auth!.userId,
      action: 'delete',
      resource: 'dashboard',
      resourceName: row.name,
      description: `删除了仪表板「${row.name}」`,
    });
    return { ok: true };
  });
}
