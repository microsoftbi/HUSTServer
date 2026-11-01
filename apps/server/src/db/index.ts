import Database from 'better-sqlite3';

export function openDatabase(file: string): Database.Database {
  const db = new Database(file);
  // DELETE 模式：避免 WAL 自动 checkpoint 引发的原生崩溃；
  // 单连接写入为主，DELETE 模式性能足够且更稳定。
  db.pragma('journal_mode = DELETE');
  db.pragma('foreign_keys = ON');
  // 遇到锁时最多等待 5 秒，避免 SQLITE_BUSY 直接报错
  db.pragma('busy_timeout = 5000');
  return db;
}

export type { Database };
