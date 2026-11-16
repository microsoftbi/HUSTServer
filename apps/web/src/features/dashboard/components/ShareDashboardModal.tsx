import { useEffect, useState } from 'react';
import { api } from '../../../api.js';
import { Button } from '../../../components/ui/button.js';
import { Input } from '../../../components/ui/input.js';
import { Modal } from '../../../components/ui/modal.js';

interface Share {
  id: string;
  userId: string;
  username: string;
  permission: 'view' | 'edit';
}

interface Props {
  dashboardId: string;
  open: boolean;
  onClose: () => void;
}

export function ShareDashboardModal({ dashboardId, open, onClose }: Props) {
  const [items, setItems] = useState<Share[]>([]);
  const [userId, setUserId] = useState('');
  const [permission, setPermission] = useState<'view' | 'edit'>('view');
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!open) return;
    void (async () => {
      const res = await api.get<{ items: Share[] }>(`/api/dashboards/${dashboardId}/shares`);
      setItems(res.items);
    })();
  }, [open, dashboardId]);

  async function addShare() {
    if (!userId.trim()) return;
    setLoading(true);
    try {
      await api.post(`/api/dashboards/${dashboardId}/shares`, { body: { userId: userId.trim(), permission } });
      setUserId('');
      const res = await api.get<{ items: Share[] }>(`/api/dashboards/${dashboardId}/shares`);
      setItems(res.items);
    } finally {
      setLoading(false);
    }
  }

  async function changePerm(shareId: string, perm: 'view' | 'edit') {
    await api.put(`/api/dashboard-shares/${shareId}`, { body: { permission: perm } });
    setItems((prev) => prev.map((s) => (s.id === shareId ? { ...s, permission: perm } : s)));
  }

  async function remove(shareId: string) {
    await api.del(`/api/dashboard-shares/${shareId}`);
    setItems((prev) => prev.filter((s) => s.id !== shareId));
  }

  const selectCls = 'h-9 rounded-md border border-input bg-background px-2 text-sm';

  return (
    <Modal open={open} onClose={onClose} title="共享仪表板">
      <div className="space-y-4">
        <div className="flex gap-2">
          <Input
            placeholder="用户 ID"
            value={userId}
            onChange={(e) => setUserId(e.target.value)}
            className="flex-1"
          />
          <select
            className={selectCls}
            value={permission}
            onChange={(e) => setPermission(e.target.value as 'view' | 'edit')}
          >
            <option value="view">查看</option>
            <option value="edit">编辑</option>
          </select>
          <Button onClick={() => void addShare()} disabled={loading}>
            添加
          </Button>
        </div>
        <div className="max-h-64 space-y-1 overflow-auto">
          {items.length === 0 && <p className="text-sm text-muted-foreground">暂无共享用户</p>}
          {items.map((s) => (
            <div key={s.id} className="flex items-center gap-2 rounded-md border px-3 py-2">
              <span className="flex-1 text-sm">{s.username}</span>
              <select
                className={selectCls}
                value={s.permission}
                onChange={(e) => void changePerm(s.id, e.target.value as 'view' | 'edit')}
              >
                <option value="view">查看</option>
                <option value="edit">编辑</option>
              </select>
              <Button variant="ghost" size="sm" onClick={() => void remove(s.id)}>
                移除
              </Button>
            </div>
          ))}
        </div>
      </div>
    </Modal>
  );
}
