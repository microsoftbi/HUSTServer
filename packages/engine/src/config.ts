import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';

/** 运行期数据目录：SQLite、spill、上传文件都落在这里（与 apps/server 共用同一数据目录）。 */
let _dataDir = process.env.HUSTSERVER_DATA_DIR || path.join(os.homedir(), 'hustserver');

/** 在运行时切换数据目录（多环境支持），同步更新所有派生路径。 */
export function setAppDataDir(dir: string): void {
  _dataDir = dir;
  APP_DATA_DIR = dir;
  SPILL_DIR = path.join(dir, 'spill');
  UPLOAD_DIR = path.join(dir, 'uploads');
  OUTPUT_DIR = path.join(dir, 'outputs');
  DB_FILE = path.join(dir, 'metadata.sqlite');
}

export let APP_DATA_DIR = _dataDir;
export let SPILL_DIR = path.join(_dataDir, 'spill');
export let UPLOAD_DIR = path.join(_dataDir, 'uploads');
export let OUTPUT_DIR = path.join(_dataDir, 'outputs');
export let DB_FILE = path.join(_dataDir, 'metadata.sqlite');
export const HOST = process.env.HUSTSERVER_HOST || '127.0.0.1';
export const PORT = Number(process.env.HUSTSERVER_PORT || 8787);
/** 预览默认返回行数上限 */
export const PREVIEW_DEFAULT_LIMIT = 10000;
export const PREVIEW_MAX_LIMIT = 10000;
/** 运行上下文保留时长（毫秒），用于运行后查看阶段缓存 */
export const RUN_TTL_MS = 30 * 60 * 1000;
/** DuckDB 内存上限，超出后自动 spill 到 SPILL_DIR 的 Parquet */
export const DUCKDB_MEMORY_LIMIT = process.env.DUCKDB_MEMORY_LIMIT || '2GB';
export function ensureDirs(): void {
  for (const dir of [APP_DATA_DIR, SPILL_DIR, UPLOAD_DIR, OUTPUT_DIR]) {
    fs.mkdirSync(dir, { recursive: true });
  }
}
