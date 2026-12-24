import { Inject, Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { Knex } from 'knex';
import { AiFailure } from '../ai/contracts.js';
import { BrainService } from '../ai/service.js';
import { ContextService } from '../assistant/context.js';
import { CONFIG, DB, type Config } from '../config.js';
import { calendarDate } from '../schemas.js';
import { subscriptionSignals } from '../topics/signals.js';
import { articleQuery, normalized, shortlist } from './candidates.js';
import { radarResult, scoringRequest } from './scoring.js';
import { evaluationMs, fingerprint, recentMs, utcDay, type Candidate, type Method, type RadarState,
  type Recommendation, type Signal, type Watchlist } from './types.js';

type RankMode = 'auto' | 'local' | 'advanced';
type Claim = { state: RadarState; token: string; mode: RankMode };
type Inputs = Awaited<ReturnType<RadarRanking['inputs']>>;
type Scored = { result: Recommendation; method: Method; model?: { provider: string; id: string } };
const hourMs = 60 * 60 * 1000;
const cleared = { lease_id: null, lease_until: null };
const unadmitted = new Set(['AI_CAPACITY', 'AI_RATE_LIMITED', 'AI_BUDGET_EXCEEDED', 'INPUT_LIMIT', 'MODEL_CAPABILITY', 'AI_CANCELLED', 'PROVIDER_UNAVAILABLE']);
const languageCodes: Record<string, string> = { English: 'en', 'Bahasa Indonesia': 'id', Español: 'es', Français: 'fr', 日本語: 'ja' };

@Injectable()
export class RadarRanking {
  private active?: { userId: string; controller: AbortController; done: Promise<void> };
  readonly policyVersion: string;

  constructor(@Inject(DB) private readonly db: Knex, @Inject(CONFIG) private readonly config: Config,
    private readonly brain: BrainService, private readonly context: ContextService) {
    this.policyVersion = `radar-v1-channels-${config.radar.threshold}`;
  }

  async settings(userId: string) {
    const [prefs, profile] = await Promise.all([
      this.db('jarvis_preferences').where({ user_id: userId }).first('privacy', 'discovery'),
      this.db('jarvis_profiles').where({ user_id: userId }).first('language', 'onboarded_at', this.db.raw("to_jsonb(jarvis_profiles)->>'channel_model' = 'true' as channel_model")),
    ]);
    return {
      personalized: !!prefs && prefs.privacy?.personalization !== false,
      consent: prefs?.privacy?.radarAiConsent === true,
      explore: prefs?.discovery?.explore !== false,
      onboarded: !!profile?.onboarded_at,
      channels: profile?.channel_model === true,
      language: languageCodes[profile?.language as string],
    };
  }

  async inputs(userId: string) {
    const settings = await this.settings(userId);
    const signals: Signal[] = [];
    if (settings.personalized && settings.onboarded) {
      const [privateSignals, watchlists] = await Promise.all([
        settings.channels ? [] : this.context.forRadar(userId),
        this.db<Watchlist>('jarvis_watchlists').where({ user_id: userId, enabled: true })
          .modify(query => { if (settings.channels) query.whereNotNull('topic_id'); })
          .orderBy('priority', 'desc').orderBy('id').limit(40),
      ]);
      signals.push(...privateSignals, ...await subscriptionSignals(this.db, watchlists));
    }
    const canonical = signals.map(signal => JSON.stringify([signal.kind, normalized(signal.text), signal.priority, signal.sourceId, signal.mappedSourceIds])).sort();
    return { settings, signals, hash: fingerprint([canonical, settings.language, settings.personalized, settings.consent, settings.explore, settings.channels]) };
  }

  configured() { return this.config.radar.aiEnabled && this.brain.canRun('radar_scoring'); }

  async yieldToChat(userId: string) {
    const active = this.active;
    if (!active || (active.userId !== userId && this.config.ai.appConcurrency > 1)) return;
    active.controller.abort();
    await Promise.race([active.done, new Promise<void>(resolve => setTimeout(resolve, 700))]);
  }

  private async claim(mode: RankMode, userId?: string): Promise<Claim | undefined> {
    return this.db.transaction(async tx => {
      const now = new Date();
      const day = utcDay();
      const seed = tx('jarvis_profiles as p').join('jarvis_preferences as f', 'f.user_id', 'p.user_id')
        .whereNotNull('p.onboarded_at').whereRaw("f.privacy->'personalization' is distinct from 'false'::jsonb")
        .whereNotExists(tx('jarvis_radar_state as r').select(1).whereRaw('p.user_id = r.user_id'))
        .select('p.user_id').orderBy('p.user_id').limit(8);
      if (userId) seed.where('p.user_id', userId);
      await tx('jarvis_radar_state').insert(seed).onConflict('user_id').ignore();
      const due = tx<RadarState>('jarvis_radar_state as r').select<RadarState[]>('r.*')
        .join('jarvis_preferences as f', 'f.user_id', 'r.user_id').join('jarvis_profiles as p', 'p.user_id', 'r.user_id')
        .whereNotNull('p.onboarded_at').whereRaw("f.privacy->'personalization' is distinct from 'false'::jsonb")
        .join('jarvis_users as u', 'u.id', 'p.user_id').where('u.status', 'active')
        .where(builder => builder.whereNull('r.lease_until').orWhere('r.lease_until', '<=', now));
      const next = mode === 'advanced' ? 'r.next_ai_at' : 'r.next_run_at';
      due.where(next, '<=', now);
      if (mode === 'advanced') {
        due.whereNotNull('r.last_ranked_at').whereRaw("f.privacy->'radarAiConsent' = 'true'::jsonb")
          .whereRaw('(r.ai_run_day is distinct from ?::date or r.ai_runs_today < ?)', [day, this.config.radar.aiRunsPerDay]);
      } else {
        due.whereRaw('(r.run_day is distinct from ?::date or r.runs_today < ?)', [day, this.config.radar.runsPerDay]);
      }
      if (userId) due.where('r.user_id', userId);
      const state = await due.orderBy(next).orderBy('r.user_id').limit(1).forUpdate('r').skipLocked().first();
      if (!state) return undefined;
      const token = randomUUID();
      const previousDay = typeof state.run_day === 'string' ? state.run_day.slice(0, 10) : state.run_day
        ? [state.run_day.getFullYear(), state.run_day.getMonth() + 1, state.run_day.getDate()].map((n, i) => String(n).padStart(i ? 2 : 4, '0')).join('-') : null;
      const eaten = previousDay === day ? state.runs_today : 0;
      await tx<RadarState>('jarvis_radar_state').where({ user_id: state.user_id }).update({
        lease_id: token, lease_until: new Date(+now + 75_000), input_revision: state.revision,
        ...(mode !== 'advanced' && { run_day: day, runs_today: eaten + 1 }), evaluations: tx.raw('?::jsonb', [JSON.stringify(state.evaluations.filter(item => Date.now() - item.at < evaluationMs))]),
      });
      return { state, token, mode };
    });
  }

  private own(claim: Claim, db = this.db) {
    return db<RadarState>('jarvis_radar_state').where({
      user_id: claim.state.user_id, revision: claim.state.revision, lease_id: claim.token,
    }).where('lease_until', '>', new Date());
  }

  private evaluationKey(candidate: Candidate, input: Inputs) {
    return fingerprint([this.policyVersion, this.brain.route('radar_scoring')?.id, input.hash, candidate.articleHash,
      candidate.type, candidate.kinds]);
  }

  private async candidates(userId: string, input: Inputs) {
    const feedback = await this.db('jarvis_feedback as f').join('jarvis_articles as a', 'a.id', 'f.article_id')
      .where({ 'f.user_id': userId, 'f.vote': 1 }).where('f.updated_at', '>=', new Date(Date.now() - 30 * 86_400_000))
      .orderBy('f.updated_at', 'desc').orderBy('f.article_id').limit(12).select('a.topics');
    const liked = [...new Set(feedback.flatMap(row => row.topics as string[]))].slice(0, 8);
    // Likes can extend established scope, but cannot start a feed from an empty profile.
    const signals: Signal[] = input.signals.length
      ? [...input.signals, ...liked.map(text => ({ text, kind: 'feedback' as const, priority: 3 }))] : [];
    if (!signals.length) return [];
    const articles = await articleQuery(this.db, signals).orderByRaw('coalesce(published_at, fetched_at) desc').orderBy('id')
      .limit(this.config.radar.maxCandidates * 6);
    if (!articles.length) return [];
    const votes = await this.db('jarvis_feedback').where({ user_id: userId }).whereIn('article_id', articles.map(row => row.id))
      .select('article_id', 'vote', 'dismissed_at');
    return shortlist(articles, signals, { count: this.config.radar.maxCandidates, explore: !input.settings.channels && input.settings.explore, channels: input.settings.channels,
      language: input.settings.language, votes: new Map(votes.map(row => [row.article_id, row.vote])),
      dismissed: new Set(votes.filter(row => row.dismissed_at).map(row => row.article_id)),
    });
  }

  async runBatch(signal: AbortSignal) {
    const outcomes = [];
    for (let i = 0; i < 10 && !signal.aborted; i++) {
      const result = await this.runOne(signal, undefined, 'local');
      if (result.outcome === 'idle') break;
      outcomes.push(result.outcome);
    }
    const advanced = [];
    for (let i = 0; i < 2 && this.configured() && !signal.aborted; i++) {
      const result = await this.runOne(signal, undefined, 'advanced');
      if (result.outcome === 'idle') break;
      advanced.push(result);
    }
    return { outcomes, advanced };
  }

  async runOne(signal: AbortSignal, userId?: string, mode: RankMode = 'auto') {
    if (signal.aborted || (mode === 'advanced' && !this.configured())) return { outcome: 'idle', calls: 0 };
    const claim = await this.claim(mode, userId);
    if (!claim) return { outcome: 'idle', calls: 0 };
    try { return await this.rank(claim, signal); }
    catch {
      await this.release(claim, 'interrupted').catch(() => {});
      return { outcome: 'interrupted', calls: 0 };
    }
  }

  private async current(claim: Claim, input: Inputs, batch?: Candidate[]) {
    if (!await this.own(claim).first('user_id')) return false;
    const verified = await this.inputs(claim.state.user_id);
    if (!verified.settings.personalized || input.hash !== verified.hash) return false;
    if (batch?.length) {
      const rows = await this.db('jarvis_articles').whereIn('id', batch.map(item => item.article.id))
        .select('id', 'updated_at');
      if (rows.length !== batch.length || rows.some(row => +row.updated_at !== +batch.find(item => item.article.id === row.id)!.article.updated_at)) return false;
    }
    return true;
  }

  private async mark(claim: Claim, candidates: Candidate[], input: Inputs, firstBatch: boolean) {
    return this.db.transaction(async tx => {
      const state = await this.own(claim, tx).forUpdate().first();
      if (!state) return undefined;
      const day = utcDay();
      const dailyRuns = calendarDate(state.ai_run_day) === day ? state.ai_runs_today : 0;
      if (firstBatch && dailyRuns >= this.config.radar.aiRunsPerDay) return undefined;
      const requestId = randomUUID();
      const entries = candidates.map(candidate => ({ key: this.evaluationKey(candidate, input), requestId, at: Date.now() }));
      const evaluations = [...state.evaluations.filter(row => Date.now() - row.at < evaluationMs), ...entries].slice(-6000);
      await this.own(claim, tx).update({
        evaluations: tx.raw('?::jsonb', [JSON.stringify(evaluations)]),
        ...(firstBatch && { ai_run_day: day, ai_runs_today: dailyRuns + 1 }),
      });
      return requestId;
    });
  }

  private async finishEvaluation(claim: Claim, requestId: string, grades?: Map<string, boolean>, retry = false) {
    await this.db.transaction(async tx => {
      // Feedback or consent can rotate the revision during a provider call. A billed checkpoint still survives that change.
      const row = tx<RadarState>('jarvis_radar_state').where({ user_id: claim.state.user_id, lease_id: claim.token });
      const current = await row.clone().forUpdate().first();
      if (!current) return;
      const entries = current.evaluations.flatMap(entry => {
        if (entry.requestId !== requestId) return [entry];
        if (retry) return [];
        return [grades?.has(entry.key) ? { ...entry, rejected: !grades.get(entry.key) } : entry];
      });
      await row.update({ evaluations: tx.raw('?::jsonb', [JSON.stringify(entries)]) });
    });
  }

  private async rank(claim: Claim, signal: AbortSignal) {
    const { state } = claim;
    const userId = state.user_id;
    const input = await this.inputs(userId);
    if (!input.settings.personalized || !input.settings.onboarded || signal.aborted) {
      await this.release(claim, 'stale');
      return { outcome: 'stale', calls: 0 };
    }
    const policy = this.policyVersion;
    const collection = (await this.db('jarvis_articles').orderBy('updated_at', 'desc').first('updated_at'))?.updated_at as Date | undefined;
    const candidates = await this.candidates(userId, input);
    const candidateHash = fingerprint(candidates.map(item => [item.articleHash, item.type, item.kinds]));
    const aiEnabled = claim.mode !== 'local' && input.settings.consent && this.configured();
    if (!aiEnabled && state.last_revision === state.revision && state.last_context_fingerprint === input.hash &&
      state.last_policy_version === policy && state.last_candidates_fingerprint === candidateHash &&
      (!state.requested_at || (state.last_ranked_at && +state.requested_at <= +state.last_ranked_at))) {
      await this.release(claim, 'unchanged', collection, input.hash, candidateHash);
      return { outcome: 'unchanged', calls: 0 };
    }
    const evaluated = new Map(state.evaluations.filter(entry => Date.now() - entry.at < evaluationMs).map(entry => [entry.key, entry]));
    const pending = candidates.filter(item => !evaluated.has(this.evaluationKey(item, input)));
    const scored = new Map<string, Scored>();
    const rejected = new Set(candidates.filter(item => evaluated.get(this.evaluationKey(item, input))?.rejected).map(item => item.article.id));
    let calls = 0;
    const size = 4;
    let blocker = false;
    for (let start = 0; aiEnabled && start < pending.length && start < size * this.config.radar.maxBatches && !signal.aborted; start += size) {
      const batch = pending.slice(start, start + size);
      if (!await this.current(claim, input, batch)) break;
      const requestId = await this.mark(claim, batch, input, start === 0);
      if (!requestId) break;
      const controller = new AbortController();
      let done!: () => void;
      this.active = { userId, controller, done: new Promise<void>(resolve => { done = resolve; }) };
      let completed = false;
      try {
        const { structured, messages } = scoringRequest(batch);
        const result = await this.brain.complete({
          userId, requestId, purpose: 'radar_scoring', messages, structured,
          authorize: async () => input.settings.consent && await this.current(claim, input, batch),
        }, AbortSignal.any([signal, controller.signal, AbortSignal.timeout(8000)]));
        calls++;
        completed = true;
        const results = radarResult.parse(result.structured).items;
        const grades = new Map<string, boolean>();
        for (const score of results) {
          const candidate = batch.find(item => item.article.id === score.articleId)!;
          const qualifies = score.score >= this.config.radar.threshold;
          grades.set(this.evaluationKey(candidate, input), qualifies);
          if (qualifies) scored.set(score.articleId, { result: score, method: result.model.provider === 'mock' ? 'mock' : 'ai', model: result.model });
          else rejected.add(score.articleId);
        }
        await this.finishEvaluation(claim, requestId, grades);
      } catch (error) {
        blocker = true;
        // Admission failures can be deferred. Ambiguous calls remain checkpointed even if no result was saved.
        const admitted = await this.db('jarvis_token_usage').where({ user_id: userId, request_id: requestId }).first('cost_kind');
        if (!completed && admitted && admitted.cost_kind !== 'none') calls++;
        if (!admitted && error instanceof AiFailure && error.unbilled && unadmitted.has(error.code)) {
          await this.finishEvaluation(claim, requestId, undefined, true);
        }
        break;
      } finally { this.active = undefined; done(); }
    }
    for (const candidate of candidates) {
      if (scored.has(candidate.article.id) || rejected.has(candidate.article.id) || candidate.score < this.config.radar.threshold) continue;
      scored.set(candidate.article.id, { result: {
        articleId: candidate.article.id, score: candidate.score, explanation: candidate.reasons[0], recommendationType: candidate.type,
      }, method: 'heuristic' });
    }
    if (signal.aborted || !await this.current(claim, input, candidates)) {
      await this.release(claim, 'stale');
      return { outcome: 'stale', calls };
    }
    const outcome = !candidates.length ? 'empty' : !aiEnabled || blocker ? 'fallback'
      : !pending.length ? 'unchanged' : 'ranked';
    const saved = await this.persist(claim, input, candidates, scored, rejected, policy);
    await this.release(claim, saved ? outcome : 'stale', collection, saved ? input.hash : undefined, saved ? candidateHash : undefined);
    return { outcome: saved ? outcome : 'stale', calls };
  }

  private async persist(claim: Claim, input: Inputs, candidates: Candidate[], scored: Map<string, Scored>, rejected: Set<string>, policy: string) {
    return this.db.transaction(async tx => {
      const state = await this.own(claim, tx).forUpdate().first('user_id');
      if (!state) return false;
      const now = new Date();
      const base = () => tx('jarvis_feed').where({ user_id: state.user_id });
      await base().where(builder => builder.where('expires_at', '<=', now).orWhereNot('context_fingerprint', input.hash)
        .orWhereNot('policy_version', policy)).delete();
      if (rejected.size) await base().whereIn('article_id', [...rejected]).delete();
      if (!scored.size) return true;
      const prior = await base().whereIn('article_id', [...scored.keys()]).select('article_id', 'method', 'article_fingerprint');
      const entries = candidates.flatMap(candidate => {
        const score = scored.get(candidate.article.id);
        if (!score) return [];
        if (score.method === 'heuristic' && prior.some(row => row.article_id === candidate.article.id &&
          row.method !== 'heuristic' && row.article_fingerprint === candidate.articleHash)) return [];
        return [{
          user_id: state.user_id, article_id: candidate.article.id, score: score.result.score, explanation: score.result.explanation,
          recommendation_type: score.result.recommendationType, method: score.method, policy_version: policy,
          provider_key: score.model?.provider ?? null, model_id: score.model?.id ?? null,
          context_fingerprint: input.hash, article_fingerprint: candidate.articleHash, ranked_at: now, updated_at: now,
          expires_at: new Date(Math.min(+now + 7 * 86_400_000, +(candidate.article.published_at ?? candidate.article.fetched_at) + recentMs)),
        }];
      });
      if (entries.length) await tx('jarvis_feed').insert(entries).onConflict(['user_id', 'article_id']).merge();
      return true;
    });
  }

  private async release(claim: Claim, outcome: string, collection?: Date, contextHash?: string, candidateHash?: string) {
    const now = new Date();
    // Keep the hourly hosted pass eligible for the next cron tick despite start-time drift.
    const nextLocal = this.config.serverless && this.config.radar.intervalMs === hourMs
      ? new Date((Math.floor(+now / hourMs) + 1) * hourMs) : new Date(+now + this.config.radar.intervalMs);
    await this.db<RadarState>('jarvis_radar_state').where({ user_id: claim.state.user_id, lease_id: claim.token }).update({
      ...cleared,
      ...(claim.mode === 'advanced' ? { next_ai_at: new Date(+now + this.config.radar.intervalMs) } : { last_outcome: outcome, last_ranked_at: now,
      last_revision: claim.state.revision, last_collection_at: collection ?? null,
      last_context_fingerprint: contextHash ?? null, last_policy_version: this.policyVersion,
      last_candidates_fingerprint: candidateHash ?? null,
      next_run_at: this.db.raw('case when revision = ? then ?::timestamptz else least(next_run_at, ?::timestamptz) end',
        [claim.state.revision, nextLocal, now]), }),
    });
  }
}
