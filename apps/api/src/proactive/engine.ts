import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { Inject, Injectable, Optional } from '@nestjs/common';
import type { Knex } from 'knex';
import { BrainService } from '../ai/service.js';
import { ContextService } from '../assistant/context.js';
import { CONFIG, DB, type Config } from '../config.js';
import { ApiError } from '../http.js';
import { PluginService } from '../plugins/service.js';
import { matching, normalized } from '../radar/candidates.js';
import { fingerprint } from '../radar/types.js';
import { monitorStorage } from './monitor-storage.cjs';
import { briefingInput } from './briefing.js';
import { channelMatches } from '../topics/signals.js';
import { completedFeed, distinctStories, findInsight, followed, insightView, rankedArticles } from './candidates.js';
import { addEvent } from './events.js';
import { daysAfter, localInstant, localTime, quietUntil } from './time.js';
import { day, hour, policy, settings, type Briefing, type BriefingContent, type Scope, type State } from './types.js';

type Lease = State & { token: string };
const minute = 60_000;
const nextColumn = (scope: Scope) => scope === 'briefings' ? 'next_briefing_at' : 'next_alert_at';

@Injectable()
export class ProactiveEngine {
  private readonly inference = new Map<string, { user: string; control: AbortController; done: Promise<void> }>();

  async yieldToChat(userId: string) {
    const active = [...this.inference.values()].filter(work => this.config.ai.appConcurrency === 1 || work.user === userId);
    if (!active.length) return;
    for (const work of active) work.control.abort();
    await Promise.race([Promise.all(active.map(work => work.done)), delay(700)]);
  }

  constructor(@Inject(DB) private readonly db: Knex, @Inject(CONFIG) private readonly config: Config,
    private readonly brain: BrainService, private readonly context: ContextService, @Optional() private readonly plugins?: PluginService) {}

  get automaticEnabled() { return this.config.proactive.automaticPerDay > 0; }

  async enqueue(user: string, now = new Date()) {
    return this.db.transaction(async tx => {
      const current = await settings(tx, user, true);
      if (!current?.prefs.briefing) throw new ApiError(409, 'BRIEFING_DISABLED', 'Enable daily briefings before requesting a refresh.');
      const { day: date } = localTime(now, current.zone);
      await tx('jarvis_proactive_state').insert({ user_id: user }).onConflict('user_id').ignore();
      const state = await tx<State>('jarvis_proactive_state').where({ user_id: user }).forUpdate().first();
      const rows = tx<Briefing>('jarvis_briefings').where({ user_id: user, local_date: date });
      const prior = await rows.clone().where({ kind: 'manual' }).first('id', 'status');
      if (prior?.status === 'queued' || prior?.status === 'generating') return { id: prior.id, state: 'queued' };
      if (prior || state?.manual_requested_at && +now - +state.manual_requested_at < 6 * hour) {
        throw new ApiError(429, 'BRIEFING_COOLDOWN', 'A briefing refresh is available once a day.');
      }
      const base = await rows.clone().where({ kind: 'daily' }).first('id', 'status');
      if (base && (base.status === 'queued' || base.status === 'generating')) return { id: base.id, state: 'queued' };
      const kind = base ? 'manual' : 'daily';
      const id = await this.insert(tx, user, date, current.zone, kind, now);
      await tx('jarvis_proactive_state').where({ user_id: user }).update({
        next_briefing_at: now, ...(base ? { manual_requested_at: now } : {}), updated_at: now,
      });
      return { id, state: 'queued' };
    });
  }

  private async insert(db: Knex, user: string, date: string, zone: string, kind: 'daily' | 'manual', now: Date) {
    const [row] = await db<Briefing>('jarvis_briefings').insert({
      user_id: user, kind, local_date: date, timezone: zone, policy, expires_at: new Date(+now + 30 * day),
      created_at: now, updated_at: now,
    }).onConflict(['user_id', 'local_date', 'kind']).ignore().returning('id');
    return row?.id ?? (await db<Briefing>('jarvis_briefings').where({ user_id: user, local_date: date, kind }).first('id'))!.id;
  }

  private claim(scope: Scope, now: Date, user?: string) {
    return this.db.transaction(async tx => {
      const column = nextColumn(scope);
      const available = tx<State>('jarvis_proactive_state').where(column, '<=', now)
        .where(q => q.whereNull('lease_until').orWhere('lease_until', '<=', now));
      if (user) available.where({ user_id: user });
      const row = await available.orderBy(column).orderBy('user_id').forUpdate().skipLocked().first();
      if (!row) return null;
      const token = randomUUID();
      await tx('jarvis_proactive_state').where({ user_id: row.user_id }).update({
        lease_token: token, lease_until: new Date(+now + 90_000), updated_at: now,
      });
      return { ...row, token };
    });
  }

  private owns(db: Knex, lease: Lease, now: Date) {
    return db<State>('jarvis_proactive_state').where({ user_id: lease.user_id, lease_token: lease.token, revision: lease.revision })
      .where('lease_until', '>', now);
  }

  private async authorized(lease: Lease, now: Date) {
    const current = await settings(this.db, lease.user_id);
    return !!current?.prefs.briefing && current.prefs.briefingAiConsent && current.personalized &&
      !!await this.owns(this.db, lease, now).first('user_id');
  }

  async runOne(scope: Scope, signal: AbortSignal, time?: Date, user?: string) {
    if (signal.aborted) return 'idle';
    const clock = () => time ?? new Date();
    const lease = await this.claim(scope, clock(), user);
    if (!lease) return 'idle';
    try {
      return scope === 'briefings' ? await this.brief(lease, signal, clock) : await this.alert(lease, clock());
    } catch {
      const now = clock();
      await this.db.transaction(async tx => {
        const state = await this.owns(tx, lease, now).forUpdate().first();
        if (!state) return;
        if (scope === 'briefings') await tx('jarvis_briefings').where({ user_id: lease.user_id, status: 'generating' })
          .where('request_id', tx('jarvis_proactive_state').where({ user_id: lease.user_id }).select('request_id'))
          .update({ status: tx.raw("case when generation_attempts < 3 then 'queued' else 'failed' end"), updated_at: now });
        await tx('jarvis_proactive_state').where({ user_id: lease.user_id }).update({ [nextColumn(scope)]: new Date(+now + 5 * minute) });
      });
      return 'failed';
    } finally {
      await this.db('jarvis_proactive_state').where({ user_id: lease.user_id, lease_token: lease.token }).update({
        lease_token: null, lease_until: null, request_id: null, updated_at: clock(),
      });
    }
  }

  private async brief(lease: Lease, signal: AbortSignal, clock: () => Date) {
    const user = lease.user_id;
    const now = clock();
    const work = await this.db.transaction(async tx => {
      const current = await settings(tx, user, true);
      if (!await this.owns(tx, lease, now).forUpdate().first()) return null;
      const schedule = (next: Date | null) => tx('jarvis_proactive_state').where({ user_id: user }).update({ next_briefing_at: next });
      if (!current?.prefs.briefing) {
        await tx('jarvis_briefings').where({ user_id: user }).whereIn('status', ['queued', 'generating'])
          .update({ status: 'failed', updated_at: now });
        await schedule(null);
        return null;
      }

      const date = localTime(now, current.zone).day;
      await tx('jarvis_briefings').where({ user_id: user }).where('local_date', '<', date).whereIn('status', ['queued', 'generating'])
        .update({ status: 'failed', updated_at: now });
      const due = localInstant(date, current.prefs.briefingTime, current.zone);
      const tomorrow = localInstant(daysAfter(date, 1), current.prefs.briefingTime, current.zone);
      const rows = tx<Briefing>('jarvis_briefings').where({ user_id: user, local_date: date });
      let briefing = await rows.clone().whereIn('status', ['queued', 'generating']).orderBy('kind').first();
      if (!briefing) {
        if (!this.automaticEnabled) { await schedule(tomorrow); return null; }
        if (await rows.clone().where({ kind: 'daily' }).first('id')) { await schedule(tomorrow); return null; }
        if (+now < +due) { await schedule(due); return null; }
        const id = await this.insert(tx, user, date, current.zone, 'daily', now);
        briefing = (await rows.clone().where({ id }).first())!;
      }
      // Respect a later delivery time if an interrupted automatic run was rescheduled.
      if (briefing.kind === 'daily' && briefing.generation_attempts > 0 && +now < +due) {
        await schedule(due);
        return null;
      }
      if (briefing.generation_attempts >= 3) {
        await tx('jarvis_briefings').where({ id: briefing.id }).update({ status: 'failed', updated_at: now });
        await schedule(tomorrow);
        return null;
      }
      await tx('jarvis_briefings').where({ id: briefing.id }).update({
        status: 'generating', timezone: current.zone, updated_at: now, generation_attempts: briefing.generation_attempts + 1,
      });
      await tx('jarvis_proactive_state').where({ user_id: user }).update({ request_id: briefing.request_id });
      return { current, briefing, date, tomorrow };
    });
    if (!work) return 'idle';
    const { current, briefing, date, tomorrow } = work;
    const candidates = current.personalized ? await rankedArticles(this.db, user, now, 3, 70) : [];
    if (current.personalized && current.channels) {
      const recent = await channelMatches(this.db, user, now, 12);
      candidates.push(...recent.filter(item => +(item.published_at ?? item.fetched_at) >= +now - 3 * day &&
        !candidates.some(row => row.id === item.id)));
    }
    const matches = await followed(this.db, user, candidates, current.channels);
    const localContext = candidates.length && !current.channels ? await this.context.forRadar(user) : [];
    const contextMatch = (article: typeof candidates[number]) => localContext.some(entry => matching(entry, article) === 'exact');
    const selected = distinctStories(matches.filter(row => !current.channels || row.priority > 0).sort((a, b) => Number(b.priority > 0) - Number(a.priority > 0)
      || Number(contextMatch(b.article)) - Number(contextMatch(a.article)) || b.article.score - a.article.score)
      .map(row => row.article)).slice(0, 4);
    const input = briefingInput(selected, new Set(matches.filter(row => row.priority).map(row => row.article.id)));
    const insight = current.personalized && current.prefs.personalInsights ? await findInsight(this.db, user, date, selected) : undefined;
    const lapse = current.personalized && (briefing.kind === 'daily' || this.plugins?.live)
      ? await this.plugins?.briefing(user, briefing.request_id, date, daysAfter(date, 6), signal, now) : undefined;
    const inputHash = fingerprint([policy, date, selected.map(item => [item.id, item.excerpt, item.score]), insight]);
    let articles = input.local;
    let model: { provider: string; id: string } | undefined;
    if (this.config.proactive.briefingAiEnabled && selected.length && !briefing.ai_started_at && current.prefs.briefingAiConsent && this.brain.canRun('daily_briefing')) {
      const marked = await this.db.transaction(async tx => {
        const flags = await settings(tx, user, true);
        if (!flags?.prefs.briefing || !flags.prefs.briefingAiConsent || !flags.personalized ||
          !await this.owns(tx, lease, clock()).forUpdate().first()) return false;
        return !!await tx('jarvis_briefings').where({ id: briefing.id }).whereNull('ai_started_at').update({ ai_started_at: clock() });
      });
      if (marked) {
        let done!: () => void;
        const control = new AbortController();
        this.inference.set(briefing.request_id, { user, control, done: new Promise<void>(resolve => { done = resolve; }) });
        try {
          const response = await this.brain.complete({
            userId: user, requestId: briefing.request_id, purpose: 'daily_briefing', messages: input.messages,
            structured: input.structured, authorize: () => this.authorized(lease, clock()),
          }, AbortSignal.any([signal, control.signal, AbortSignal.timeout(10_000)]));
          articles = input.fromOutput(response.structured);
          model = response.model;
        } catch { /* All provider outcomes settle through the shared ledger. This briefing falls back locally. */ }
        finally { this.inference.delete(briefing.request_id); done(); }
      }
    }
    signal.throwIfAborted();
    return this.db.transaction(async tx => {
      await tx.raw('select pg_advisory_xact_lock_shared(4849158, 81)');
      const finished = clock();
      const latest = await settings(tx, user, true);
      if (!latest?.prefs.briefing || localTime(finished, latest.zone).day !== date ||
        !await this.owns(tx, lease, finished).forUpdate().first()) return 'stale';
      const content: BriefingContent = { articles: [],
        ...(briefing.kind === 'daily' && {scheduledTime:current.prefs.briefingTime}) };
      if (latest.personalized) {
        if (articles.length) {
          const ids = articles.map(article => article.id);
          const eligible = new Set(await completedFeed(tx, user, finished).whereIn('a.id', ids).pluck('a.id'));
          if (latest.channels && eligible.size < ids.length) {
            for (const item of await channelMatches(tx, user, finished, 12)) eligible.add(item.id);
          }
          content.articles = articles.filter(article => eligible.has(article.id));
        }
        const monitors = await monitorStorage(tx) !== 'ready' ? [] : await tx('jarvis_automations').where({user_id:user,enabled:true})
          .whereBetween('next_at',[now,new Date(+now+day)]).orderBy('next_at').limit(3);
        if (monitors.length) content.monitors = monitors.map(m=>({id:m.id,at:m.next_at.toISOString()}));
        if (lapse?.execution) content.pluginExecutionId = lapse.execution;
        if (lapse?.status) content.lapseStatus = lapse.status;
        if (insight && latest.prefs.personalInsights && await insightView(tx, user, insight)) content.insight = insight;
      }
      const method = model ? model.provider === 'mock' ? 'mock' : 'ai' : 'local';
      await tx('jarvis_briefings').where({ id: briefing.id }).update({
        status: 'ready', content, input_fingerprint: inputHash, method,
        provider_key: model?.provider ?? null, model_id: model?.id ?? null, generated_at: finished, updated_at: finished,
      });
      await tx('jarvis_proactive_state').where({ user_id: user }).update({ next_briefing_at: tomorrow, last_local_date: date });
      if (briefing.kind === 'daily' && (content.articles.length || content.insight || content.pluginExecutionId || !latest.prefs.skipQuietBriefing)) {
        await addEvent(tx, this.config, {
          user, kind: 'briefing', localDay: date, eventKey: 'briefing:' + date, briefing, title: 'Your daily briefing is ready',
          body: content.articles.length || content.insight || content.pluginExecutionId ? 'Catch up on the updates selected for today.' : 'A quiet briefing is ready to read.',
          expiresAt: briefing.expires_at,
        }, latest.prefs.push, finished);
      }
      return 'ready';
    });
  }

  private alert(lease: Lease, now: Date) {
    const user = lease.user_id;
    return this.db.transaction(async tx => {
      await tx.raw('select pg_advisory_xact_lock_shared(4849158, 81)');
      const current = await settings(tx, user, true);
      if (!await this.owns(tx, lease, now).forUpdate().first()) return 'stale';
      const row = tx('jarvis_proactive_state').where({ user_id: user });
      if (!current?.personalized || !current.prefs.maxDailyAlerts || (!current.prefs.radarAlerts && !current.prefs.personalInsights)) {
        await row.update({ next_alert_at: null });
        return 'idle';
      }
      const quiet = quietUntil(now, current.zone, current.prefs.quietStart, current.prefs.quietEnd);
      if (quiet) { await row.update({ next_alert_at: quiet }); return 'quiet'; }
      const { day: date } = localTime(now, current.zone);
      const existing = await tx('jarvis_notifications').where({ user_id: user, local_date: date }).whereIn('kind', ['radar', 'insight'])
        .count('* as total').first();
      let remaining = current.prefs.maxDailyAlerts - Number(existing?.total ?? 0);
      if (remaining <= 0) {
        await row.update({ next_alert_at: localInstant(daysAfter(date, 1), '00:00', current.zone) });
        return 'capped';
      }

      const stories = await rankedArticles(tx, user, now, 1, this.config.proactive.threshold);
      const sentStories = new Set<string>();
      let created = 0;
      if (current.prefs.radarAlerts && (!lease.last_radar_at || +now - +lease.last_radar_at >= 2 * hour)) {
        const previous = await tx('jarvis_notifications').where({ user_id: user, kind: 'radar' })
          .whereRaw('(array[article_id] || related_articles) && ?::uuid[]', [stories.map(story => story.id)])
          .select('article_id', 'related_articles');
        const already = new Set(previous.flatMap(item => [item.article_id, ...item.related_articles]));
        const tracked = await tx('jarvis_notifications').where({user_id:user,kind:'insight'})
          .whereRaw("evidence->>'kind'='monitor'").select('evidence');
        for (const note of tracked) if (note.evidence.articleId) already.add(note.evidence.articleId);
        const eligible = (await followed(tx, user, stories.filter(story => !already.has(story.id)), current.channels))
          .filter(item => item.priority >= 3 || !current.channels && item.article.score >= Math.max(95, this.config.proactive.threshold));
        const next = eligible[0];
        const sharedTopics = new Set(next?.article.topics.map(normalized));
        const related = next && next.priority >= 3 ? eligible.slice(1).filter(item => item.priority >= 3 &&
          item.article.topics.some(label => sharedTopics.has(normalized(label)))).slice(0, 2).map(item => item.article.id) : [];
        if (next && await addEvent(tx, this.config, {
          user, kind: 'radar', eventKey: 'radar:' + next.article.id, title: 'A notable update in Radar', body: next.article.title.slice(0, 240),
          articleId: next.article.id, related, localDay: date, expiresAt: new Date(+now + 7 * day), priority: 2,
        }, current.prefs.push, now)) {
          await row.clone().update({ last_radar_at: now });
          sentStories.add(next.article.id);
          for (const id of related) sentStories.add(id);
          remaining--;
          created++;
        }
      }
      if (remaining > 0 && current.prefs.personalInsights && (!lease.last_insight_at || +now - +lease.last_insight_at >= 7 * day)) {
        const evidence = await findInsight(tx, user, date, stories.filter(story => !sentStories.has(story.id)));
        if (evidence && await addEvent(tx, this.config, {
          user, kind: 'insight', eventKey: 'insight:' + evidence.kind + ':' + evidence.id + ':' + (evidence.kind === 'goal' ? evidence.target : evidence.articleId),
          title: 'A personal insight is ready', body: 'Open JARVIS to see what it is based on.',
          evidence, localDay: date, expiresAt: new Date(+now + 7 * day),
        }, current.prefs.push, now)) {
          await row.clone().update({ last_insight_at: now });
          created++;
        }
      }
      await row.update({ next_alert_at: new Date(+now + 15 * minute) });
      return created ? 'created' : 'idle';
    });
  }
}
