import type Database from 'better-sqlite3';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildServer } from '../src/server.js';
import { hashPassword } from '../src/modules/auth/password.js';
import { usersRepo } from '../src/modules/users/repo.js';
import { createTestEnv } from './helper.js';

let app: FastifyInstance;
let db: Database.Database;
let env: ReturnType<typeof createTestEnv>;

beforeEach(async () => {
  env = createTestEnv();
  db = env.db;
  await usersRepo(db).create({ username: 'admin', passwordHash: await hashPassword('admin123'), roles: ['admin'] });
  await usersRepo(db).create({ username: 'alice', passwordHash: await hashPassword('alice123'), roles: ['workflow_author'] });
  app = await buildServer({ envManager: env.envManager, config: env.config, logger: false });
  await app.ready();
});

afterEach(() => {
  env.cleanup();
});

describe('auth routes', () => {
  it('正确凭据可登录并拿到 Cookie', async () => {
    const res = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'alice', password: 'alice123', environment: 'DEV' } });
    expect(res.statusCode).toBe(200);
    expect(res.json().roles).toEqual(['workflow_author']);
    expect(res.headers['set-cookie']).toContain('hs_session=');
  });

  it('错误密码返回 401', async () => {
    const res = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'alice', password: 'bad', environment: 'DEV' } });
    expect(res.statusCode).toBe(401);
  });

  it('禁用账号无法登录', async () => {
    const users = usersRepo(db);
    users.update(users.findByUsername('alice')!.id, { status: 'disabled' });
    const res = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'alice', password: 'alice123', environment: 'DEV' } });
    expect(res.statusCode).toBe(401);
  });

  it('/me 需登录，登出后失效', async () => {
    const login = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'alice', password: 'alice123', environment: 'DEV' } });
    const cookie = login.headers['set-cookie']!.toString().split(';')[0];
    const me = await app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie } });
    expect(me.json().username).toBe('alice');
    await app.inject({ method: 'POST', url: '/api/auth/logout', headers: { cookie } });
    const after = await app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie } });
    expect(after.statusCode).toBe(401);
  });

  it('未登录访问 /me 返回 401', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/auth/me' });
    expect(res.statusCode).toBe(401);
  });
});
