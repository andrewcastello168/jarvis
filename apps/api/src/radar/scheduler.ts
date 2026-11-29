import { Inject, Injectable, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { CONFIG, type Config } from '../config';
import { RadarRanking } from './ranking';

@Injectable()
export class RadarScheduler implements OnModuleInit, OnModuleDestroy {
  private readonly stop = new AbortController();
  private timer?: ReturnType<typeof setInterval>;
  private running?: Promise<void>;

  constructor(@Inject(CONFIG) private readonly config: Config, private readonly ranking: RadarRanking) {}

  onModuleInit() {
    if (!this.config.radar.enabled) return;
    const tick = () => {
      if (this.running || this.stop.signal.aborted) return;
      this.running = this.ranking.runOne(this.stop.signal).then(() => {}).catch(() => {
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
