import type { FastifyInstance } from 'fastify';
import type { SqlServerConnection } from '@hustserver/engine';
import { requireAuth, requireCap } from '../../plugins/guards.js';
import type { Environment } from '../../config.js';
import type { SessionsRepo } from '../auth/sessions.js';
import { decryptConfig } from '../connections/crypto.js';
import { connectionsRepo } from '../connections/repo.js';
import { runQuery } from '../data/query.js';
import { dataModelsRepo } from '../models/repo.js';
import type { UsersRepo } from '../users/repo.js';
import { EXPLORE_TIMEOUT_MS, listColumns } from './query.js';
import { checkReadOnly } from './sqlGuard.js';
import type { EnvManager } from '../../envManager.js';

export interface ExploreRouteDeps {
  envManager: EnvManager;
  users: (env: Environment) => UsersRepo;
  sessions: SessionsRepo;
}

export function exploreRoutes(app: FastifyInstance, deps: ExploreRouteDeps): void {
  const auth = requireAuth({
    users: deps.users,
    sessions: deps.sessions,
    getEnv: (e) => deps.envManager.getEnvContext(e),
  });
  const guard = [auth, requireCap('connection.use')];

  app.get('/api/explore/models', { preHandler: guard }, async (req) => {
    const models = dataModelsRepo(req.env!.db);
    return {
      items: models.list().map((m) => ({
        name: m.name,
        rowCount: m.row_count,
        columns: JSON.parse(m.columns) as Array<{ name: string; type: string }>,
      })),
    };
  });

  app.post('/api/explore/columns', { preHandler: guard }, async (req, reply) => {
    const connections = connectionsRepo(req.env!.db);
    const key = req.env!.config.encryptionKey;
    const body = (req.body ?? {}) as { connectionId?: string; schema?: string; name?: string };
    if (!body.connectionId) return reply.code(400).send({ error: '缺少连接 ID' });
    if (!body.name?.trim()) return reply.code(400).send({ error: '缺少表名' });
    const row = connections.findById(body.connectionId);
    if (!row) return reply.code(404).send({ error: '连接不存在' });
    const canUse = req.auth!.caps.has('admin') || row.shared === 1 || row.owner_id === req.auth!.userId;
    if (!canUse) return reply.code(403).send({ error: '无权使用该连接' });
    const conn = decryptConfig(row.config_encrypted, key) as unknown as SqlServerConnection;
    try {
      return { columns: await listColumns(conn, body.schema?.trim() || 'dbo', body.name.trim()) };
    } catch (err) {
      return reply.code(400).send({ error: '读取列信息失败', detail: (err as Error).message });
    }
  });

  app.post('/api/explore/query', { preHandler: guard }, async (req, reply) => {
    const connections = connectionsRepo(req.env!.db);
    const key = req.env!.config.encryptionKey;
    const modelStore = req.env!.modelStore;
    const body = (req.body ?? {}) as {
      source?: string;
      connectionId?: string;
      sql?: string;
      limit?: number;
    };
    const sqlText = typeof body.sql === 'string' ? body.sql.trim() : '';
    if (!sqlText) return reply.code(400).send({ error: '缺少 SQL 语句' });
    const check = checkReadOnly(sqlText);
    if (!check.ok) return reply.code(400).send({ error: check.reason });
    if (body.source !== 'connection' && body.source !== 'model') {
      return reply.code(400).send({ error: 'source 必须为 connection 或 model' });
    }

    if (body.source === 'model') {
      try {
        return await modelStore.rawQuery(sqlText, body.limit);
      } catch (err) {
        return reply
          .code(400)
          .send({ error: '执行查询失败', detail: err instanceof Error ? err.message : String(err) });
      }
    }

    if (!body.connectionId) return reply.code(400).send({ error: '缺少连接 ID' });
    const row = connections.findById(body.connectionId);
    if (!row) return reply.code(404).send({ error: '连接不存在' });
    const canUse = req.auth!.caps.has('admin') || row.shared === 1 || row.owner_id === req.auth!.userId;
    if (!canUse) return reply.code(403).send({ error: '无权使用该连接' });
    const conn = decryptConfig(row.config_encrypted, key) as unknown as SqlServerConnection;
    try {
      return await runQuery(conn, sqlText, body.limit, EXPLORE_TIMEOUT_MS);
    } catch (err) {
      return reply.code(400).send({ error: '执行 SQL 失败', detail: (err as Error).message });
    }
  });
}
