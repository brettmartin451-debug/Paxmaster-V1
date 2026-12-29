import type { ActiveView } from '../types/catalog';

export type NotificationKind = 'warning' | 'price' | 'label' | 'success' | 'info';

export interface AppNotification {
  id: string;
  type: NotificationKind;
  title: string;
  message: string;
  timestamp: string;
  read: boolean;
  actionView?: ActiveView;
  actionLabel?: string;
  cardId?: string;
  details?: string[];
}

const NOTIFICATIONS_STORAGE_KEY = 'cardpax_notifications_v1';
const MAX_NOTIFICATIONS = 60;

export function loadNotifications(): AppNotification[] {
  try {
    const raw = localStorage.getItem(NOTIFICATIONS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.slice(0, MAX_NOTIFICATIONS) as AppNotification[];
  } catch {
    return [];
  }
}

export function saveNotifications(items: AppNotification[]): void {
  try {
    localStorage.setItem(
      NOTIFICATIONS_STORAGE_KEY,
      JSON.stringify(items.slice(0, MAX_NOTIFICATIONS))
    );
  } catch {
    // Ignore quota errors
  }
}

export function createNotification(
  input: Omit<AppNotification, 'id' | 'timestamp' | 'read'>
): AppNotification {
  return {
    ...input,
    id: `notif_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    timestamp: new Date().toISOString(),
    read: false,
  };
}

export function formatNotificationTime(iso: string): string {
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return '';
  const diffSec = Math.floor((Date.now() - ts) / 1000);
  if (diffSec < 60) return 'Just now';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const d = new Date(ts);
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}
