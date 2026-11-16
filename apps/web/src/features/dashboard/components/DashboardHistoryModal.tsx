import { useEffect, useState } from 'react';
import { api } from '../../../api.js';
import { Button } from '../../../components/ui/button.js';
import { Modal } from '../../../components/ui/modal.js';

interface VersionItem {
  id: string;
  createdBy: string | null;
  note: string | null;
  createdAt: number;
}

interface Props {
  dashboardId: string;
  open: boolean;
  onClose: () => void;
}

export function DashboardHistoryModal({ dashboardId, open, onClose }: Props) {
  const [items, setItems] = useState<VersionItem[]>([]);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!open) return;
    void (async () => {
      const res = await api.get<{ items: VersionItem[] }>(`/api/dashboards/${dashboardId}/versions`);
      setItems(res.items);
    })();
  }, [open, dashboardId]);

  async function rollback(versionId: string) {
    if (!window.confirm('确认回滚到该版本？当前未保存更改将丢失。')) return;
    setLoading(true);
    try {
      await api.post(`/api/dashboards/${dashboardId}/versions/${versionId}/rollback`);
      window.location.reload();
    } finally {
      setLoading(false);
    }
  }

  return (
    <Modal open={open} onClose={onClose} title="历史版本">
      <div className="max-h-96 space-y-1 overflow-auto">
        {items.length === 0 && <p className="text-sm text-muted-foreground">暂无历史版本</p>}
        {items.map((v, i) => (
          <div key={v.id} className="flex items-center gap-3 rounded-md border px-3 py-2">
            <div className="flex-1">
              <div className="text-sm font-medium">
                {i === 0 ? '当前版本' : `版本 ${items.length - i}`}
                {v.note ? ` · ${v.note}` : ''}
              </div>
              <div className="text-xs text-muted-foreground">
                {new Date(v.createdAt).toLocaleString()}
                {v.createdBy ? ` · ${v.createdBy}` : ''}
              </div>
            </div>
            {i !== 0 && (
              <Button size="sm" variant="outline" disabled={loading} onClick={() => void rollback(v.id)}>
                回滚
              </Button>
            )}
          </div>
        ))}
      </div>
    </Modal>
  );
}
