import type { Database } from 'better-sqlite3';
import { nanoid } from 'nanoid';

export type NotificationType = 'subscription' | 'alert' | 'system';

export interface NotificationRow {
  id: string;
  user_id: string;
  type: NotificationType;
  title: string;
  content: string | null;
  read: number;
  created_at: number;
}

export interface NotificationsRepo {
  create(input: { userId: string; type: NotificationType; title: string; content?: string }): NotificationRow;
  list(userId: string, limit?: number): NotificationRow[];
  countUnread(userId: string): number;
  markRead(id: string): boolean;
  markAllRead(userId: string): void;
  remove(id: string): boolean;
}

export function notificationsRepo(db: Database): NotificationsRepo {
  const insert = db.prepare(
    'INSERT INTO notifications (id, user_id, type, title, content, read, created_at) VALUES (?,?,?,?,?,0,?)',
  );
  const list = db.prepare('SELECT * FROM notifications WHERE user_id = ? ORDER BY created_at DESC LIMIT ?');
  const unreadCount = db.prepare('SELECT COUNT(*) as c FROM notifications WHERE user_id = ? AND read = 0');
  const markRead = db.prepare('UPDATE notifications SET read = 1 WHERE id = ?');
  const markAll = db.prepare('UPDATE notifications SET read = 1 WHERE user_id = ?');
  const del = db.prepare('DELETE FROM notifications WHERE id = ?');

  return {
    create({ userId, type, title, content = null }) {
      const id = nanoid(12);
      insert.run(id, userId, type, title, content, Date.now());
      return db.prepare('SELECT * FROM notifications WHERE id = ?').get(id) as NotificationRow;
    },
    list: (userId, limit = 50) => list.all(userId, limit) as NotificationRow[],
    countUnread: (userId) => (unreadCount.get(userId) as { c: number }).c,
    markRead: (id) => markRead.run(id).changes > 0,
    markAllRead: (userId) => { markAll.run(userId); },
    remove: (id) => del.run(id).changes > 0,
  };
}
