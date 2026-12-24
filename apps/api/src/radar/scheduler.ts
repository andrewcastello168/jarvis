import type { Knex } from 'knex';
import { scheduled } from '../internal/schedules.js';
import { Inject, Injectable, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { DB, CONFIG, type Config } from '../config.js';
import { RadarRanking } from './ranking.js';

@Injectable()
export class RadarScheduler implements OnModuleInit, OnModuleDestroy {
  private readonly stop = new AbortController();
  private timer?: ReturnType<typeof setInterval>;
  private running?: Promise<void>;

  constructor(@Inject(DB) private readonly db: Knex, @Inject(CONFIG) private readonly config: Config, private readonly ranking: RadarRanking) {}

  onModuleInit() {
    if (!this.config.radar.enabled) return;
    const tick = () => {
      if (this.running || this.stop.signal.aborted) return;
      this.running = scheduled(this.db, this.config, 'radar', () => this.ranking.runBatch(this.stop.signal)).then(() => {}).catch(() => {
        console.error('JARVIS Radar ranking cycle did not complete.');
      }).finally(() => { this.running = undefined; });
    };
    this.timer = setInterval(tick, this.config.radar.tickMs);
    this.timer.unref();
    tick();
  }

  async onModuleDestroy() {
    clearInterval(this.timer);
    this.stop.abort();
    await this.running;
  }
}
