import type { Knex } from 'knex';
import { standardReserveRates, type Bid } from './bids.js';
import { topicPurposes, type AiConfig, type Model, type Purpose } from './config.js';
import { AiFailure, type AiProvider, type Exchange, type TokenUsage } from './contracts.js';

type Period = 'daily' | 'monthly';
export type Outcome = 'completed' | 'failed' | 'cancelled' | 'timed_out';
type CostKind = 'estimated' | 'confirmed' | 'held' | 'none';
type Totals = {
  requests: string; input_tokens: string; output_tokens: string; cached_tokens: string;
  personal?: string; missing_usage: string; estimated: string; confirmed: string; held: string; reserved: string;
};

const periods = ['daily', 'monthly'] as const;

function since(period: Period, now: Date) {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), period === 'daily' ? now.getUTCDate() : 1));
}

function price(model: Bid, input: number, output: number, minimum: number) {
  return Math.max(minimum, Math.ceil((input * model.inputMicrosPerMillion + output * model.outputMicrosPerMillion) / 1_000_000));
}

export class AiLedger {
  constructor(private readonly db: Knex, private readonly config: AiConfig) {}

  private async transaction<T>(work: (trx: Knex.Transaction) => Promise<T>) {
    return this.db.transaction(async trx => {
      // Budget, rate, concurrency, and idempotency checks serialize across API instances.
      await trx.raw('select pg_advisory_xact_lock(4849158, 2)');
      return work(trx);
    });
  }

  async syncCatalog(provider: AiProvider, models: Model[]) {
    await this.transaction(async trx => {
      const now = new Date();
      const existing = await trx('jarvis_providers').where({ key: provider.key }).first();
      if (existing?.managed) return;
      await trx('jarvis_providers').insert({
        key: provider.key, name: provider.name, enabled: provider.available,
        secret_ref: provider.key === 'inferhub' ? 'env:JARVIS_INFERHUB_API_KEY' : null, updated_at: now,
      }).onConflict('key').merge();
      const obsolete = trx('jarvis_models').where({ provider_key: provider.key }).where({ enabled: true });
      if (models.length) obsolete.whereNotIn('model_id', models.map(model => model.id));
      await obsolete.update({ enabled: false, updated_at: now });
      if (models.length) {
        await trx('jarvis_models').insert(models.map(model => ({
          provider_key: provider.key, model_id: model.id, name: model.name, enabled: model.enabled,
          capabilities: {
            providerPricing: model.providerPricing, adaptiveBidding: model.adaptiveBidding,
            streaming: model.streaming, structuredOutput: model.structuredOutput,
            streamUsageOption: model.streamUsageOption, outputParameter: model.outputParameter,
          },
          max_input_tokens: model.maxInputTokens, max_output_tokens: model.maxOutputTokens, timeout_ms: model.timeoutMs,
          input_price_micros_per_million: model.inputMicrosPerMillion, output_price_micros_per_million: model.outputMicrosPerMillion,
          cached_price_micros_per_million: model.cachedMicrosPerMillion ?? null, updated_at: now,
        }))).onConflict(['provider_key', 'model_id']).merge();
      }
      await trx('jarvis_budgets').insert(periods.map(period => ({
        scope_key: 'application', user_id: null, period,
        limit_micros: period === 'daily' ? this.config.appDaily : this.config.appMonthly, updated_at: now,
      }))).onConflict(['scope_key', 'period']).merge();
    });
  }

  private async closeExpired(trx: Knex.Transaction, now: Date) {
    await trx('jarvis_token_usage').where({ status: 'reserved' }).where('lease_until', '<=', now).update({
      status: 'unknown', cost_kind: 'held', finished_at: now, error_code: 'AI_TIMEOUT',
    });
  }

  private limits(db: Knex, userId: string) {
    return db<{ scope_key: string; period: Period; limit_micros: string }>('jarvis_budgets')
      .whereIn('scope_key', [userId, 'application']);
  }

  private limit(rows: Awaited<ReturnType<AiLedger['limits']>>, scope: string, period: Period) {
    const persisted = rows.find(row => row.scope_key === scope && row.period === period);
    if (persisted) return Number(persisted.limit_micros);
    if (scope === 'application') return period === 'daily' ? this.config.appDaily : this.config.appMonthly;
    return period === 'daily' ? this.config.userDaily : this.config.userMonthly;
  }

  private async charged(db: Knex, simulated: boolean, start: Date, access?: string, userId?: string) {
    const query = db('jarvis_token_usage').where({ simulated }).where('created_at', '>=', start);
    if (access) query.where({ access_mode: 'managed' });
    if (userId) query.where({ user_id: userId });
    const item = await query.sum({ total: 'charged_micros' }).first();
    return Number(item?.total ?? 0);
  }

  async reserve(userId: string, requestId: string, purpose: Purpose, provider: AiProvider, model: Model, access?: string,
    trace?: { id: string; attempt: number; reason?: string; probeRoute?: string }, catalogPrice?: { input: number; output: number }) {
    const minimum = provider.simulated ? 0 : 10;
    const rates = model.providerPricing ? standardReserveRates(catalogPrice) : model;
    const reserved = price(rates, model.maxInputTokens, model.maxOutputTokens, minimum);
    return this.transaction(async trx => {
      const now = new Date();
      await this.closeExpired(trx, now);
      const records = trx('jarvis_token_usage');
      if (await records.clone().where({ user_id: userId, request_id: requestId }).first('id')) {
        throw new AiFailure('AI_DUPLICATE_REQUEST', true);
      }
      if (access) {
        const owner = await trx('jarvis_users').where({ id: userId, status: 'active' }).forShare().first('ai_access', 'ai_tokens', 'ai_requests');
        if (!owner || owner.ai_access !== access || access === 'disabled') throw new AiFailure('PROVIDER_UNAVAILABLE', true);
        if (access === 'managed' && (owner.ai_tokens != null || owner.ai_requests != null)) {
          const daily = await records.clone().where({ user_id: userId, access_mode: access })
            .where('created_at', '>=', since('daily', now)).first(trx.raw(`count(*) as requests,
              coalesce(sum(case when status in ('reserved','unknown') or cost_kind = 'held' then token_reservation
              else coalesce(input_tokens,0)+coalesce(output_tokens,0) end),0) as tokens`));
          if ((owner.ai_requests != null && Number(daily.requests) >= owner.ai_requests) ||
              (owner.ai_tokens != null && Number(daily.tokens) + model.maxInputTokens + model.maxOutputTokens > owner.ai_tokens)) {
            throw new AiFailure('AI_RATE_LIMITED', true);
          }
        }
      }
      if (purpose === 'interest_recommendation') {
        const usage = await records.clone().where({ user_id: userId, purpose })
          .where('created_at', '>=', since('daily', now)).count('* as count').first();
        if (Number(usage?.count) >= this.config.recommendationDaily) throw new AiFailure('AI_RATE_LIMITED', true);
      }
      const recent = await records.clone().where({ user_id: userId }).where('created_at', '>=', new Date(+now - 60000)).count('* as count').first();
      if (Number(recent?.count) >= this.config.requestsPerMinute) throw new AiFailure('AI_RATE_LIMITED', true);

      const running = records.clone().where({ status: 'reserved' });
      const all = await running.clone().count('* as count').first();
      const mine = await running.clone().where({ user_id: userId }).count('* as count').first();
      if (Number(all?.count) >= this.config.appConcurrency || Number(mine?.count) >= this.config.userConcurrency) {
        throw new AiFailure('AI_CAPACITY', true);
      }

      if (purpose === 'memory_extraction' || purpose === 'radar_scoring' || purpose === 'daily_briefing' || topicPurposes.some(item => item === purpose)) {
        const interactive = await trx('jarvis_messages').where({ status: 'generating' }).where('lease_until', '>', now).first('id');
        if (interactive || (this.config.appConcurrency > 1 && Number(all?.count) >= this.config.appConcurrency - 1)) {
          throw new AiFailure('AI_CAPACITY', true);
        }
      }
      const limits = await this.limits(trx, userId);
      if (access !== 'byok') for (const period of periods) {
        const start = since(period, now);
        const personal = await this.charged(trx, provider.simulated, start, access, userId);
        const application = await this.charged(trx, provider.simulated, start, access);
        if (personal + reserved > this.limit(limits, userId, period) ||
          application + reserved > this.limit(limits, 'application', period)) {
          throw new AiFailure('AI_BUDGET_EXCEEDED', true);
        }
      }

      const [row] = await trx('jarvis_token_usage').insert({
        ...(access && { access_mode: access, token_reservation: model.maxInputTokens + model.maxOutputTokens }),
        ...(trace && {
          trace_id: trace.id, attempt: trace.attempt, fallback_reason: trace.reason, probe_route: trace.probeRoute,
        }),
        request_id: requestId, user_id: userId, purpose, provider_key: provider.key, model_id: model.id, simulated: provider.simulated,
        reserved_micros: reserved, charged_micros: reserved, cost_kind: 'reserved', status: 'reserved',
        created_at: now, lease_until: new Date(+now + model.timeoutMs + 10000),
      }).returning<{ id: string }[]>('id');
      return { id: row.id, reserved, minimum };
    });
  }

  async settle(id: string, reserved: number, minimum: number, model: Model, outcome: Outcome,
    usage?: TokenUsage, failure?: AiFailure, exchanges?: Exchange[]) {
    let costKind: CostKind = 'held';
    let chargedMicros = reserved;
    if (usage?.confirmedMicros !== undefined) {
      chargedMicros = usage.confirmedMicros;
      costKind = 'confirmed';
    } else if (failure?.unbilled) {
      chargedMicros = 0;
      costKind = 'none';
    } else if (!model.providerPricing && outcome === 'completed' && usage?.inputTokens !== undefined && usage.outputTokens !== undefined) {
      chargedMicros = price(model, usage.inputTokens, usage.outputTokens, minimum);
      costKind = 'estimated';
    }
    await this.transaction(async trx => {
      await trx('jarvis_token_usage').where({ id }).whereIn('status', ['reserved', 'unknown']).update({
        ...(exchanges && { exchanges: JSON.stringify(exchanges) }),
        status: outcome, cost_kind: costKind, charged_micros: chargedMicros,
        input_tokens: usage?.inputTokens ?? null, output_tokens: usage?.outputTokens ?? null, cached_tokens: usage?.cachedTokens ?? null,
        error_code: failure?.code ?? null, finished_at: new Date(),
      });
    });
    return { costKind, chargedMicros, ...usage };
  }

  async summary(userId: string, managed = false) {
    return this.transaction(async trx => {
      const now = new Date();
      await this.closeExpired(trx, now);
      const limits = await this.limits(trx, userId);
      const simulated = this.config.mode === 'mock' && !(managed && await trx('jarvis_token_usage')
        .where({ user_id: userId, simulated: false }).where('created_at', '>=', since('monthly', now)).first('id'));
      const windows = await Promise.all(periods.map(async period => {
        const start = since(period, now);
        const rows = await trx.raw<{ rows: Totals[] }>(`
          select count(*) as requests, coalesce(sum(input_tokens), 0) as input_tokens,
            coalesce(sum(output_tokens), 0) as output_tokens, coalesce(sum(cached_tokens), 0) as cached_tokens,
            count(*) filter (where input_tokens is null or output_tokens is null) as missing_usage,
            coalesce(sum(charged_micros) filter (where cost_kind = 'estimated'), 0) as estimated,
            coalesce(sum(charged_micros) filter (where cost_kind = 'confirmed'), 0) as confirmed,
            coalesce(sum(charged_micros) filter (where cost_kind = 'held'), 0) as held,
            coalesce(sum(charged_micros) filter (where cost_kind = 'reserved'), 0) as reserved
            ${managed ? ", coalesce(sum(charged_micros) filter (where access_mode = 'byok'), 0) as personal" : ''}
          from jarvis_token_usage where user_id = ? and simulated = ? and created_at >= ?
        `, [userId, simulated, start]);
        const row = rows.rows[0];
        const limitMicros = this.limit(limits, userId, period);
        const total = Number(row.estimated) + Number(row.confirmed) + Number(row.held) + Number(row.reserved);
        return {
          period, startsAt: start.toISOString(), requests: Number(row.requests), inputTokens: Number(row.input_tokens),
          outputTokens: Number(row.output_tokens), cachedTokens: Number(row.cached_tokens), missingUsage: Number(row.missing_usage),
          estimatedMicros: Number(row.estimated), confirmedMicros: Number(row.confirmed),
          heldMicros: Number(row.held), reservedMicros: Number(row.reserved),
          ...(managed && { personalMicros: Number(row.personal ?? 0) }),
          limitMicros, remainingMicros: Math.max(0, limitMicros - total + Number(row.personal ?? 0)),
        };
      }));
      return { simulated, currency: 'USD' as const, windows };
    });
  }
}
