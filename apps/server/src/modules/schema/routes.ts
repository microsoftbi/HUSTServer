import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import {
  probeCsvSchema,
  probeExcelSchema,
  probeSqlServerSchema,
  type SqlServerConnection,
} from '@hustserver/engine';
import { requireAuth, requireCap } from '../../plugins/guards.js';
import type { Environment } from '../../config.js';
import type { SessionsRepo } from '../auth/sessions.js';
import type { UsersRepo } from '../users/repo.js';
import { decryptConfig } from '../connections/crypto.js';
import { connectionsRepo } from '../connections/repo.js';
import type { EnvManager } from '../../envManager.js';

export interface SchemaRouteDeps {
  envManager: EnvManager;
  users: (env: Environment) => UsersRepo;
  sessions: SessionsRepo;
}

const errMessage = (err: unknown): string => (err instanceof Error ? err.message : String(err));

export function schemaRoutes(app: FastifyInstance, deps: SchemaRouteDeps): void {
  const auth = requireAuth({
    users: deps.users,
    sessions: deps.sessions,
    getEnv: (e) => deps.envManager.getEnvContext(e),
  });

  const assertPathAllowed = (raw: string, root: string, uploadRoot: string): void => {
    const abs = path.isAbsolute(raw) ? path.resolve(raw) : path.join(uploadRoot, raw);
    const allowed = [root, uploadRoot].some(
      (base) => abs === base || abs.startsWith(base + path.sep),
    );
    if (!allowed) throw new Error('路径不在允许的目录内');
  };

  app.post('/api/schema/csv', { preHandler: [auth, requireCap('resources')] }, async (req, reply) => {
    const config = req.env!.config;
    const cfg = (req.body ?? {}) as {
      path?: string;
      delimiter?: string;
      hasHeader?: boolean;
      encoding?: 'utf-8' | 'gbk';
    };
    if (!cfg.path) return reply.code(400).send({ error: '缺少文件路径' });
    try {
      assertPathAllowed(cfg.path, path.resolve(config.resourceDir), path.resolve(config.uploadDir));
      return { columns: await probeCsvSchema(cfg) };
    } catch (err) {
      return reply.code(400).send({ error: '解析 CSV 失败', detail: errMessage(err) });
    }
  });

  app.post('/api/schema/excel', { preHandler: [auth, requireCap('resources')] }, async (req, reply) => {
    const config = req.env!.config;
    const cfg = (req.body ?? {}) as { path?: string; sheet?: string; hasHeader?: boolean };
    if (!cfg.path) return reply.code(400).send({ error: '缺少文件路径' });
    try {
      assertPathAllowed(cfg.path, path.resolve(config.resourceDir), path.resolve(config.uploadDir));
      return { columns: probeExcelSchema(cfg) };
    } catch (err) {
      return reply.code(400).send({ error: '解析 Excel 失败', detail: errMessage(err) });
    }
  });

  app.post('/api/schema/sqlserver', { preHandler: [auth, requireCap('connection.use')] }, async (req, reply) => {
    const db = req.env!.db;
    const config = req.env!.config;
    const repo = connectionsRepo(db);
    const body = (req.body ?? {}) as {
      connectionId?: string;
      connection?: SqlServerConnection;
      query?: string;
    };
    if (!body.query?.trim()) return reply.code(400).send({ error: '缺少查询语句' });
    let conn: SqlServerConnection | undefined;
    if (body.connectionId) {
      const row = repo.findById(body.connectionId);
      if (!row) return reply.code(404).send({ error: '连接不存在' });
      const canUse =
        req.auth!.caps.has('admin') || row.shared === 1 || row.owner_id === req.auth!.userId;
      if (!canUse) return reply.code(403).send({ error: '无权使用该连接' });
      const cfg = decryptConfig(row.config_encrypted, config.encryptionKey);
      conn = {
        server: String(cfg.server ?? ''),
        port: Number(cfg.port ?? 1433),
        database: String(cfg.database ?? ''),
        user: String(cfg.user ?? ''),
        password: String(cfg.password ?? ''),
      };
    } else {
      conn = body.connection;
    }
    if (!conn?.server || !conn.database || !conn.user) {
      return reply.code(400).send({ error: '连接信息不完整' });
    }
    try {
      return { columns: await probeSqlServerSchema({ connection: conn, query: body.query }) };
    } catch (err) {
      return reply.code(400).send({ error: '探测列失败', detail: errMessage(err) });
    }
  });
}
