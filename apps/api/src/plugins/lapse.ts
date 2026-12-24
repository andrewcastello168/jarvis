import { randomUUID } from 'node:crypto';
import type { Knex } from 'knex';
import { ApiError } from '../http.js';
import { daysAfter, localTime } from '../proactive/time.js';
import { mockCategories, mockMaster, type Arguments, type Call, type Connection, type PluginAdapter, type Result } from './contracts.js';

type Schedule = {
  name: string; category: number; expiryType: 'ONCE' | 'NEVER' | 'RECURRING'; expiryDate: string | null;
  renewalMode: 'AUTOMATIC' | 'MANUAL' | null; renewedThrough: string | null; version: string;
  recurrenceYears: number; recurrenceMonths: number; recurrenceDays: number;
};
type Row = { id: string; user_id: string; connection_id: string; item: Schedule };
const missing = () => new ApiError(404, 'PLUGIN_ITEM', 'This mock item or category is unavailable.');
const zoneDay = (now: Date, zone: string) => localTime(now, zone).day;
const categoryName = (id: number) => {
  const found = mockCategories.find(category => category.id === id);
  if (!found) throw missing();
  return found.name;
};

export function nextMonth(today: string) {
  const from = new Date(today.slice(0, 7) + '-01T00:00:00Z');
  from.setUTCMonth(from.getUTCMonth() + 1);
  const to = new Date(from);
  to.setUTCMonth(to.getUTCMonth() + 1, 0);
  return { from: from.toISOString().slice(0, 10), to: to.toISOString().slice(0, 10) };
}

function recurrenceAt(item: Schedule, index: number) {
  const date = new Date(item.expiryDate! + 'T00:00:00Z');
  const anchor = date.getUTCDate();
  date.setUTCMonth(date.getUTCMonth() + index * (item.recurrenceYears * 12 + item.recurrenceMonths), 1);
  const end = new Date(date);
  end.setUTCMonth(end.getUTCMonth() + 1, 0);
  date.setUTCDate(Math.min(anchor, end.getUTCDate()) + index * item.recurrenceDays);
  return date.getUTCFullYear() <= 9999 ? date.toISOString().slice(0, 10) : null;
}

function effective(item: Schedule, from: string) {
  if (item.expiryType !== 'RECURRING' || item.renewalMode === 'MANUAL') return item.renewedThrough ?? item.expiryDate;
  if (!item.expiryDate || item.expiryDate >= from) return item.expiryDate;
  const meets = (index: number) => (recurrenceAt(item, index) ?? '9999-99-99') >= from;
  let high = 1;
  while (high < 4_000_000 && !meets(high)) high *= 2;
  let low = 0;
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    if (meets(mid)) high = mid;
    else low = mid + 1;
  }
  return recurrenceAt(item, low);
}

function report(row: Pick<Row, 'id' | 'item'>, from: string): Result['items'][number] {
  const { id, item } = row;
  return { id, version: item.version, name: item.name, category: categoryName(item.category), expiryType: item.expiryType,
    effectiveExpiryDate: effective(item, from), renewalMode: item.renewalMode,
    canRenew: item.expiryType === 'ONCE' || item.renewalMode === 'MANUAL' };
}

function schedule(input: Arguments<'lapse.items.create'>): Schedule {
  const master = input.miId ? mockMaster.find(item => item.id === input.miId) : null;
  if (input.miId && !master) throw missing();
  const category = master?.mcId ?? input.mcId!;
  categoryName(category);
  const recurring = input.expiryType === 'RECURRING';
  return {
    name: master?.name ?? input.itemName!, category, expiryType: input.expiryType, expiryDate: input.expiryDate ?? null,
    renewalMode: recurring ? input.renewalMode ?? 'AUTOMATIC' : null, renewedThrough: null,
    version: randomUUID(), recurrenceYears: input.recurrenceYears ?? 0, recurrenceMonths: input.recurrenceMonths ?? 0,
    recurrenceDays: input.recurrenceDays ?? 0,
  };
}

export class MockLapse implements PluginAdapter {
  readonly slug = 'lapse';
  readonly mode = 'mock';

  async seed(db: Knex, connection: Connection, today: string) {
    const month = nextMonth(today);
    const items: Arguments<'lapse.items.create'>[] = [
      { itemName: 'Design library subscription', mcId: 1, expiryType: 'ONCE', expiryDate: daysAfter(month.from, 5) },
      { itemName: 'Photo storage plan', mcId: 1, expiryType: 'RECURRING', expiryDate: daysAfter(today, 3), recurrenceMonths: 1 },
      { itemName: 'Travel insurance document', mcId: 2, expiryType: 'ONCE', expiryDate: daysAfter(today, 6) },
      { itemName: 'Equipment receipt', mcId: 3, expiryType: 'NEVER' },
    ];
    await db('jarvis_plugin_mock_items').insert(items.map(input => ({
      user_id: connection.user_id, connection_id: connection.id, item: schedule(input),
    })));
  }

  async execute(db: Knex.Transaction, connection: Connection, call: Call, zone: string, now: Date, signal: AbortSignal): Promise<Result> {
    signal.throwIfAborted();
    const today = zoneDay(now, zone);
    const owned = () => db<Row>('jarvis_plugin_mock_items').where({ user_id: connection.user_id, connection_id: connection.id });
    const single = (row: Row) => ({ items: [report(row, today)], total: 1, hasMore: false });
    if (call.tool === 'lapse.categories' || call.tool === 'lapse.items.delete' || call.tool === 'lapse.events.create' ||
      call.tool === 'lapse.items.update' && call.args.event) throw new ApiError(400,'PLUGIN_TOOL','Requires Lapse.');
    if (call.tool === 'lapse.items.create') {
      const count = await owned().count<{ count: string }[]>('* as count').first();
      if (Number(count?.count) >= 40) throw new ApiError(409, 'PLUGIN_CAPACITY', 'This mock account can hold up to 40 items.');
      const [row] = await owned().insert({ user_id: connection.user_id, connection_id: connection.id, item: schedule(call.args) }).returning('*');
      return single(row);
    }
    if (call.tool === 'lapse.items.get' || call.tool === 'lapse.items.update' || call.tool === 'lapse.items.renew') {
      const row = await owned().where({ id: call.args.itemId }).first();
      if (!row) throw missing();
      if (call.tool === 'lapse.items.get') return single(row);
      const item = { ...row.item, version: randomUUID() };
      if (call.tool === 'lapse.items.update') {
        if (call.args.version !== row.item.version) throw new ApiError(409, 'PLUGIN_CONFLICT', 'Refresh this item before changing it.');
        if (call.args.mcId) { categoryName(call.args.mcId); item.category = call.args.mcId; }
        if (call.args.itemName) item.name = call.args.itemName;
      } else {
        const { expected_expiry_date, new_expiry_date } = call.args;
        if (!report(row, today).canRenew || expected_expiry_date !== (item.renewedThrough ?? item.expiryDate)) {
          throw new ApiError(409, 'PLUGIN_CONFLICT', 'This expiration has changed or cannot be confirmed.');
        }
        if (item.expiryType === 'ONCE') item.expiryDate = new_expiry_date;
        else item.renewedThrough = new_expiry_date;
      }
      await owned().where({ id: row.id }).update({ item });
      return single({ ...row, item });
    }

    const rows = await owned().orderBy('id').limit(40).select('id', 'item');
    if (call.tool === 'lapse.items.list') {
      const { offset, limit } = call.args;
      const sorted = rows.map(row => report(row, today)).sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
      return { items: sorted.slice(offset, offset + limit), total: sorted.length, hasMore: sorted.length > offset + limit };
    }
    const { from, to, categoryId } = call.args;
    if (categoryId) categoryName(categoryId);
    const matches = rows.filter(row => !categoryId || row.item.category === categoryId).map(row => report(row, from)).filter(item => item.effectiveExpiryDate && item.effectiveExpiryDate >= from && item.effectiveExpiryDate <= to)
      .sort((a, b) => a.effectiveExpiryDate!.localeCompare(b.effectiveExpiryDate!) || a.name.localeCompare(b.name));
    const limit = call.tool === 'lapse.items.summary' ? 5 : 12;
    return { items: matches.slice(0, limit), total: matches.length, hasMore: matches.length > limit, from, to };
  }
}
