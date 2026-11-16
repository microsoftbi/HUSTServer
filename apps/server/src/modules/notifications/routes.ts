import type { FastifyInstance } from 'fastify';
import { requireAuth } from '../../plugins/guards.js';
import type { Environment } from '../../config.js';
import type { EnvManager } from '../../envManager.js';
import type { SessionsRepo } from '../auth/sessions.js';
import type { UsersRepo } from '../users/repo.js';
import { notificationsRepo } from './repo.js';

export interface NotificationRouteDeps {
  envManager: EnvManager;
  users: (env: Environment) => UsersRepo;
  sessions: SessionsRepo;
}

export function notificationRoutes(app: FastifyInstance, deps: NotificationRouteDeps): void {
  const auth = requireAuth({
    users: deps.users,
    sessions: deps.sessions,
    getEnv: (e) => deps.envManager.getEnvContext(e),
  });

  app.get('/api/notifications', { preHandler: [auth] }, async (req) => {
    const repo = notificationsRepo(req.env!.db);
    const items = repo.list(req.auth!.userId);
    return { items, unread: repo.countUnread(req.auth!.userId) };
  });

  app.get('/api/notifications/unread-count', { preHandler: [auth] }, async (req) => {
    const repo = notificationsRepo(req.env!.db);
    return { count: repo.countUnread(req.auth!.userId) };
  });

  app.post('/api/notifications/:id/read', { preHandler: [auth] }, async (req, reply) => {
    const repo = notificationsRepo(req.env!.db);
    const { id } = req.params as { id: string };
    repo.markRead(id);
    return { ok: true };
  });

  app.post('/api/notifications/read-all', { preHandler: [auth] }, async (req) => {
    const repo = notificationsRepo(req.env!.db);
    repo.markAllRead(req.auth!.userId);
    return { ok: true };
  });

  app.delete('/api/notifications/:id', { preHandler: [auth] }, async (req, reply) => {
    const repo = notificationsRepo(req.env!.db);
    const { id } = req.params as { id: string };
    repo.remove(id);
    return { ok: true };
  });
}
