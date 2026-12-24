import { Automations } from './automations.js';
import { cleanup, scheduled } from '../internal/schedules.js';
import { Inject, Injectable, Logger, Optional, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import type { Knex } from 'knex';
import { CONFIG, DB, type Config } from '../config.js';
import { PluginService } from '../plugins/service.js';
import { PushDelivery } from './delivery.js';
import { ProactiveEngine } from './engine.js';
import { day, type Scope } from './types.js';

@Injectable()
export class ProactiveScheduler implements OnModuleInit, OnModuleDestroy {
  private readonly stop = new AbortController();
  private readonly logger = new Logger(ProactiveScheduler.name);
  private timer?: ReturnType<typeof setInterval>;
  private active?: Promise<void>;

  constructor(@Inject(DB) private readonly db: Knex, @Inject(CONFIG) private readonly config: Config,
    private readonly engine: ProactiveEngine, private readonly delivery: PushDelivery, @Optional() private readonly plugins?: PluginService,
    @Optional() private readonly tasks?: Automations) {}

  async monitors(signal:AbortSignal) { return await this.tasks?.runDue(signal) ?? 0; }

  onModuleInit() {
    if (!this.config.proactive.enabled) return;
    this.timer = setInterval(() => {
      if (this.active || this.stop.signal.aborted) return;
      this.active = this.cycle(this.stop.signal).catch(() => { this.logger.warn('A proactive worker cycle failed.'); })
        .finally(() => { this.active = undefined; });
    }, Math.min(this.config.proactive.tickMs, 60_000));
    this.timer.unref();
  }

  async onModuleDestroy() {
    clearInterval(this.timer);
    this.stop.abort();
    await this.active;
  }

  async run(scope: Scope, signal: AbortSignal) {
    const outcomes: string[] = [];
    for (let count = 0; count < this.config.proactive.batch && !signal.aborted; count++) {
      const outcome = await this.engine.runOne(scope, signal);
      // An account with a recalculated schedule might return idle while other accounts are due.
      outcomes.push(outcome);
    }
    return outcomes;
  }

  async prune(now = new Date()) {
    await this.plugins?.pruneExpired(now);
    for (const [table, column, time] of [
      ['jarvis_notification_history', 'created_at', new Date(+now - 30 * day)],
      ['jarvis_notifications', 'expires_at', now], ['jarvis_briefings', 'expires_at', now],
      ['jarvis_devices', 'revoked_at', new Date(+now - 90 * day)],
    ] as const) {
      const old = this.db(table).select('id').where(column, '<=', time).orderBy(column).limit(100);
      await this.db(table).whereIn('id', old).delete();
    }
  }

  private async cycle(signal: AbortSignal) {
    await scheduled(this.db, this.config, 'proactive', async () => ({
      briefings: await this.run('briefings', signal), alerts: await this.run('alerts', signal), monitors: await this.monitors(signal),
    }));
    await scheduled(this.db, this.config, 'notifications', async () => ({
      delivery: await this.delivery.process(signal), receipts: await this.delivery.receipts(signal),
    }));
    if (!signal.aborted) await scheduled(this.db, this.config, 'cleanup', async () => {
      await this.prune();
      if (this.config.management.available) await cleanup(this.db);
    });
  }
}
