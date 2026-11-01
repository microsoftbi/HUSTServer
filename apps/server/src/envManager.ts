import type { Database } from 'better-sqlite3';
import type { ModelWriteHook } from '@hustserver/engine';
import { openDatabase } from './db/index.js';
import { migrate } from './db/migrate.js';
import { createRecorder, type Recorder } from './modules/runs/recorder.js';
import { createRunService, type RunService } from './modules/runs/service.js';
import { createJobService, type JobService } from './modules/jobs/service.js';
import { createModelStore, type ModelStore } from './modules/models/service.js';
import { dataModelsRepo } from './modules/models/repo.js';
import {
  ensureAllEnvDirs,
  envConfig,
  sessionsDbFile,
  type AppConfig,
  type Environment,
} from './config.js';

/** 单个环境的完整运行上下文。 */
export interface EnvContext {
  environment: Environment;
  db: Database;
  config: AppConfig;
  modelStore: ModelStore;
  runService: RunService;
  jobService: JobService;
  recorder: Recorder;
}

interface EnvEntry {
  db: Database;
  config: AppConfig;
  modelStore: ModelStore;
  recorder: Recorder;
  runService: RunService;
  jobService: JobService;
}

export class EnvManager {
  private readonly base: AppConfig;
  private readonly entries = new Map<Environment, EnvEntry>();
  private sessionsDb: Database | null = null;

  constructor(base: AppConfig) {
    this.base = base;
  }

  /** 共享会话库（跨环境，避免切换环境后会话失效）。 */
  getSessionsDb(): Database {
    if (!this.sessionsDb) {
      this.sessionsDb = openDatabase(sessionsDbFile());
      this.initSessionsSchema(this.sessionsDb);
    }
    return this.sessionsDb;
  }

  private initSessionsSchema(db: Database): void {
    // 会话库使用 DELETE 模式：频繁小写入+跨请求读，避免 WAL 自动 checkpoint 引发的原生崩溃。
    db.pragma('journal_mode = DELETE');
    db.pragma('foreign_keys = OFF');
    db.exec(`
      CREATE TABLE IF NOT EXISTS sessions (
        token       TEXT PRIMARY KEY,
        user_id     TEXT NOT NULL,
        environment TEXT NOT NULL,
        created_at  INTEGER NOT NULL,
        expires_at  INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions(expires_at);
    `);
  }

  /** 惰性获取某个环境的上下文；首次访问时打开 DB、迁移、创建服务。 */
  getEnvContext(env: Environment): EnvContext {
    let entry = this.entries.get(env);
    if (!entry) {
      entry = this.createEntry(env);
      this.entries.set(env, entry);
    }
    return { environment: env, ...entry };
  }

  private createEntry(env: Environment): EnvEntry {
    const config = envConfig(env, this.base);
    const db = openDatabase(config.dbFile);
    migrate(db);

    const modelStore = createModelStore({ db, config });
    const recorder = createRecorder(db);

    const writeModel: ModelWriteHook = async ({ modelName, onDuplicate, parquetPath }) => {
      const existed = dataModelsRepo(db).findByName(modelName) !== null;
      if (existed && onDuplicate === 'error') {
        throw new Error(`数据模型「${modelName}」已存在，按配置终止运行`);
      }
      const result = await modelStore.importParquet({ modelName, parquetPath, sourceRef: { parquetPath } });
      return { rowCount: result.rowCount, replaced: existed };
    };

    const runService = createRunService({ db, config, recorder, writeModel });
    const jobService = createJobService({ db, config, runService, modelStore });

    return { db, config, modelStore, recorder, runService, jobService };
  }

  /** 确保根目录与各环境子目录存在。 */
  ensureDirs(): void {
    ensureAllEnvDirs();
  }

  /** 优雅关闭所有环境的连接。 */
  closeAll(): void {
    for (const entry of this.entries.values()) {
      try { entry.modelStore.close(); } catch { /* ignore */ }
      try { entry.db.close(); } catch { /* ignore */ }
    }
    this.entries.clear();
    if (this.sessionsDb) {
      try { this.sessionsDb.close(); } catch { /* ignore */ }
      this.sessionsDb = null;
    }
  }
}
