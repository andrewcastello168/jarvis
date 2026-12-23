import type { Knex } from 'knex';
import { z } from 'zod';
import { validate } from '../http';

const date = z.iso.date().optional();
const filters = z
  .strictObject({
    q: z.string().trim().max(160).optional(),
    from: date,
    to: date,
    purpose: z.string().max(64).optional(),
    provider: z.string().max(40).optional(),
    model: z.string().max(160).optional(),
    status: z.string().max(32).optional(),
    trace: z.uuid().optional(),
    offset: z.coerce.number().int().nonnegative().default(0),
    group: z.enum(['model', 'provider', 'feature', 'date']).default('model'),
  })
  .refine((v) => !v.from || !v.to || v.from <= v.to, { message: 'Choose an ordered date range.' });

export function activity(db: Knex, raw: unknown, aggregate = false) {
  const f = validate(filters, raw);
  const rows = db('jarvis_token_usage').where({ simulated: false });
  if (f.from) rows.where('created_at', '>=', new Date(f.from));
  if (f.to) rows.where('created_at', '<', new Date(Date.parse(f.to) + 86400000));
  if (f.trace) rows.whereRaw('coalesce(trace_id,id)=?', [f.trace]);
  if (f.q)
    rows.whereRaw(
      "strpos(lower(concat_ws(' ',request_id,trace_id,model_id,provider_key,purpose,probe_route,error_code,status,cost_kind)),lower(?))>0",
      [f.q],
    );
  if (f.provider) rows.where('provider_key', f.provider);
  if (f.model) rows.where('model_id', f.model);
  if (f.status) rows.where('status', f.status);
  if (f.purpose) rows.whereRaw('coalesce(probe_route,purpose)=?', [f.purpose]);
  if (aggregate) {
    const group = {
      provider: 'provider_key',
      model: "concat(provider_key,' / ',model_id)",
      feature: 'coalesce(probe_route,purpose)',
      date: "to_char(created_at at time zone 'UTC','YYYY-MM-DD')",
    }[f.group];
    return rows
      .select(
        db.raw(`${group} as label,access_mode,count(*) as attempts,
      count(distinct coalesce(trace_id,id)) as requests,
      count(*) filter(where status='completed') as completed,
      sum(input_tokens) as inputs,sum(output_tokens) as outputs,
      count(*) filter(where input_tokens is null or output_tokens is null) as missing,
      sum(charged_micros) filter(where cost_kind='confirmed') as reported,
      sum(charged_micros) filter(where cost_kind='estimated') as estimated,
      sum(charged_micros) filter(where cost_kind in ('reserved','held')) as held`),
      )
      .groupByRaw('1,2')
      .orderBy(f.group === 'date' ? 'label' : 'attempts', 'desc');
  }
  // Page by logical request, then expand all attempts even if a filter matched only one.
  const page = rows
    .select(db.raw('coalesce(trace_id,id) as tid, max(created_at) as latest'))
    .groupByRaw('1')
    .orderBy('latest', 'desc')
    .orderBy('tid')
    .limit(26)
    .offset(f.offset)
    .as('page');
  return db('jarvis_token_usage as u')
    .join(page, db.raw('coalesce(u.trace_id,u.id) = page.tid'))
    .select(
      'page.tid as trace',
      'request_id',
      'purpose',
      'probe_route',
      'attempt',
      'fallback_reason',
      'provider_key',
      'model_id',
      'status',
      'input_tokens',
      'output_tokens',
      'created_at',
      'error_code',
      'cost_kind',
      'access_mode',
      'exchanges',
      db.raw("case when cost_kind in ('estimated','confirmed') then charged_micros end as cost"),
      db.raw('round(extract(epoch from (finished_at-created_at))*1000) as latency'),
    )
    .orderBy('page.latest', 'desc')
    .orderBy('page.tid')
    .orderBy('attempt');
}
