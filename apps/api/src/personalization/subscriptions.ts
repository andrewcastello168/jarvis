import { Inject, Injectable } from '@nestjs/common';
import type { Knex } from 'knex';
import { CONFIG, DB, type Config } from '../config.js';
import { ApiError } from '../http.js';
import { presentArticles } from '../discovery/controller.js';
import { normalized } from '../radar/candidates.js';
import { createTopic, ensureCoverage, exactTopic, freshMappings, requireFollowSlot } from '../topics/catalog.js';
import { hasSubscriptionArticles, subscriptionArticles } from '../topics/signals.js';
import { cooldownMs, coverageKey, type Subscription } from '../topics/types.js';
import { InterestValidation } from './validation.js';

export type Selection = { topicId: string; candidate?: never } | { candidate: string; topicId?: never };
type Completion = {
  occupationStatus: string; occupation: string; timezone: string; timezoneAuto: boolean; selections: Selection[];
  briefing: boolean; briefingTime: string; push: boolean; sourceDiscoveryConsent?: boolean; otherInterests?: string[];
};
type Target = { id?: string; name?: string };
type Stored = Subscription & { name: string; description: string; onboarding_selection: boolean; state?: string; has_demand: boolean; collecting: boolean };
const notFound = () => new ApiError(404, 'NOT_FOUND', 'This channel is unavailable.');


@Injectable()
export class ChannelSubscriptions {
  constructor(@Inject(DB) private readonly db: Knex, @Inject(CONFIG) private readonly config: Config,
    private readonly validator: InterestValidation) {}

  get followLimit() { return this.config.interests.followLimit; }

  private rows(owner: string) {
    return this.db<Stored>('jarvis_watchlists as w').join('jarvis_topics as t', 'w.topic_id', 't.id')
      .leftJoin('jarvis_topic_jobs as j', function () {
        this.on('j.topic_id', 't.id').andOnVal('j.kind', 'coverage');
      }).where({ 'w.user_id': owner, 'w.enabled': true })
      .select<Stored[]>('w.*', 't.name', 't.description', 'j.state')
      .select(this.db.raw(`exists (select 1 from jarvis_watchlists d
        join jarvis_preferences p on p.user_id = d.user_id join jarvis_users u on u.id = d.user_id
        where d.topic_id = w.topic_id and d.enabled and d.discovery_key is not null and u.status = 'active'
          and (p.privacy->'sourceDiscoveryConsent' = 'true'::jsonb or (p.privacy->'sourceDiscoveryConsent' is null
            and exists (select 1 from jarvis_profiles cp where cp.user_id=d.user_id and cp.channel_model)))) as has_demand,
        exists (select 1 from jarvis_topic_sources m join jarvis_sources s on s.id = m.source_id
          where m.topic_id = w.topic_id and m.status = 'active' and s.status = 'active'
          and s.consecutive_failures < 3) as collecting`));
  }

  private async view(row: Stored) {
    const ready = await hasSubscriptionArticles(this.db, row, true);
    const pending = row.collecting || row.has_demand && ['pending', 'retry', 'running'].includes(row.state ?? '');
    return { id: row.id, topicId: row.topic_id!, name: row.name, description: row.description,
      readiness: ready ? 'ready' as const : pending ? 'preparing' as const : 'empty' as const };
  }

  async list(owner: string) {
    const rows = await this.rows(owner).orderBy('t.name');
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

  private async write(tx: Knex.Transaction, owner: string, target: Target, draft: boolean) {
    let created = false;
    let id = target.id ?? await exactTopic(tx, target.name!);
    if (!id) {
      // Serialize identity creation and quota accounting with the existing topic registry.
      await tx.raw('select pg_advisory_xact_lock(4849158, 71)');
      id = (await this.validator.byName(target.name!, tx))?.id ?? null;
      if (!id) {
        const count = await tx('jarvis_topic_jobs').where({ kind: 'coverage', requested_by: owner })
          .whereNotNull('label').where('created_at', '>=', new Date(Date.now() - cooldownMs)).count<{ total: string }[]>('* as total').first();
        if (Number(count?.total) >= this.config.topics.newLimit) {
          throw new ApiError(429, 'TOPIC_LIMIT', 'You’ve reached the daily limit for adding new topics.');
        }
        id = await createTopic(tx, target.name!);
        await tx('jarvis_topics').where({ id }).update({ description: `Public updates about ${target.name}.` });
        created = true;
      }
    }
    const topic = await tx('jarvis_topics').where({ id }).first('id', 'name', 'normalized_name');
    if (!topic) throw notFound();
    const rows = () => tx<Subscription & { onboarding_selection: boolean }>('jarvis_watchlists').where({ user_id: owner });
    const previous = await rows().where({ topic_id: id }).orderBy('enabled', 'desc').orderBy('created_at').first() ??
      await rows().where({ normalized_topic: topic.normalized_name }).first();
    if (!previous?.enabled || previous.topic_id !== id) {
      await requireFollowSlot(tx, owner, this.followLimit);
    }
    const values = {
      enabled: true, topic_id: id, discovery_key: topic.normalized_name, updated_at: new Date(),
      onboarding_selection: draft && (!previous?.enabled || previous.onboarding_selection),
    };
    const changed = !previous?.enabled || previous.topic_id !== id || previous.discovery_key !== values.discovery_key ||
      previous.onboarding_selection !== values.onboarding_selection;
    const [row] = !changed ? [previous] : previous
      ? await rows().where({ id: previous.id }).update(values).returning('*')
      : await rows().insert({ ...values, user_id: owner, topic: topic.name, normalized_topic: topic.normalized_name }).returning('*');
    // The active source's own next_poll_at is the shared collection queue.
    // Never advance a source's schedule or override backoff for another follow.
    if (created || (!await freshMappings(tx, id).first('s.id') && !await hasSubscriptionArticles(tx, row, true))) {
      await ensureCoverage(tx, id, owner, created ? target.name : undefined);
      await tx('jarvis_topic_jobs').where({ key: coverageKey(id) }).whereIn('state', ['complete', 'failed', 'unavailable'])
        .where('updated_at', '<', new Date(Date.now() - cooldownMs))
        .update({ state: 'pending', next_at: new Date(), failures: 0, checkpoints: '{}' });
    }
    return { id: row.id, changed };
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
      if (row.changed) await this.refresh(tx, owner);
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

  private async apply(tx: Knex.Transaction, owner: string, targets: Target[]) {
    const keep = new Set<string>();
    // Disable only rows created by this onboarding draft before applying the new selection.
    // Any stale bookmark or separate follow stays untouched.
    const resolved = targets.flatMap(item => item.id ?? []);
    await tx('jarvis_watchlists').where({ user_id: owner, onboarding_selection: true, enabled: true })
      .whereNotIn('topic_id', resolved).update({ enabled: false });
    // Take shared topic locks in the same order for overlapping, concurrent drafts.
    const unique = new Map(targets.map(item => [item.id ?? normalized(item.name!), item]));
    if (targets.some(item => !item.id)) await tx.raw('select pg_advisory_xact_lock(4849158, 71)');
    for (const key of [...unique.keys()].sort()) {
      const target = unique.get(key)!;
      keep.add((await this.write(tx, owner, target, true)).id);
    }
    await tx('jarvis_watchlists').where({ user_id: owner, onboarding_selection: true, enabled: false })
      .update({ onboarding_selection: false, updated_at: new Date() });
    await this.refresh(tx, owner);
    return [...keep];
  }

  async reconcile(owner: string, selections: Selection[]) {
    const targets = await Promise.all(selections.map(selection => this.validator.resolveSelection(owner, selection)));
    const selected = await this.db.transaction(async tx => {
      await tx('jarvis_users').where({ id: owner }).forUpdate().first('id');
      const profile = await tx('jarvis_profiles').where({ user_id: owner }).first('onboarded_at');
      if (!profile || profile.onboarded_at) return [];
      return this.apply(tx, owner, targets);
    });
    const channels = await this.list(owner);
    return selected.length ? channels.filter(row => selected.includes(row.id)) : [];
  }

  async complete(owner: string, input?: Completion) {
    // A lost response can be replayed even after the signed choices expire.
    if (input && await this.db('jarvis_profiles').where({ user_id: owner }).whereNotNull('onboarded_at').first('user_id')) return false;
    const targets = await Promise.all((input?.selections ?? []).map(item => this.validator.resolveSelection(owner, item)));
    return this.db.transaction(async tx => {
      await tx('jarvis_users').where({ id: owner }).forUpdate().first('id');
      if (input) {
        const profile = await tx('jarvis_profiles').where({ user_id: owner }).forUpdate().first('onboarded_at');
        if (!profile || profile.onboarded_at) return false;
        await this.apply(tx, owner, targets);
        const { briefing, briefingTime, push, sourceDiscoveryConsent } = input;
        await tx('jarvis_preferences').where({ user_id: owner }).update({
          notifications: tx.raw('notifications || ?::jsonb', [JSON.stringify({ briefing, briefingTime, push })]),
          privacy: tx.raw('privacy || ?::jsonb', [JSON.stringify({ sourceDiscoveryConsent })]), updated_at: new Date(),
        });
      }
      const count = await tx('jarvis_profiles').where({ user_id: owner }).whereNull('onboarded_at')
        .update({ ...(input && { other_interests: input.otherInterests, occupation: input.occupation || null, occupation_status: input.occupationStatus, timezone: input.timezone, timezone_auto: input.timezoneAuto }),
          onboarded_at: new Date(), updated_at: new Date(), channel_model: true });
      if (count) await tx('jarvis_watchlists').where({ user_id: owner, onboarding_selection: true }).update({ onboarding_selection: false });
      return count > 0;
    });
  }
}
