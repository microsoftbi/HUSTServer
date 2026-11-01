import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Database } from 'better-sqlite3';
import { requireAuth, requireCap } from '../../plugins/guards.js';
import type { Environment } from '../../config.js';
import type { EnvManager } from '../../envManager.js';
import type { SessionsRepo } from '../auth/sessions.js';
import type { UsersRepo } from '../users/repo.js';
import { dataModelsRepo } from '../models/repo.js';
import { createLineageService, type FieldLineageResult } from './service.js';

export interface LineageRouteDeps {
  envManager: EnvManager;
  users: (env: Environment) => UsersRepo;
  sessions: SessionsRepo;
}

export function lineageRoutes(app: FastifyInstance, deps: LineageRouteDeps): void {
  const auth = requireAuth({
    users: deps.users,
    sessions: deps.sessions,
    getEnv: (e) => deps.envManager.getEnvContext(e),
  });
  const guard = [auth, requireCap('connection.use')];

  function trace(req: FastifyRequest): FieldLineageResult {
    const db = req.env!.db as Database;
    return createLineageService(db).traceFieldLineage(
      (req.body as { modelName: string }).modelName,
      (req.body as { fieldName?: string }).fieldName,
    );
  }

  app.post('/api/lineage/trace', { preHandler: guard }, async (req, reply) => {
    const body = (req.body ?? {}) as { modelName?: string; fieldName?: string };
    const modelName = typeof body.modelName === 'string' ? body.modelName.trim() : '';
    if (!modelName) {
      return reply.code(400).send({ error: '请指定数据模型 modelName' });
    }
    const models = dataModelsRepo(req.env!.db as Database);
    if (!models.findByName(modelName)) {
      return reply.code(404).send({ error: `数据模型 ${modelName} 不存在` });
    }
    try {
      return trace(req);
    } catch (err) {
      return reply.code(500).send({
        error: '血缘追溯失败',
        detail: err instanceof Error ? err.message : String(err),
      });
    }
  });
}
