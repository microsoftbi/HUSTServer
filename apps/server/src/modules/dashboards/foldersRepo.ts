import type { Database } from 'better-sqlite3';
import { nanoid } from 'nanoid';

export interface DashboardFolderRow {
  id: string;
  owner_id: string;
  name: string;
  parent_id: string | null;
  created_at: number;
}

export interface DashboardFoldersRepo {
  list(ownerId: string): DashboardFolderRow[];
  findById(id: string): DashboardFolderRow | null;
  add(input: { ownerId: string; name: string; parentId?: string | null }): DashboardFolderRow;
  update(id: string, patch: { name?: string; parentId?: string | null }): DashboardFolderRow | null;
  remove(id: string): boolean;
}

export function dashboardFoldersRepo(db: Database): DashboardFoldersRepo {
  const byOwner = db.prepare('SELECT * FROM dashboard_folders WHERE owner_id = ? ORDER BY name');
  const byId = db.prepare('SELECT * FROM dashboard_folders WHERE id = ?');
  const insert = db.prepare(
    'INSERT INTO dashboard_folders (id, owner_id, name, parent_id, created_at) VALUES (?,?,?,?,?)',
  );
  const upd = db.prepare('UPDATE dashboard_folders SET name = ?, parent_id = ? WHERE id = ?');
  const del = db.prepare('DELETE FROM dashboard_folders WHERE id = ?');

  return {
    list: (ownerId) => byOwner.all(ownerId) as DashboardFolderRow[],
    findById: (id) => (byId.get(id) as DashboardFolderRow | undefined) ?? null,
    add({ ownerId, name, parentId = null }) {
      const id = nanoid(12);
      insert.run(id, ownerId, name, parentId, Date.now());
      return byId.get(id) as DashboardFolderRow;
    },
    update(id, patch) {
      const cur = byId.get(id) as DashboardFolderRow | undefined;
      if (!cur) return null;
      const parentId = patch.parentId === undefined ? cur.parent_id : patch.parentId;
      upd.run(patch.name ?? cur.name, parentId, id);
      return byId.get(id) as DashboardFolderRow;
    },
    remove: (id) => del.run(id).changes > 0,
  };
}
