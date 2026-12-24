export type PluginScope =
  'items:read' | 'items:create' | 'items:update' | 'items:renew' | 'items:delete' | 'briefing:read';
export type CatalogPlugin = {
  slug: string;
  name: string;
  description: string;
  version: string;
  mode: 'mock' | 'live' | 'unavailable';
  unavailableReason?: 'setup' | 'disabled';
  reconnect?: boolean;
  connected: boolean;
  liveAvailable: boolean;
  expiresAt: string | null;
};
export type PluginDetails = CatalogPlugin & {
  permissions: { scope: PluginScope; granted: boolean; available: boolean }[];
  tools: { tool: string; label: string; scope: PluginScope; write: boolean; available: boolean }[];
  categories: { id: number; name: string }[];
  masterItems: { id: number; mcId: number; name: string }[];
  pending: { id: string; tool: string; createdAt: string }[];
};
export type PluginItem = {
  version: string;
  reschedulable?: boolean;
  event?: { startDate: string; startTime?: string; allDay: boolean; timezone: string };
  id: string;
  name: string;
  category: string;
  expiryType: 'ONCE' | 'RECURRING' | 'NEVER';
  effectiveExpiryDate: string | null;
  renewalMode: 'MANUAL' | 'AUTOMATIC' | null;
  canRenew: boolean;
};
export type PluginActivity = {
  id: string;
  plugin: string;
  label: string;
  tool: string;
  mode: 'mock' | 'live';
  scope: PluginScope;
  mutation: boolean;
  state: 'pending' | 'running' | 'succeeded' | 'failed' | 'denied' | 'cancelled' | 'expired' | 'ambiguous';
  result?: {
    deleted?: boolean;
    categories?: { id: number; name: string }[];
    items: PluginItem[];
    total: number;
    hasMore: boolean;
    from?: string;
    to?: string;
  };
  categoryName?: string;
  change?: Record<string, string | number | number[] | NonNullable<PluginItem['event']>>;
  canConfirm: boolean;
  confirmUntil: string | null;
  createdAt: string;
  dataAvailable: boolean;
  code?: string | null;
};
export const pluginScopeTitle: Record<PluginScope, string> = {
  'items:read': 'Read reminders and expirations',
  'items:create': 'Create reminders and expirations',
  'items:update': 'Edit and reschedule items',
  'items:renew': 'Confirm renewals',
  'items:delete': 'Delete items',
  'briefing:read': 'Include in daily briefing',
};
export const pluginState: Record<PluginActivity['state'], string> = {
  pending: 'Needs confirmation',
  running: 'Checking action status',
  succeeded: 'Completed',
  failed: 'Action unavailable',
  denied: 'Permission required',
  cancelled: 'Cancelled',
  expired: 'Confirmation expired',
  ambiguous: 'Outcome unverified',
};
