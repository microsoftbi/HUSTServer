import type { Database } from 'better-sqlite3';
import { nanoid } from 'nanoid';

export interface DashboardSubscriptionRow {
  id: string;
  dashboard_id: string;
  user_id: string;
  cron_expr: string;
  format: string;
  enabled: number;
  created_at: number;
}

export interface DashboardSubscriptionsRepo {
  list(dashboardId: string): DashboardSubscriptionRow[];
  listEnabled(): DashboardSubscriptionRow[];
  findById(id: string): DashboardSubscriptionRow | null;
  add(input: { dashboardId: string; userId: string; cronExpr: string; format?: string }): DashboardSubscriptionRow;
  update(id: string, patch: { cronExpr?: string; format?: string; enabled?: boolean }): DashboardSubscriptionRow | null;
  remove(id: string): boolean;
}

export function dashboardSubscriptionsRepo(db: Database): DashboardSubscriptionsRepo {
  const byDashboard = db.prepare('SELECT * FROM dashboard_subscriptions WHERE dashboard_id = ? ORDER BY created_at');
  const enabled = db.prepare('SELECT * FROM dashboard_subscriptions WHERE enabled = 1');
  const byId = db.prepare('SELECT * FROM dashboard_subscriptions WHERE id = ?');
  const insert = db.prepare(
    'INSERT INTO dashboard_subscriptions (id, dashboard_id, user_id, cron_expr, format, enabled, created_at) VALUES (?,?,?,?,?,1,?)',
  );
  const upd = db.prepare(
    'UPDATE dashboard_subscriptions SET cron_expr = ?, format = ?, enabled = ? WHERE id = ?',
  );
  const del = db.prepare('DELETE FROM dashboard_subscriptions WHERE id = ?');

  return {
    list: (dashboardId) => byDashboard.all(dashboardId) as DashboardSubscriptionRow[],
    listEnabled: () => enabled.all() as DashboardSubscriptionRow[],
    findById: (id) => (byId.get(id) as DashboardSubscriptionRow | undefined) ?? null,
    add({ dashboardId, userId, cronExpr, format = 'png' }) {
      const id = nanoid(12);
      insert.run(id, dashboardId, userId, cronExpr, format, Date.now());
      return byId.get(id) as DashboardSubscriptionRow;
    },
    update(id, patch) {
      const cur = byId.get(id) as DashboardSubscriptionRow | undefined;
      if (!cur) return null;
      const enabled = patch.enabled === undefined ? cur.enabled : patch.enabled ? 1 : 0;
      upd.run(patch.cronExpr ?? cur.cron_expr, patch.format ?? cur.format, enabled, id);
      return byId.get(id) as DashboardSubscriptionRow;
    },
    remove: (id) => del.run(id).changes > 0,
  };
}
