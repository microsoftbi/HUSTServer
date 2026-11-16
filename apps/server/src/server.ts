import cookie from '@fastify/cookie';
import multipart from '@fastify/multipart';
import Fastify, { type FastifyInstance } from 'fastify';
import type { AppConfig, Environment } from './config.js';
import { ENVIRONMENTS } from './config.js';
import { EnvManager } from './envManager.js';
import { auditRepo, type AuditRepo } from './modules/audit/repo.js';
import { auditRoutes } from './modules/audit/routes.js';
import { assistantRoutes } from './modules/assistant/routes.js';
import { authRoutes } from './modules/auth/routes.js';
import { loginLogsRepo, type LoginLogsRepo } from './modules/auth/loginLogs.js';
import { sessionsRepo, type SessionsRepo } from './modules/auth/sessions.js';
import { connectionRoutes } from './modules/connections/routes.js';
import { dataRoutes } from './modules/data/routes.js';
import { dashboardRoutes, embedRouteHandler } from './modules/dashboards/routes.js';
import { dashboardAgentRoutes } from './modules/dashboardAgent/routes.js';
import { exploreRoutes } from './modules/explore/routes.js';
import { jobsRepo } from './modules/jobs/repo.js';
import { jobRoutes } from './modules/jobs/routes.js';
import { createJobService, type JobService } from './modules/jobs/service.js';
import { lineageRoutes } from './modules/lineage/routes.js';
import { modelRoutes } from './modules/models/routes.js';
import { createModelStore, type ModelStore } from './modules/models/service.js';
import { notificationRoutes } from './modules/notifications/routes.js';
import { overviewRoutes } from './modules/overview/routes.js';
import { createRecorder, type Recorder } from './modules/runs/recorder.js';
import { runRoutes } from './modules/runs/routes.js';
import { createRunService, type RunService } from './modules/runs/service.js';
import { resourceRoutes } from './modules/resources/routes.js';
import { schemaRoutes } from './modules/schema/routes.js';
import { schedulesRepo } from './modules/schedules/repo.js';
import { scheduleRoutes } from './modules/schedules/routes.js';
import { createScheduler, type Scheduler } from './modules/schedules/scheduler.js';
import { settingsRepo } from './modules/settings/repo.js';
import { settingsRoutes } from './modules/settings/routes.js';
import { userAdminRoutes } from './modules/users/routes.js';
import { usersRepo, type UsersRepo } from './modules/users/repo.js';
import { workflowRoutes } from './modules/workflows/routes.js';

declare module 'fastify' {
  interface FastifyInstance {
    scheduler: Scheduler;
    jobScheduler: Scheduler;
  }
}

export interface AppOverrides {
  recorder?: Recorder;
  runService?: RunService;
  scheduler?: Scheduler;
  jobService?: JobService;
  jobScheduler?: Scheduler;
  modelStore?: ModelStore;
}

export interface AppDeps {
  envManager: EnvManager;
  config: AppConfig;
  logger?: boolean;
  overrides?: AppOverrides;
}

export async function buildServer(deps: AppDeps): Promise<FastifyInstance> {
  const { envManager, config } = deps;
  envManager.ensureDirs();

  const app = Fastify({ logger: deps.logger ?? false, bodyLimit: 16 * 1024 * 1024 });
  await app.register(cookie, { secret: config.sessionSecret });
  await app.register(multipart, { limits: { fileSize: 200 * 1024 * 1024 } });

  app.get('/api/health', async () => ({ status: 'ok' }));

  // 共享会话库（跨环境）
  const sessions = sessionsRepo(envManager.getSessionsDb());

  // 按环境获取各类 repo 的工厂函数（按环境缓存，避免每次请求重建 prepared statements）
  const usersCache = new Map<Environment, UsersRepo>();
  const loginLogsCache = new Map<Environment, LoginLogsRepo>();
  const auditCache = new Map<Environment, AuditRepo>();
  const usersFor = (env: Environment): UsersRepo => {
    let r = usersCache.get(env);
    if (!r) {
      r = usersRepo(envManager.getEnvContext(env).db);
      usersCache.set(env, r);
    }
    return r;
  };
  const loginLogsFor = (env: Environment): LoginLogsRepo => {
    let r = loginLogsCache.get(env);
    if (!r) {
      r = loginLogsRepo(envManager.getEnvContext(env).db);
      loginLogsCache.set(env, r);
    }
    return r;
  };
  const auditFor = (env: Environment): AuditRepo => {
    let r = auditCache.get(env);
    if (!r) {
      r = auditRepo(envManager.getEnvContext(env).db, {
        onError: (err) => app.log.warn({ err }, '审计日志写入失败'),
      });
      auditCache.set(env, r);
    }
    return r;
  };

  // 注入测试用的服务覆盖（recorder / runService / jobService / modelStore）。
  // 路由通过 envManager.getEnvContext 取服务，故在此统一覆盖。
  const o = deps.overrides;
  if (o && (o.recorder || o.runService || o.jobService || o.modelStore)) {
    const originalGetEnvContext = envManager.getEnvContext.bind(envManager);
    envManager.getEnvContext = (env) => {
      const ctx = originalGetEnvContext(env);
      return {
        ...ctx,
        ...(o.recorder ? { recorder: o.recorder } : {}),
        ...(o.runService ? { runService: o.runService } : {}),
        ...(o.jobService ? { jobService: o.jobService } : {}),
        ...(o.modelStore ? { modelStore: o.modelStore } : {}),
      };
    };
  }

  const getEnv = (env: Environment) => envManager.getEnvContext(env);

  const scheduler =
    deps.overrides?.scheduler ??
    createScheduler({ onError: (err) => app.log.error({ err }, '调度触发失败') });
  const jobScheduler =
    deps.overrides?.jobScheduler ??
    createScheduler({ onError: (err) => app.log.error({ err }, 'Job 调度触发失败') });

  app.decorate('scheduler', scheduler);
  app.decorate('jobScheduler', jobScheduler);

  // 同步所有环境的工作流调度；触发时按前缀解析环境
  const syncWorkflowScheduler = (): void => {
    const entries: Array<{ id: string; expr: string; timezone: string }> = [];
    for (const env of ENVIRONMENTS) {
      const ctx = envManager.getEnvContext(env);
      const schedules = schedulesRepo(ctx.db);
      for (const s of schedules.listEnabled()) {
        entries.push({ id: `${env}:${s.id}`, expr: s.cron_expr, timezone: s.timezone });
      }
    }
    scheduler.sync(entries, (prefixedId) => {
      const [env, scheduleId] = prefixedId.split(':', 2) as [Environment, string];
      const ctx = envManager.getEnvContext(env);
      const row = schedulesRepo(ctx.db).findById(scheduleId);
      if (!row) return;
      getEnv(env).runService.trigger(row.workflow_id, { triggerType: 'schedule', scheduleId });
    });
  };
  syncWorkflowScheduler();

  // 同步所有环境的 Job 调度
  const syncJobScheduler = (): void => {
    const entries: Array<{ id: string; expr: string; timezone: string }> = [];
    for (const env of ENVIRONMENTS) {
      const ctx = envManager.getEnvContext(env);
      const jobs = jobsRepo(ctx.db);
      for (const j of jobs.listEnabledScheduled()) {
        if (j.cron_expr) entries.push({ id: `${env}:${j.id}`, expr: j.cron_expr, timezone: j.timezone });
      }
    }
    jobScheduler.sync(entries, (prefixedId) => {
      const [env, jobId] = prefixedId.split(':', 2) as [Environment, string];
      getEnv(env).jobService.trigger(jobId, { triggerType: 'schedule' });
    });
  };
  syncJobScheduler();

  authRoutes(app, {
    users: usersFor,
    sessions,
    loginLogs: loginLogsFor,
    audit: auditFor,
    getEnv,
    sessionTtlMs: config.sessionTtlMs,
  });
  userAdminRoutes(app, { envManager, users: usersFor, sessions, loginLogs: loginLogsFor, audit: auditFor });
  workflowRoutes(app, { envManager, users: usersFor, sessions, audit: auditFor });
  connectionRoutes(app, { envManager, users: usersFor, sessions, audit: auditFor });
  dashboardRoutes(app, { envManager, users: usersFor, sessions, audit: auditFor });
  embedRouteHandler(app, { envManager, users: usersFor, sessions, audit: auditFor });
  dataRoutes(app, { envManager, users: usersFor, sessions });
  modelRoutes(app, { envManager, users: usersFor, sessions, audit: auditFor });
  resourceRoutes(app, { envManager, users: usersFor, sessions, audit: auditFor });
  schemaRoutes(app, { envManager, users: usersFor, sessions });
  runRoutes(app, { envManager, users: usersFor, sessions, audit: auditFor });
  scheduleRoutes(app, { envManager, users: usersFor, sessions, resync: syncWorkflowScheduler });
  jobRoutes(app, {
    envManager,
    users: usersFor,
    sessions,
    resync: syncJobScheduler,
    audit: auditFor,
  });

  // settings / overview / audit / explore 用默认环境的 db（这些是系统级，不依赖用户环境）
  const defaultCtx = envManager.getEnvContext('DEV');
  const settings = settingsRepo(defaultCtx.db);
  settingsRoutes(app, { config, envManager, users: usersFor, sessions, settings });

  assistantRoutes(app, { envManager, users: usersFor, sessions, settings });
  lineageRoutes(app, { envManager, users: usersFor, sessions });
  dashboardAgentRoutes(app, { envManager, users: usersFor, sessions, settings, audit: auditFor });
  overviewRoutes(app, { envManager, users: usersFor, sessions });
  auditRoutes(app, { audit: auditFor, users: usersFor, sessions, envManager });
  exploreRoutes(app, { envManager, users: usersFor, sessions });
  notificationRoutes(app, { envManager, users: usersFor, sessions });

  return app;
}
