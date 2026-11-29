import { Inject, Injectable, Logger, Optional, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import type { Knex } from 'knex';
import { CONFIG, DB, type Config } from '../config';
import { PluginService } from '../plugins/service';
import { PushDelivery } from './delivery';
import { ProactiveEngine } from './engine';
import { day, type Scope } from './types';

@Injectable()
export class ProactiveScheduler implements OnModuleInit, OnModuleDestroy {
  private readonly stop = new AbortController();
  private readonly logger = new Logger(ProactiveScheduler.name);
  private timer?: ReturnType<typeof setInterval>;
  private active?: Promise<void>;

  constructor(@Inject(DB) private readonly db: Knex, @Inject(CONFIG) private readonly config: Config,
    private readonly engine: ProactiveEngine, private readonly delivery: PushDelivery, @Optional() private readonly plugins?: PluginService) {}

  onModuleInit() {
    if (!this.config.proactive.enabled) return;
    this.timer = setInterval(() => {
      if (this.active || this.stop.signal.aborted) return;
      this.active = this.cycle(this.stop.signal).catch(() => { this.logger.warn('A proactive worker cycle failed.'); })
        .finally(() => { this.active = undefined; });
    }, this.config.proactive.tickMs);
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
    await this.run('briefings', signal);
    await this.run('alerts', signal);
    await this.delivery.process(signal);
    await this.delivery.receipts(signal);
    if (!signal.aborted) await this.prune();
  }
}
