import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type Database from 'better-sqlite3';
import { loadConfig, setBaseDataDir, type AppConfig } from '../src/config.js';
import { EnvManager } from '../src/envManager.js';

export interface TestEnv {
  envManager: EnvManager;
  config: AppConfig;
  /** DEV 环境的数据库（测试主要在 DEV 上操作）。 */
  db: Database.Database;
  cleanup: () => void;
}

/**
 * 创建一个隔离的测试环境：临时数据目录 + EnvManager。
 * 测试通过 env.db 直接操作 DEV 环境的数据库（建表/建用户），
 * 再把 env.envManager 传给 buildServer。
 */
export function createTestEnv(overrides: Record<string, string> = {}): TestEnv {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hustserver-test-'));
  setBaseDataDir(dir);
  const config = loadConfig({
    SESSION_SECRET: overrides.SESSION_SECRET ?? 'x'.repeat(32),
    ENCRYPTION_KEY: overrides.ENCRYPTION_KEY ?? 'a'.repeat(64),
    ...overrides,
  });
  const envManager = new EnvManager(config);
  envManager.ensureDirs();
  const db = envManager.getEnvContext('DEV').db;
  return {
    envManager,
    config,
    db,
    cleanup: () => {
      try { envManager.closeAll(); } catch { /* ignore */ }
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}
