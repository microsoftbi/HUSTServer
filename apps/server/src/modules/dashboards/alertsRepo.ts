import type { Database } from 'better-sqlite3';
import { nanoid } from 'nanoid';

export type AlertOperator = 'gt' | 'gte' | 'lt' | 'lte' | 'eq';

export interface DashboardAlertRow {
  id: string;
  dashboard_id: string;
  widget_id: string;
  measure_key: string;
  operator: AlertOperator;
  threshold: number;
  enabled: number;
  last_triggered_at: number | null;
  created_at: number;
}

export interface DashboardAlertsRepo {
  list(dashboardId: string): DashboardAlertRow[];
  findById(id: string): DashboardAlertRow | null;
  add(input: {
    dashboardId: string;
    widgetId: string;
    measureKey: string;
    operator: AlertOperator;
    threshold: number;
  }): DashboardAlertRow;
  update(id: string, patch: { operator?: AlertOperator; threshold?: number; enabled?: boolean }): DashboardAlertRow | null;
  markTriggered(id: string): void;
  remove(id: string): boolean;
}

const OPS: AlertOperator[] = ['gt', 'gte', 'lt', 'lte', 'eq'];

export function dashboardAlertsRepo(db: Database): DashboardAlertsRepo {
  const byDashboard = db.prepare('SELECT * FROM dashboard_alerts WHERE dashboard_id = ? ORDER BY created_at');
  const byId = db.prepare('SELECT * FROM dashboard_alerts WHERE id = ?');
  const insert = db.prepare(
    'INSERT INTO dashboard_alerts (id, dashboard_id, widget_id, measure_key, operator, threshold, enabled, last_triggered_at, created_at) VALUES (?,?,?,?,?,?,1,?,?)',
  );
  const upd = db.prepare('UPDATE dashboard_alerts SET operator = ?, threshold = ?, enabled = ? WHERE id = ?');
  const triggered = db.prepare('UPDATE dashboard_alerts SET last_triggered_at = ? WHERE id = ?');
  const del = db.prepare('DELETE FROM dashboard_alerts WHERE id = ?');

  return {
    list: (dashboardId) => byDashboard.all(dashboardId) as DashboardAlertRow[],
    findById: (id) => (byId.get(id) as DashboardAlertRow | undefined) ?? null,
    add({ dashboardId, widgetId, measureKey, operator, threshold }) {
      if (!OPS.includes(operator)) throw new Error('invalid operator');
      const id = nanoid(12);
      insert.run(id, dashboardId, widgetId, measureKey, operator, threshold, null, Date.now());
      return byId.get(id) as DashboardAlertRow;
    },
    update(id, patch) {
      const cur = byId.get(id) as DashboardAlertRow | undefined;
      if (!cur) return null;
      const op = patch.operator ?? cur.operator;
      if (!OPS.includes(op)) throw new Error('invalid operator');
      const enabled = patch.enabled === undefined ? cur.enabled : patch.enabled ? 1 : 0;
      upd.run(op, patch.threshold ?? cur.threshold, enabled, id);
      return byId.get(id) as DashboardAlertRow;
    },
    markTriggered: (id) => triggered.run(Date.now(), id),
    remove: (id) => del.run(id).changes > 0,
  };
}
