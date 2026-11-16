import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const repo = path.resolve(root, '../../..');
const runtimeDir = path.join(root, '.runtime');
const baseDir = path.join(runtimeDir, 'data');
const port = Number(process.env.UAT_PORT || 8790);

// 每轮全新数据目录（含 DEV/UAT/PRD 子目录与会话库），保证账号、资源、模型、仪表板从干净状态开始。
if (!process.env.UAT_KEEP_DATA) {
  fs.rmSync(baseDir, { recursive: true, force: true });
}

const env = {
  ...process.env,
  HUSTSERVER_HOST: '127.0.0.1',
  HUSTSERVER_PORT: String(port),
  HUSTSERVER_BASE_DIR: baseDir,
  HUSTSERVER_RESOURCE_DIR: path.join(baseDir, 'DEV', 'resources'),
  HUSTSERVER_WEB_DIR: path.join(repo, 'apps/web/dist'),
  SESSION_SECRET: 'hustserver-uat-session-secret-0123456789',
  ENCRYPTION_KEY: 'ab'.repeat(32),
  BOOTSTRAP_ADMIN_USER: 'admin',
  BOOTSTRAP_ADMIN_PASSWORD: 'Uat@123456',
  TZ: 'Asia/Shanghai',
  MAX_CONCURRENT_RUNS: '2',
  RUN_MAX_RETRIES: '1',
  LOG_RETENTION_DAYS: '90',
  DUCKDB_MEMORY_LIMIT: '2GB',
};

const entry = path.join(repo, 'apps/server/dist/index.js');
if (!fs.existsSync(entry)) {
  console.error(`缺少服务端产物：${entry}，请先在仓库根目录执行 pnpm build`);
  process.exit(1);
}

const child = spawn(process.execPath, [entry], { env, stdio: 'inherit' });
const stop = (signal) => {
  if (!child.killed) child.kill(signal);
};
process.on('SIGTERM', () => stop('SIGTERM'));
process.on('SIGINT', () => stop('SIGINT'));
child.on('exit', (code) => process.exit(code ?? 0));
