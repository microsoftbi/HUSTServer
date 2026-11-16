import sql from 'mssql';
import { buildMssqlConfig, type SqlServerConnection } from '@hustserver/engine';

export type QueryCell = string | number | boolean | null;

export interface QueryColumn {
  name: string;
  type: 'string' | 'number' | 'boolean' | 'date' | 'unknown';
}

export interface QueryResult {
  columns: QueryColumn[];
  rows: QueryCell[][];
  truncated: boolean;
  /** 查询返回的总行数（未截断时等于 rows.length） */
  totalRows?: number;
}

export interface TableInfo {
  schema: string;
  name: string;
  type: 'table' | 'view';
}

const DEFAULT_LIMIT = 1000;
const MAX_LIMIT = 10000;
/** 仪表板专用取数（mssql）统一超时，防止慢查询阻塞事件循环与连接池。 */
export const DEFAULT_SQL_TIMEOUT_MS = 15_000;

/** 拒绝 DDL/DML：仪表板取数接口只允许 SELECT 查询。
 *  - 先剥掉 SQL 注释与字符串字面量，再匹配关键字，避免「注释伪装」与字符串误报。
 *  - 只检查整段文本；多语句 `; DELETE ...` 也会命中。 */
const DANGEROUS_SQL_RE =
  /\b(INSERT|UPDATE|DELETE|MERGE|REPLACE|DROP|ALTER|CREATE|TRUNCATE|GRANT|REVOKE|BULK|BACKUP|RESTORE|DBCC)\b/i;

export function isReadOnlySql(sql: string): boolean {
  // 去掉字符串字面量和注释，避免把 SELECT 'DROP TABLE x' 误判
  const stripped = sql
    // 先去掉 /* ... */ 多行注释（非贪婪，支持嵌套引号后的连续注释）
    .replace(/\/\*[\s\S]*?\*\//g, '')
    // 去掉 -- 单行注释到行尾
    .replace(/--.*$/gm, '')
    // 去掉单引号字符串
    .replace(/'(?:[^']|'')*'/g, "''")
    // 去掉双引号标识符（SQL Server 不常用但保险）
    .replace(/"[^"]*"/g, '""')
    .trim();
  return !DANGEROUS_SQL_RE.test(stripped);
}

/** 按列的首个非空值推断类型（mssql 已返回强类型值；字符串仅识别日期）。 */
function inferColumnType(values: unknown[]): QueryColumn['type'] {
  for (const v of values) {
    if (v === null || v === undefined) continue;
    if (typeof v === 'number') return 'number';
    if (typeof v === 'boolean') return 'boolean';
    if (v instanceof Date) return 'date';
    if (typeof v === 'string') return Number.isNaN(Date.parse(v)) ? 'string' : 'date';
    return 'string';
  }
  return 'unknown';
}

export function toCell(v: unknown): QueryCell {
  if (v === null || v === undefined) return null;
  if (v instanceof Date) return v.toISOString();
  if (typeof v === 'number' || typeof v === 'boolean') return v;
  return String(v);
}

export async function runQuery(
  conn: SqlServerConnection,
  query: string,
  limit?: number,
  timeoutMs: number = DEFAULT_SQL_TIMEOUT_MS,
): Promise<QueryResult> {
  const cap = Math.min(Math.max(Number(limit) || DEFAULT_LIMIT, 1), MAX_LIMIT);
  const cfg = buildMssqlConfig(conn);
  const pool = new sql.ConnectionPool({ ...cfg, requestTimeout: timeoutMs });
  try {
    await pool.connect();
    const result = await pool.request().query(query);
    const recordset = (result.recordset ?? []) as Array<Record<string, unknown>>;
    const names = Object.keys(result.recordset?.columns ?? recordset[0] ?? {});
    return {
      columns: names.map((name) => ({ name, type: inferColumnType(recordset.map((r) => r[name])) })),
      rows: recordset.slice(0, cap).map((r) => names.map((n) => toCell(r[n]))),
      truncated: recordset.length > cap,
      totalRows: recordset.length,
    };
  } finally {
    await pool.close().catch(() => undefined);
  }
}

/** 列出连接所在库中的表与视图（供仪表板选择数据表）。 */
export async function listTables(
  conn: SqlServerConnection,
  timeoutMs: number = DEFAULT_SQL_TIMEOUT_MS,
): Promise<TableInfo[]> {
  const cfg = buildMssqlConfig(conn);
  const pool = new sql.ConnectionPool({ ...cfg, requestTimeout: timeoutMs });
  try {
    await pool.connect();
    const result = await pool.request().query(
      "SELECT TABLE_SCHEMA, TABLE_NAME, TABLE_TYPE FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_TYPE IN ('BASE TABLE', 'VIEW') ORDER BY TABLE_SCHEMA, TABLE_NAME",
    );
    const recordset = (result.recordset ?? []) as Array<Record<string, unknown>>;
    return recordset.map((r) => ({
      schema: String(r.TABLE_SCHEMA ?? ''),
      name: String(r.TABLE_NAME ?? ''),
      type: r.TABLE_TYPE === 'VIEW' ? 'view' : 'table',
    }));
  } finally {
    await pool.close().catch(() => undefined);
  }
}
