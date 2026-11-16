import type { FastifyInstance } from 'fastify';
import { nanoid } from 'nanoid';
import { requireAuth, requireCap } from '../../plugins/guards.js';
import type { Environment } from '../../config.js';
import type { EnvManager } from '../../envManager.js';
import type { AuditRecorder } from '../audit/repo.js';
import type { SessionsRepo } from '../auth/sessions.js';
import type { UsersRepo } from '../users/repo.js';
import { dashboardsRepo, dashboardSharesRepo, dashboardVersionsRepo, type DashboardRow, type SharePermission } from './repo.js';
import { dashboardSubscriptionsRepo } from './subscriptionsRepo.js';
import { dashboardFoldersRepo } from './foldersRepo.js';
import { dashboardAlertsRepo, type AlertOperator } from './alertsRepo.js';
import { notificationsRepo } from '../notifications/repo.js';

/** 内存 embed token 存储：token → { dashboardId, expiresAt } */
const embedTokens = new Map<string, { dashboardId: string; expiresAt: number }>();
const EMBED_TOKEN_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 天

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
    folder_id: row.folder_id,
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

  /** 用户是否可编辑某仪表板：admin、owner、或被授予 edit 共享权限 */
  const canEdit = (req: Parameters<typeof auth>[0], row: DashboardRow): boolean => {
    if (req.auth!.caps.has('admin')) return true;
    if (row.owner_id === req.auth!.userId) return true;
    const shares = dashboardSharesRepo(req.env!.db);
    return shares.getPermission(row.id, req.auth!.userId) === 'edit';
  };

  /** 用户是否可查看某仪表板：admin、owner、或被授予任意共享权限 */
  const canView = (req: Parameters<typeof auth>[0], row: DashboardRow): boolean => {
    if (req.auth!.caps.has('admin')) return true;
    if (row.owner_id === req.auth!.userId) return true;
    const shares = dashboardSharesRepo(req.env!.db);
    return shares.getPermission(row.id, req.auth!.userId) !== null;
  };

  app.get('/api/dashboards', { preHandler: [auth, requireCap('dashboard.view')] }, async (req) => {
    const repo = dashboardsRepo(req.env!.db);
    const shares = dashboardSharesRepo(req.env!.db);
    const all = repo.listAll();
    const visible = all.filter((r) => canView(req, r));
    // 附带当前用户的共享权限，供前端展示
    const withPerm = visible.map((r) => {
      const permission: SharePermission | 'owner' =
        r.owner_id === req.auth!.userId || req.auth!.caps.has('admin')
          ? 'owner'
          : shares.getPermission(r.id, req.auth!.userId) ?? 'view';
      return { ...toDto(r, false), permission };
    });
    return withPerm;
  });

  app.post('/api/dashboards', { preHandler: [auth, requireCap('dashboard.edit')] }, async (req, reply) => {
    const repo = dashboardsRepo(req.env!.db);
    const body = (req.body ?? {}) as { name?: string; payload?: unknown; folderId?: string | null };
    if (!body.name?.trim()) return reply.code(400).send({ error: '缺少仪表板名称' });
    const payloadErr = validatePayload(body.payload);
    if (payloadErr) return reply.code(payloadErr === 'payload_too_large' ? 413 : 400).send({ error: payloadErr });
    const row = repo.create({
      ownerId: req.auth!.userId,
      name: body.name.trim(),
      payload: JSON.stringify(body.payload),
      folderId: body.folderId ?? null,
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
    if (!canView(req, row)) return reply.code(403).send({ error: '无权查看该仪表板' });
    return toDto(row, true);
  });

  app.put('/api/dashboards/:id', { preHandler: [auth, requireCap('dashboard.edit')] }, async (req, reply) => {
    const repo = dashboardsRepo(req.env!.db);
    const { id } = req.params as { id: string };
    const row = repo.findById(id);
    if (!row) return reply.code(404).send({ error: '仪表板不存在' });
    if (!canEdit(req, row)) return reply.code(403).send({ error: '无权编辑该仪表板' });
    const body = (req.body ?? {}) as { name?: string; payload?: unknown; folderId?: string | null };
    let payloadText: string | undefined;
    if (body.payload !== undefined) {
      const payloadErr = validatePayload(body.payload);
      if (payloadErr) return reply.code(payloadErr === 'payload_too_large' ? 413 : 400).send({ error: payloadErr });
      payloadText = JSON.stringify(body.payload);
    }
    const updated = repo.update(id, {
      name: body.name?.trim(),
      payload: payloadText,
      folderId: body.folderId,
    });
    // 保存版本快照（仅 payload 变更时记录）
    if (payloadText) {
      dashboardVersionsRepo(req.env!.db).add(id, payloadText, req.auth!.userId);
    }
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

  app.post('/api/dashboards/:id/clone', { preHandler: [auth, requireCap('dashboard.edit')] }, async (req, reply) => {
    const repo = dashboardsRepo(req.env!.db);
    const { id } = req.params as { id: string };
    const row = repo.findById(id);
    if (!row) return reply.code(404).send({ error: '仪表板不存在' });
    if (!canView(req, row)) return reply.code(403).send({ error: '无权复制该仪表板' });
    const cloned = repo.create({
      ownerId: req.auth!.userId,
      name: `${row.name} 副本`,
      payload: row.payload,
    });
    deps.audit(req.env!.environment).record({
      userId: req.auth!.userId,
      action: 'create',
      resource: 'dashboard',
      resourceName: cloned.name,
      description: `复制了仪表板「${row.name}」为「${cloned.name}」`,
    });
    return reply.code(201).send(toDto(cloned, false));
  });

  /* ----------------------------- 共享权限 ----------------------------- */

  app.get('/api/dashboards/:id/shares', { preHandler: [auth, requireCap('dashboard.edit')] }, async (req, reply) => {
    const repo = dashboardsRepo(req.env!.db);
    const shares = dashboardSharesRepo(req.env!.db);
    const { id } = req.params as { id: string };
    const row = repo.findById(id);
    if (!row) return reply.code(404).send({ error: '仪表板不存在' });
    if (!canEdit(req, row)) return reply.code(403).send({ error: '无权管理共享' });
    const users = deps.users(req.env!.environment);
    const items = shares.list(id).map((s) => {
      const u = users.findById(s.user_id);
      return { id: s.id, userId: s.user_id, username: u?.username ?? '(已删除)', permission: s.permission };
    });
    return { items };
  });

  app.post('/api/dashboards/:id/shares', { preHandler: [auth, requireCap('dashboard.edit')] }, async (req, reply) => {
    const repo = dashboardsRepo(req.env!.db);
    const shares = dashboardSharesRepo(req.env!.db);
    const { id } = req.params as { id: string };
    const row = repo.findById(id);
    if (!row) return reply.code(404).send({ error: '仪表板不存在' });
    if (!canEdit(req, row)) return reply.code(403).send({ error: '无权管理共享' });
    const body = (req.body ?? {}) as { userId?: string; permission?: SharePermission };
    if (!body.userId) return reply.code(400).send({ error: '缺少 userId' });
    if (body.permission !== 'view' && body.permission !== 'edit') {
      return reply.code(400).send({ error: 'permission 必须为 view 或 edit' });
    }
    const created = shares.add(id, body.userId, body.permission);
    deps.audit(req.env!.environment).record({
      userId: req.auth!.userId,
      action: 'other',
      resource: 'dashboard',
      resourceName: row.name,
      description: `共享了仪表板「${row.name}」给用户 ${body.userId}（${body.permission}）`,
    });
    return reply.code(201).send(created);
  });

  app.put('/api/dashboard-shares/:shareId', { preHandler: [auth, requireCap('dashboard.edit')] }, async (req, reply) => {
    const shares = dashboardSharesRepo(req.env!.db);
    const { shareId } = req.params as { shareId: string };
    const body = (req.body ?? {}) as { permission?: SharePermission };
    if (body.permission !== 'view' && body.permission !== 'edit') {
      return reply.code(400).send({ error: 'permission 必须为 view 或 edit' });
    }
    const updated = shares.update(shareId, body.permission);
    if (!updated) return reply.code(404).send({ error: '共享记录不存在' });
    return updated;
  });

  app.delete('/api/dashboard-shares/:shareId', { preHandler: [auth, requireCap('dashboard.edit')] }, async (req, reply) => {
    const shares = dashboardSharesRepo(req.env!.db);
    const { shareId } = req.params as { shareId: string };
    shares.remove(shareId);
    return { ok: true };
  });

  /* ----------------------------- 版本历史 ----------------------------- */

  app.get('/api/dashboards/:id/versions', { preHandler: [auth, requireCap('dashboard.view')] }, async (req, reply) => {
    const repo = dashboardsRepo(req.env!.db);
    const versions = dashboardVersionsRepo(req.env!.db);
    const { id } = req.params as { id: string };
    const row = repo.findById(id);
    if (!row) return reply.code(404).send({ error: '仪表板不存在' });
    if (!canView(req, row)) return reply.code(403).send({ error: '无权查看该仪表板' });
    const users = deps.users(req.env!.environment);
    const items = versions.list(id).map((v) => ({
      id: v.id,
      createdBy: v.created_by ? users.findById(v.created_by)?.username ?? null : null,
      note: v.note,
      createdAt: v.created_at,
    }));
    return { items };
  });

  app.get('/api/dashboards/:id/versions/:vid', { preHandler: [auth, requireCap('dashboard.view')] }, async (req, reply) => {
    const repo = dashboardsRepo(req.env!.db);
    const versions = dashboardVersionsRepo(req.env!.db);
    const { id, vid } = req.params as { id: string; vid: string };
    const row = repo.findById(id);
    if (!row) return reply.code(404).send({ error: '仪表板不存在' });
    if (!canView(req, row)) return reply.code(403).send({ error: '无权查看该仪表板' });
    const v = versions.findById(vid);
    if (!v || v.dashboard_id !== id) return reply.code(404).send({ error: '版本不存在' });
    return { ...v, payload: JSON.parse(v.payload) };
  });

  app.post('/api/dashboards/:id/versions/:vid/rollback', { preHandler: [auth, requireCap('dashboard.edit')] }, async (req, reply) => {
    const repo = dashboardsRepo(req.env!.db);
    const versions = dashboardVersionsRepo(req.env!.db);
    const { id, vid } = req.params as { id: string; vid: string };
    const row = repo.findById(id);
    if (!row) return reply.code(404).send({ error: '仪表板不存在' });
    if (!canEdit(req, row)) return reply.code(403).send({ error: '无权编辑该仪表板' });
    const v = versions.findById(vid);
    if (!v || v.dashboard_id !== id) return reply.code(404).send({ error: '版本不存在' });
    const updated = repo.update(id, { payload: v.payload });
    // 回滚也记录一个新版本，保留历史可追溯
    versions.add(id, v.payload, req.auth!.userId, '回滚');
    deps.audit(req.env!.environment).record({
      userId: req.auth!.userId,
      action: 'update',
      resource: 'dashboard',
      resourceName: updated!.name,
      description: `回滚了仪表板「${updated!.name}」到版本 ${vid}`,
    });
    return toDto(updated!, true);
  });

  /* ----------------------------- 定时订阅 ----------------------------- */

  app.get('/api/dashboards/:id/subscriptions', { preHandler: [auth, requireCap('dashboard.view')] }, async (req, reply) => {
    const repo = dashboardsRepo(req.env!.db);
    const subs = dashboardSubscriptionsRepo(req.env!.db);
    const { id } = req.params as { id: string };
    const row = repo.findById(id);
    if (!row) return reply.code(404).send({ error: '仪表板不存在' });
    if (!canView(req, row)) return reply.code(403).send({ error: '无权查看该仪表板' });
    return { items: subs.list(id) };
  });

  app.post('/api/dashboards/:id/subscriptions', { preHandler: [auth, requireCap('dashboard.edit')] }, async (req, reply) => {
    const repo = dashboardsRepo(req.env!.db);
    const subs = dashboardSubscriptionsRepo(req.env!.db);
    const { id } = req.params as { id: string };
    const row = repo.findById(id);
    if (!row) return reply.code(404).send({ error: '仪表板不存在' });
    if (!canEdit(req, row)) return reply.code(403).send({ error: '无权编辑该仪表板' });
    const body = (req.body ?? {}) as { cronExpr?: string; format?: string };
    if (!body.cronExpr?.trim()) return reply.code(400).send({ error: '缺少 cronExpr' });
    const created = subs.add({ dashboardId: id, userId: req.auth!.userId, cronExpr: body.cronExpr, format: body.format });
    return reply.code(201).send(created);
  });

  app.put('/api/dashboard-subscriptions/:subId', { preHandler: [auth, requireCap('dashboard.edit')] }, async (req, reply) => {
    const subs = dashboardSubscriptionsRepo(req.env!.db);
    const { subId } = req.params as { subId: string };
    const body = (req.body ?? {}) as { cronExpr?: string; format?: string; enabled?: boolean };
    const updated = subs.update(subId, body);
    if (!updated) return reply.code(404).send({ error: '订阅不存在' });
    return updated;
  });

  app.delete('/api/dashboard-subscriptions/:subId', { preHandler: [auth, requireCap('dashboard.edit')] }, async (req, reply) => {
    const subs = dashboardSubscriptionsRepo(req.env!.db);
    const { subId } = req.params as { subId: string };
    subs.remove(subId);
    return { ok: true };
  });

  /** 手动触发订阅：生成站内通知（含仪表板链接） */
  app.post('/api/dashboard-subscriptions/:subId/trigger', { preHandler: [auth] }, async (req, reply) => {
    const subs = dashboardSubscriptionsRepo(req.env!.db);
    const repo = dashboardsRepo(req.env!.db);
    const notifs = notificationsRepo(req.env!.db);
    const { subId } = req.params as { subId: string };
    const sub = subs.findById(subId);
    if (!sub) return reply.code(404).send({ error: '订阅不存在' });
    const row = repo.findById(sub.dashboard_id);
    if (!row) return reply.code(404).send({ error: '仪表板不存在' });
    notifs.create({
      userId: sub.user_id,
      type: 'subscription',
      title: `仪表板订阅：${row.name}`,
      content: `您订阅的仪表板「${row.name}」已更新，点击查看：/dashboards/${row.id}/preview`,
    });
    return { ok: true };
  });

  /* ----------------------------- 文件夹 ----------------------------- */

  app.get('/api/dashboard-folders', { preHandler: [auth, requireCap('dashboard.view')] }, async (req) => {
    const folders = dashboardFoldersRepo(req.env!.db);
    return { items: folders.list(req.auth!.userId) };
  });

  app.post('/api/dashboard-folders', { preHandler: [auth, requireCap('dashboard.edit')] }, async (req, reply) => {
    const folders = dashboardFoldersRepo(req.env!.db);
    const body = (req.body ?? {}) as { name?: string; parentId?: string | null };
    if (!body.name?.trim()) return reply.code(400).send({ error: '缺少文件夹名称' });
    const created = folders.add({ ownerId: req.auth!.userId, name: body.name.trim(), parentId: body.parentId });
    return reply.code(201).send(created);
  });

  app.put('/api/dashboard-folders/:id', { preHandler: [auth, requireCap('dashboard.edit')] }, async (req, reply) => {
    const folders = dashboardFoldersRepo(req.env!.db);
    const { id } = req.params as { id: string };
    const body = (req.body ?? {}) as { name?: string; parentId?: string | null };
    const updated = folders.update(id, body);
    if (!updated) return reply.code(404).send({ error: '文件夹不存在' });
    return updated;
  });

  app.delete('/api/dashboard-folders/:id', { preHandler: [auth, requireCap('dashboard.edit')] }, async (req, reply) => {
    const folders = dashboardFoldersRepo(req.env!.db);
    const { id } = req.params as { id: string };
    folders.remove(id);
    return { ok: true };
  });

  /* ----------------------------- 阈值告警 ----------------------------- */

  app.get('/api/dashboards/:id/alerts', { preHandler: [auth, requireCap('dashboard.view')] }, async (req, reply) => {
    const repo = dashboardsRepo(req.env!.db);
    const alerts = dashboardAlertsRepo(req.env!.db);
    const { id } = req.params as { id: string };
    const row = repo.findById(id);
    if (!row) return reply.code(404).send({ error: '仪表板不存在' });
    if (!canView(req, row)) return reply.code(403).send({ error: '无权查看该仪表板' });
    return { items: alerts.list(id) };
  });

  app.post('/api/dashboards/:id/alerts', { preHandler: [auth, requireCap('dashboard.edit')] }, async (req, reply) => {
    const repo = dashboardsRepo(req.env!.db);
    const alerts = dashboardAlertsRepo(req.env!.db);
    const { id } = req.params as { id: string };
    const row = repo.findById(id);
    if (!row) return reply.code(404).send({ error: '仪表板不存在' });
    if (!canEdit(req, row)) return reply.code(403).send({ error: '无权编辑该仪表板' });
    const body = (req.body ?? {}) as { widgetId?: string; measureKey?: string; operator?: AlertOperator; threshold?: number };
    if (!body.widgetId || !body.measureKey || body.operator === undefined || body.threshold === undefined) {
      return reply.code(400).send({ error: '缺少 widgetId/measureKey/operator/threshold' });
    }
    const created = alerts.add({
      dashboardId: id,
      widgetId: body.widgetId,
      measureKey: body.measureKey,
      operator: body.operator,
      threshold: body.threshold,
    });
    return reply.code(201).send(created);
  });

  app.put('/api/dashboard-alerts/:alertId', { preHandler: [auth, requireCap('dashboard.edit')] }, async (req, reply) => {
    const alerts = dashboardAlertsRepo(req.env!.db);
    const { alertId } = req.params as { alertId: string };
    const body = (req.body ?? {}) as { operator?: AlertOperator; threshold?: number; enabled?: boolean };
    try {
      const updated = alerts.update(alertId, body);
      if (!updated) return reply.code(404).send({ error: '告警不存在' });
      return updated;
    } catch (e) {
      return reply.code(400).send({ error: (e as Error).message });
    }
  });

  app.delete('/api/dashboard-alerts/:alertId', { preHandler: [auth, requireCap('dashboard.edit')] }, async (req, reply) => {
    const alerts = dashboardAlertsRepo(req.env!.db);
    const { alertId } = req.params as { alertId: string };
    alerts.remove(alertId);
    return { ok: true };
  });

  /** 手动触发告警检查：对比传入的当前值与阈值 */
  app.post('/api/dashboard-alerts/:alertId/check', { preHandler: [auth] }, async (req, reply) => {
    const alerts = dashboardAlertsRepo(req.env!.db);
    const repo = dashboardsRepo(req.env!.db);
    const notifs = notificationsRepo(req.env!.db);
    const { alertId } = req.params as { alertId: string };
    const body = (req.body ?? {}) as { currentValue?: number };
    if (body.currentValue === undefined) return reply.code(400).send({ error: '缺少 currentValue' });
    const alert = alerts.findById(alertId);
    if (!alert) return reply.code(404).send({ error: '告警不存在' });
    if (!alert.enabled) return { triggered: false };
    const v = body.currentValue;
    let triggered = false;
    switch (alert.operator) {
      case 'gt': triggered = v > alert.threshold; break;
      case 'gte': triggered = v >= alert.threshold; break;
      case 'lt': triggered = v < alert.threshold; break;
      case 'lte': triggered = v <= alert.threshold; break;
      case 'eq': triggered = v === alert.threshold; break;
    }
    if (triggered) {
      alerts.markTriggered(alertId);
      const row = repo.findById(alert.dashboard_id);
      notifs.create({
        userId: req.auth!.userId,
        type: 'alert',
        title: `告警：${alert.measure_key} ${alert.operator} ${alert.threshold}`,
        content: row
          ? `仪表板「${row.name}」中 ${alert.measure_key} 当前值 ${v} 触发告警条件（${alert.operator} ${alert.threshold}）`
          : `${alert.measure_key} 当前值 ${v} 触发告警`,
      });
    }
    return { triggered };
  });

  /* ----------------------------- iframe 嵌入 ----------------------------- */

  app.post('/api/dashboards/:id/embed-token', { preHandler: [auth, requireCap('dashboard.view')] }, async (req, reply) => {
    const repo = dashboardsRepo(req.env!.db);
    const { id } = req.params as { id: string };
    const row = repo.findById(id);
    if (!row) return reply.code(404).send({ error: '仪表板不存在' });
    if (!canView(req, row)) return reply.code(403).send({ error: '无权查看该仪表板' });
    // 清理过期 token
    const now = Date.now();
    for (const [t, v] of embedTokens) {
      if (v.expiresAt < now) embedTokens.delete(t);
    }
    const token = nanoid(32);
    embedTokens.set(token, { dashboardId: id, expiresAt: now + EMBED_TOKEN_TTL_MS });
    return reply.code(201).send({ token, embedUrl: `/embed/${token}` });
  });
}

/** 嵌入页面路由（无需登录，由 token 鉴权）。在 server.ts 中注册为 GET /embed/:token */
export function embedRouteHandler(app: FastifyInstance, deps: DashboardRouteDeps): void {
  app.get('/embed/:token', async (req, reply) => {
    const { token } = req.params as { token: string };
    const entry = embedTokens.get(token);
    if (!entry) return reply.code(404).send({ error: '嵌入链接无效或已过期' });
    if (entry.expiresAt < Date.now()) {
      embedTokens.delete(token);
      return reply.code(404).send({ error: '嵌入链接已过期' });
    }
    // 嵌入页是纯前端壳：通过 API 获取仪表板数据并只读渲染
    const html = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>仪表板嵌入</title>
<script>
window.__EMBED_TOKEN__ = ${JSON.stringify(token)};
window.__EMBED_DASHBOARD_ID__ = ${JSON.stringify(entry.dashboardId)};
</script>
</head>
<body>
<div id="root">加载中…</div>
<script type="module" src="/embed.js"></script>
</body>
</html>`;
    reply.type('text/html').send(html);
  });
}
