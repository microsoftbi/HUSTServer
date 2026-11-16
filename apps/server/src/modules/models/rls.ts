import type { Database } from 'better-sqlite3';
import { nanoid } from 'nanoid';

export type RlsOperator = 'eq' | 'neq' | 'in' | 'contains';
export type RlsValueSource = 'user_profile' | 'fixed';

export interface ModelRlsRuleRow {
  id: string;
  model_name: string;
  field: string;
  operator: RlsOperator;
  value_source: RlsValueSource;
  value: string | null;
  enabled: number;
  created_at: number;
}

export interface ModelRlsRepo {
  list(modelName: string): ModelRlsRuleRow[];
  listEnabled(modelName: string): ModelRlsRuleRow[];
  add(input: {
    modelName: string;
    field: string;
    operator: RlsOperator;
    valueSource: RlsValueSource;
    value?: string;
  }): ModelRlsRuleRow;
  update(id: string, patch: { field?: string; operator?: RlsOperator; valueSource?: RlsValueSource; value?: string; enabled?: boolean }): ModelRlsRuleRow | null;
  remove(id: string): boolean;
}

const OPS: RlsOperator[] = ['eq', 'neq', 'in', 'contains'];

export function modelRlsRepo(db: Database): ModelRlsRepo {
  const byModel = db.prepare('SELECT * FROM model_rls_rules WHERE model_name = ? ORDER BY created_at');
  const enabled = db.prepare('SELECT * FROM model_rls_rules WHERE model_name = ? AND enabled = 1 ORDER BY created_at');
  const byId = db.prepare('SELECT * FROM model_rls_rules WHERE id = ?');
  const insert = db.prepare(
    'INSERT INTO model_rls_rules (id, model_name, field, operator, value_source, value, enabled, created_at) VALUES (?,?,?,?,?,?,1,?)',
  );
  const upd = db.prepare(
    'UPDATE model_rls_rules SET field = ?, operator = ?, value_source = ?, value = ?, enabled = ? WHERE id = ?',
  );
  const del = db.prepare('DELETE FROM model_rls_rules WHERE id = ?');

  return {
    list: (modelName) => byModel.all(modelName) as ModelRlsRuleRow[],
    listEnabled: (modelName) => enabled.all(modelName) as ModelRlsRuleRow[],
    add({ modelName, field, operator, valueSource, value = null }) {
      if (!OPS.includes(operator)) throw new Error('invalid operator');
      const id = nanoid(12);
      insert.run(id, modelName, field, operator, valueSource, value, Date.now());
      return byId.get(id) as ModelRlsRuleRow;
    },
    update(id, patch) {
      const cur = byId.get(id) as ModelRlsRuleRow | undefined;
      if (!cur) return null;
      const op = patch.operator ?? cur.operator;
      if (!OPS.includes(op)) throw new Error('invalid operator');
      const enabled = patch.enabled === undefined ? cur.enabled : patch.enabled ? 1 : 0;
      upd.run(
        patch.field ?? cur.field,
        op,
        patch.valueSource ?? cur.value_source,
        patch.value === undefined ? cur.value : patch.value,
        enabled,
        id,
      );
      return byId.get(id) as ModelRlsRuleRow;
    },
    remove: (id) => del.run(id).changes > 0,
  };
}

/**
 * 根据 RLS 规则与用户 profile 生成 WHERE 条件片段（不包含 WHERE 关键字）。
 * value_source=user_profile 时从 profile JSON 中读取对应 key 的值。
 */
export function buildRlsWhere(
  rules: ModelRlsRuleRow[],
  profile: Record<string, unknown> | null,
): { sql: string; values: unknown[] } | null {
  const active = rules.filter((r) => r.enabled);
  if (active.length === 0) return null;
  const parts: string[] = [];
  const values: unknown[] = [];
  for (const r of active) {
    let val: unknown = r.value;
    if (r.value_source === 'user_profile') {
      val = profile?.[r.value ?? ''] ?? null;
      if (val === null || val === undefined) {
        // 用户无此属性 → 不返回任何行（强制 0=1）
        parts.push('1=0');
        continue;
      }
    }
    const field = `"${r.field.replace(/"/g, '""')}"`;
    switch (r.operator) {
      case 'eq':
        parts.push(`${field} = ?`);
        values.push(val);
        break;
      case 'neq':
        parts.push(`${field} <> ?`);
        values.push(val);
        break;
      case 'in': {
        const arr = Array.isArray(val) ? val : String(val).split(',');
        parts.push(`${field} IN (${arr.map(() => '?').join(', ')})`);
        values.push(...arr);
        break;
      }
      case 'contains':
        parts.push(`${field} LIKE ?`);
        values.push(`%${val}%`);
        break;
    }
  }
  return { sql: parts.join(' AND '), values };
}
