import { Inject, Injectable } from '@nestjs/common';
import type { Knex } from 'knex';
import { CONFIG, DB, type Config } from '../config';
import { ApiError } from '../http';
import { presentArticles } from '../discovery/controller';
import { normalized } from '../radar/candidates';
import { createTopic, ensureCoverage, exactTopic } from '../topics/catalog';
import { hasSubscriptionArticles, subscriptionArticles } from '../topics/signals';
import { cooldownMs, coverageKey, type Subscription } from '../topics/types';
import { InterestValidation } from './validation';

export type Selection = { topicId: string; candidate?: never } | { candidate: string; topicId?: never };
type Stored = Subscription & { name: string; description: string; onboarding_selection: boolean; state?: string; has_demand: boolean };
const notFound = () => new ApiError(404, 'NOT_FOUND', 'This channel is unavailable.');
const limit = 40;

@Injectable()
export class ChannelSubscriptions {
  constructor(@Inject(DB) private readonly db: Knex, @Inject(CONFIG) private readonly config: Config,
    private readonly validator: InterestValidation) {}

  private rows(owner: string) {
    return this.db<Stored>('jarvis_watchlists as w').join('jarvis_topics as t', 'w.topic_id', 't.id')
      .leftJoin('jarvis_topic_jobs as j', function () {
        this.on('j.topic_id', 't.id').andOnVal('j.kind', 'coverage');
      }).where({ 'w.user_id': owner, 'w.enabled': true })
      .select<Stored[]>('w.*', 't.name', 't.description', 'j.state')
      .select(this.db.raw(`exists (select 1 from jarvis_watchlists d
        join jarvis_preferences p on p.user_id = d.user_id join jarvis_users u on u.id = d.user_id
        where d.topic_id = w.topic_id and d.enabled and d.discovery_key is not null and u.status = 'active'
          and p.privacy->'sourceDiscoveryConsent' = 'true'::jsonb) as has_demand`));
  }

  private async view(row: Stored) {
    const ready = await hasSubscriptionArticles(this.db, row, true);
    const pending = row.has_demand && ['pending', 'retry', 'running'].includes(row.state ?? '');
    return { id: row.id, topicId: row.topic_id!, name: row.name, description: row.description,
      readiness: ready ? 'ready' as const : pending ? 'preparing' as const : 'empty' as const };
  }

  async list(owner: string) {
    const rows = await this.rows(owner).orderBy('t.name').limit(limit);
    // Keep each request inside the connection budget even for a full subscription list.
    const result = [];
    for (let index = 0; index < rows.length; index += 4) {
      result.push(...await Promise.all(rows.slice(index, index + 4).map(row => this.view(row))));
    }
    return result;
  }

  async detail(owner: string, id: string) {
    const row = await this.rows(owner).where('w.id', id).first();
    if (!row) throw notFound();
    return this.view(row);
  }

  async articles(owner: string, id: string, limit: number, offset: number) {
    const row = await this.rows(owner).where('w.id', id).first();
    if (!row) throw notFound();
    const articles = await subscriptionArticles(this.db, row, true);
    return { items: await presentArticles(this.db, articles.slice(offset, offset + limit)), hasMore: articles.length > offset + limit };
  }

  private async write(tx: Knex.Transaction, owner: string, target: { id?: string; name?: string }, draft: boolean) {
    let id = target.id ?? await exactTopic(tx, target.name!);
    if (!id) {
      // Serialize identity creation and quota accounting with the existing topic registry.
      await tx.raw('select pg_advisory_xact_lock(4849158, 71)');
      id = await exactTopic(tx, target.name!);
      if (!id) {
        const count = await tx('jarvis_topic_jobs').where({ kind: 'coverage', requested_by: owner })
          .whereNotNull('label').where('created_at', '>=', new Date(Date.now() - cooldownMs)).count<{ total: string }[]>('* as total').first();
        if (Number(count?.total) >= this.config.topics.newLimit) {
          throw new ApiError(429, 'TOPIC_LIMIT', 'You’ve reached the daily limit for adding new topics.');
        }
        id = await createTopic(tx, target.name!);
        await tx('jarvis_topics').where({ id }).update({ description: `Public updates about ${target.name}.` });
        await ensureCoverage(tx, id, owner, target.name);
      }
    }
    const topic = await tx('jarvis_topics').where({ id }).first('id', 'name', 'normalized_name');
    if (!topic) throw notFound();
    const rows = () => tx<Subscription & { onboarding_selection: boolean }>('jarvis_watchlists').where({ user_id: owner });
    const previous = await rows().where({ topic_id: id }).orderBy('enabled', 'desc').orderBy('created_at').first() ??
      await rows().where({ normalized_topic: topic.normalized_name }).first();
    if (!previous?.enabled || previous.topic_id !== id) {
      const count = await rows().where({ enabled: true }).whereNotNull('topic_id').count<{ total: string }[]>('* as total').first();
      if (Number(count?.total) >= limit) throw new ApiError(409, 'INTEREST_LIMIT', 'Unfollow an interest before following another.');
    }
    const values = {
      enabled: true, topic_id: id, discovery_key: topic.normalized_name, updated_at: new Date(),
      onboarding_selection: draft && (!previous?.enabled || previous.onboarding_selection),
    };
    const [row] = previous ? await rows().where({ id: previous.id }).update(values).returning('*') : await rows().insert({
      ...values, user_id: owner, topic: topic.name, normalized_topic: topic.normalized_name,
    }).returning('*');
    if (!await hasSubscriptionArticles(tx, row, true)) {
      await ensureCoverage(tx, id, owner);
      await tx('jarvis_topic_jobs').where({ key: coverageKey(id) }).whereIn('state', ['complete', 'failed', 'unavailable'])
        .where('updated_at', '<', new Date(Date.now() - cooldownMs))
        .update({ state: 'pending', next_at: new Date(), failures: 0, checkpoints: '{}' });
    }
    return row;
  }

  private async refresh(tx: Knex.Transaction, owner: string) {
    await tx('jarvis_profiles').where({ user_id: owner, channel_model: false }).update({ channel_model: true });
    await tx('jarvis_feed').where({ user_id: owner }).delete();
    await tx('jarvis_radar_state').insert({ user_id: owner }).onConflict('user_id')
      .merge({ revision: tx.raw('gen_random_uuid()'), next_run_at: new Date() });
  }

  async follow(owner: string, selection: Selection) {
    const target = await this.validator.resolveSelection(owner, selection);
    const id = await this.db.transaction(async tx => {
      await tx('jarvis_users').where({ id: owner }).forUpdate().first('id');
      const row = await this.write(tx, owner, target, false);
      await this.refresh(tx, owner);
      return row.id;
    });
    return this.detail(owner, id);
  }

  async unfollow(owner: string, id: string) {
    await this.db.transaction(async tx => {
      await tx('jarvis_users').where({ id: owner }).forUpdate().first('id');
      const count = await tx('jarvis_watchlists').where({ id, user_id: owner }).whereNotNull('topic_id')
        .update({ enabled: false, onboarding_selection: false, updated_at: new Date() });
      if (!count) throw notFound();
      await this.refresh(tx, owner);
    });
  }

  async reconcile(owner: string, selections: Selection[]) {
    const targets = await Promise.all(selections.map(selection => this.validator.resolveSelection(owner, selection)));
    const selected = await this.db.transaction(async tx => {
      await tx('jarvis_users').where({ id: owner }).forUpdate().first('id');
      const profile = await tx('jarvis_profiles').where({ user_id: owner }).first('onboarded_at');
      if (!profile || profile.onboarded_at) return [];
      const keep = new Set<string>();
      // Disable only rows created by this onboarding draft before applying the new selection.
      // Any stale bookmark or separate follow stays untouched.
      const resolved = targets.flatMap(item => item.id ?? []);
      await tx('jarvis_watchlists').where({ user_id: owner, onboarding_selection: true, enabled: true })
        .whereNotIn('topic_id', resolved).update({ enabled: false });
      for (const target of new Map(targets.map(item => [item.id ?? normalized(item.name!), item])).values()) {
        keep.add((await this.write(tx, owner, target, true)).id);
      }
      await tx('jarvis_watchlists').where({ user_id: owner, onboarding_selection: true, enabled: false })
        .update({ onboarding_selection: false, updated_at: new Date() });
      await this.refresh(tx, owner);
      return [...keep];
    });
    const channels = await this.list(owner);
    return selected.length ? channels.filter(row => selected.includes(row.id)) : [];
  }

  async complete(owner: string) {
    return this.db.transaction(async tx => {
      await tx('jarvis_users').where({ id: owner }).forUpdate().first('id');
      const count = await tx('jarvis_profiles').where({ user_id: owner }).whereNull('onboarded_at')
        .update({ onboarded_at: new Date(), updated_at: new Date(), channel_model: true });
      if (count) await tx('jarvis_watchlists').where({ user_id: owner, onboarding_selection: true }).update({ onboarding_selection: false });
      return count > 0;
    });
  }
}
