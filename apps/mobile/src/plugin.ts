export type PluginScope = 'items:read' | 'items:create' | 'items:update' | 'items:renew' | 'briefing:read';
export type CatalogPlugin = { slug: string; name: string; description: string; version: string;
  mode: 'mock' | 'live' | 'unavailable'; connected: boolean; liveAvailable: boolean; expiresAt: string | null;
  connectionState: 'connected' | 'disconnected' | 'pending' | 'expired'; needsDisconnect: boolean };
export type PluginDetails = CatalogPlugin & {
  permissions: { scope: PluginScope; granted: boolean; available: boolean }[];
  tools: { tool: string; label: string; scope: PluginScope; write: boolean; available: boolean }[];
  categories: { id: number; name: string }[];
  masterItems: { id: number; mcId: number; name: string }[];
  pending: { id: string; tool: string; createdAt: string }[];
};
export type PluginItem = { id: string; name: string; category: string; expiryType: 'ONCE' | 'RECURRING' | 'NEVER' | null;
  event?: { date: string | null; startsAt: string | null; timezone: string; allDay: boolean; status: 'UPCOMING' | 'ONGOING' | 'ENDED' };
  effectiveExpiryDate: string | null; renewalMode: 'MANUAL' | 'AUTOMATIC' | null; canRenew: boolean };
export type PluginActivity = {
  id: string; plugin: string; label: string; tool: string; mode: 'mock' | 'live'; scope: PluginScope; mutation: boolean;
  state: 'pending' | 'running' | 'succeeded' | 'failed' | 'denied' | 'cancelled' | 'expired' | 'ambiguous';
  result?: { items: PluginItem[]; total: number; hasMore: boolean; from?: string; to?: string };
  change?: Record<string, string | number>; canConfirm: boolean; confirmUntil: string | null;
  createdAt: string; dataAvailable: boolean; code?: string | null;
};
export const pluginScopeTitle: Record<PluginScope, string> = {
  'items:read': 'Read Lapse items', 'items:create': 'Create mock items', 'items:update': 'Edit mock items',
  'items:renew': 'Confirm mock renewals', 'briefing:read': 'Include Lapse items in briefings',
};
export const pluginState: Record<PluginActivity['state'], string> = {
  pending: 'Needs confirmation', running: 'Checking action status', succeeded: 'Verified in mock Lapse',
  failed: 'Action unavailable', denied: 'Permission required', cancelled: 'Cancelled',
  expired: 'Confirmation expired', ambiguous: 'Outcome unverified',
};
