import { randomBytes } from 'node:crypto';
import type { Database } from 'better-sqlite3';
import type { Environment } from '../../config.js';

export interface SessionRow {
  token: string;
  user_id: string;
  environment: Environment;
  created_at: number;
  expires_at: number;
}

export interface SessionsRepo {
  create(userId: string, ttlMs: number, environment: Environment): SessionRow;
  findValid(token: string, now?: number): SessionRow | null;
  remove(token: string): void;
  removeByUser(userId: string): void;
  purgeExpired(now?: number): number;
}

export function sessionsRepo(db: Database): SessionsRepo {
  const insert = db.prepare(
    'INSERT INTO sessions (token, user_id, environment, created_at, expires_at) VALUES (?,?,?,?,?)',
  );
  const get = db.prepare('SELECT * FROM sessions WHERE token = ?');
  const del = db.prepare('DELETE FROM sessions WHERE token = ?');
  const delByUser = db.prepare('DELETE FROM sessions WHERE user_id = ?');
  const purge = db.prepare('DELETE FROM sessions WHERE expires_at <= ?');

  return {
    create(userId, ttlMs, environment) {
      const now = Date.now();
      const token = randomBytes(32).toString('hex');
      insert.run(token, userId, environment, now, now + ttlMs);
      return { token, user_id: userId, environment, created_at: now, expires_at: now + ttlMs };
    },
    findValid(token, now = Date.now()) {
      const row = get.get(token) as SessionRow | undefined;
      if (!row) return null;
      if (row.expires_at <= now) {
        del.run(token);
        return null;
      }
      return row;
    },
    remove: (token) => {
      del.run(token);
    },
    removeByUser: (userId) => {
      delByUser.run(userId);
    },
    purgeExpired: (now = Date.now()) => purge.run(now).changes,
  };
}
