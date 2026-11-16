import type { Database } from 'better-sqlite3';
import { nanoid } from 'nanoid';

export interface DashboardRow {
  id: string;
  owner_id: string | null;
  name: string;
  payload: string;
  folder_id: string | null;
  created_at: number;
  updated_at: number;
}

export interface DashboardsRepo {
  create(input: { ownerId: string; name: string; payload: string; folderId?: string | null }): DashboardRow;
  findById(id: string): DashboardRow | null;
  listAll(): DashboardRow[];
  listForFolder(folderId: string | null): DashboardRow[];
  update(id: string, patch: { name?: string; payload?: string; folderId?: string | null }): DashboardRow | null;
  remove(id: string): boolean;
}

export function dashboardsRepo(db: Database): DashboardsRepo {
  const insert = db.prepare(
    'INSERT INTO dashboards (id, owner_id, name, payload, folder_id, created_at, updated_at) VALUES (?,?,?,?,?,?,?)',
  );
  const byId = db.prepare('SELECT * FROM dashboards WHERE id = ?');
  const all = db.prepare('SELECT * FROM dashboards ORDER BY created_at DESC');
  const byFolder = db.prepare(
    'SELECT * FROM dashboards WHERE folder_id IS ? OR (folder_id IS NULL AND ? IS NULL) ORDER BY created_at DESC',
  );
  const del = db.prepare('DELETE FROM dashboards WHERE id = ?');
  const get = (id: string) => (byId.get(id) as DashboardRow | undefined) ?? null;

  return {
    create({ ownerId, name, payload, folderId = null }) {
      const now = Date.now();
      const id = nanoid(12);
      insert.run(id, ownerId, name, payload, folderId, now, now);
      return get(id)!;
    },
    findById: get,
    listAll: () => all.all() as DashboardRow[],
    listForFolder: (folderId) => byFolder.all(folderId, folderId) as DashboardRow[],
    update(id, patch) {
      const cur = get(id);
      if (!cur) return null;
      const folderId = patch.folderId === undefined ? cur.folder_id : patch.folderId;
      db.prepare('UPDATE dashboards SET name = ?, payload = ?, folder_id = ?, updated_at = ? WHERE id = ?')
        .run(patch.name ?? cur.name, patch.payload ?? cur.payload, folderId, Date.now(), id);
      return get(id);
    },
    remove: (id) => del.run(id).changes > 0,
  };
}

/** 仪表板共享权限 */
export type SharePermission = 'view' | 'edit';

export interface DashboardShareRow {
  id: string;
  dashboard_id: string;
  user_id: string;
  permission: SharePermission;
  created_at: number;
}

export interface DashboardSharesRepo {
  list(dashboardId: string): DashboardShareRow[];
  /** 返回用户对某仪表板的共享权限；未共享返回 null */
  getPermission(dashboardId: string, userId: string): SharePermission | null;
  add(dashboardId: string, userId: string, permission: SharePermission): DashboardShareRow;
  update(id: string, permission: SharePermission): DashboardShareRow | null;
  remove(id: string): boolean;
  /** 列出某用户可见的所有仪表板 id（owner 不在此列） */
  listVisibleDashboardIds(userId: string): string[];
}

export function dashboardSharesRepo(db: Database): DashboardSharesRepo {
  const byDashboard = db.prepare('SELECT * FROM dashboard_shares WHERE dashboard_id = ? ORDER BY created_at');
  const perm = db.prepare(
    'SELECT permission FROM dashboard_shares WHERE dashboard_id = ? AND user_id = ?',
  );
  const byUser = db.prepare('SELECT dashboard_id FROM dashboard_shares WHERE user_id = ?');
  const insert = db.prepare(
    'INSERT INTO dashboard_shares (id, dashboard_id, user_id, permission, created_at) VALUES (?,?,?,?,?)',
  );
  const upd = db.prepare('UPDATE dashboard_shares SET permission = ? WHERE id = ?');
  const del = db.prepare('DELETE FROM dashboard_shares WHERE id = ?');

  return {
    list: (dashboardId) => byDashboard.all(dashboardId) as DashboardShareRow[],
    getPermission(dashboardId, userId) {
      const row = perm.get(dashboardId, userId) as { permission: SharePermission } | undefined;
      return row?.permission ?? null;
    },
    add(dashboardId, userId, permission) {
      const id = nanoid(12);
      insert.run(id, dashboardId, userId, permission, Date.now());
      return db.prepare('SELECT * FROM dashboard_shares WHERE id = ?').get(id) as DashboardShareRow;
    },
    update(id, permission) {
      upd.run(permission, id);
      return db.prepare('SELECT * FROM dashboard_shares WHERE id = ?').get(id) as DashboardShareRow | undefined ?? null;
    },
    remove: (id) => del.run(id).changes > 0,
    listVisibleDashboardIds: (userId) =>
      (byUser.all(userId) as Array<{ dashboard_id: string }>).map((r) => r.dashboard_id),
  };
}

/* ----------------------------- 版本历史 ----------------------------- */

export interface DashboardVersionRow {
  id: string;
  dashboard_id: string;
  payload: string;
  created_by: string | null;
  note: string | null;
  created_at: number;
}

export interface DashboardVersionsRepo {
  add(dashboardId: string, payload: string, createdBy: string, note?: string | null): DashboardVersionRow;
  list(dashboardId: string): DashboardVersionRow[];
  findById(id: string): DashboardVersionRow | null;
}

export function dashboardVersionsRepo(db: Database): DashboardVersionsRepo {
  const insert = db.prepare(
    'INSERT INTO dashboard_versions (id, dashboard_id, payload, created_by, note, created_at) VALUES (?,?,?,?,?,?)',
  );
  const list = db.prepare('SELECT * FROM dashboard_versions WHERE dashboard_id = ? ORDER BY created_at DESC');
  const byId = db.prepare('SELECT * FROM dashboard_versions WHERE id = ?');
  // 单仪表板最多保留 50 个版本，删除最旧的
  const prune = db.prepare(`
    DELETE FROM dashboard_versions WHERE id IN (
      SELECT id FROM dashboard_versions WHERE dashboard_id = ?
      ORDER BY created_at DESC LIMIT -1 OFFSET 50
    )
  `);

  return {
    add(dashboardId, payload, createdBy, note = null) {
      const id = nanoid(12);
      insert.run(id, dashboardId, payload, createdBy, note, Date.now());
      prune.run(dashboardId);
      return byId.get(id) as DashboardVersionRow;
    },
    list: (dashboardId) => list.all(dashboardId) as DashboardVersionRow[],
    findById: (id) => (byId.get(id) as DashboardVersionRow | undefined) ?? null,
  };
}
