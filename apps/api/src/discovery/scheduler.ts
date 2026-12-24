import { scheduled } from '../internal/schedules.js';
import { Inject, Injectable, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import type { Knex } from 'knex';
import { CONFIG, DB, type Config } from '../config.js';
import { SecureFeedHttp } from './http.js';
import { DiscoveryPoller } from './poller.js';

@Injectable()
export class DiscoveryScheduler implements OnModuleInit, OnModuleDestroy {
  private readonly stop = new AbortController();
  private timer?: ReturnType<typeof setInterval>;
  private running?: Promise<void>;

  constructor(@Inject(DB) private readonly db: Knex, @Inject(CONFIG) private readonly config: Config) {}

  onModuleInit() {
    const settings = this.config.discovery;
    if (!settings.enabled) return;
    const poller = new DiscoveryPoller(this.db, settings, new SecureFeedHttp(settings.maxBytes));
    const tick = () => {
      if (this.running || this.stop.signal.aborted) return;
      this.running = scheduled(this.db, this.config, 'discovery', () => poller.runCycle(this.stop.signal, undefined, { hourly: true })).then(() => {}).catch(() => {
        // Keep the next tick available without printing database, source, or transport details.
        console.error('JARVIS discovery polling cycle did not complete.');
      }).finally(() => { this.running = undefined; });
    };
    this.timer = setInterval(tick, settings.tickMs);
    this.timer.unref();
    tick();
  }

  async onModuleDestroy() {
    clearInterval(this.timer);
    this.stop.abort();
    await this.running;
  }
}
