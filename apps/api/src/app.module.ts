import { Controller, type DynamicModule, Get, Module } from '@nestjs/common';
import type { Knex } from 'knex';
import { AccessGuard, AuthController, AuthRateLimit, AuthService } from './auth';
import { CONFIG, DB, type Config } from './config';
import { PersonalController, PersonalService } from './personal';
import { BrainController } from './ai/controller';
import { AI_PROVIDER_OVERRIDE, BrainService } from './ai/service';
import type { AiProvider } from './ai/contracts';

@Controller('health')
class HealthController {
  @Get()
  check() { return { status: 'ok' }; }
}

@Module({})
export class AppModule {
  static register(db: Knex, config: Config, provider: AiProvider | null): DynamicModule {
    return {
      module: AppModule,
      controllers: [HealthController, AuthController, PersonalController, BrainController],
      providers: [AuthService, AuthRateLimit, AccessGuard, PersonalService, BrainService,
        { provide: AI_PROVIDER_OVERRIDE, useValue: provider },
        { provide: DB, useValue: db }, { provide: CONFIG, useValue: config }],
    };
  }
}
