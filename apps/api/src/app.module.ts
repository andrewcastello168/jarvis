import { Controller, type DynamicModule, Get, Module } from '@nestjs/common';
import type { Knex } from 'knex';
import { AccessGuard, AuthController, AuthRateLimit, AuthService } from './auth';
import { CONFIG, DB, type Config } from './config';
import { PersonalController, PersonalService } from './personal';
import { BrainController } from './ai/controller';
import { AI_PROVIDER_OVERRIDE, BrainService } from './ai/service';
import { AssistantController } from './assistant/controller';
import { ConversationService } from './assistant/conversations';
import { ContextService } from './assistant/context';
import { MemoryService } from './assistant/memories';
import { MemoryWorker } from './assistant/memory-worker';
import { DiscoveryController } from './discovery/controller';
import { DiscoveryScheduler } from './discovery/scheduler';
import { RadarController } from './radar/controller';
import { RadarRanking } from './radar/ranking';
import { RadarScheduler } from './radar/scheduler';
import { TopicCatalog } from './topics/catalog';
import { TopicController } from './topics/controller';
import { TOPIC_TRANSPORT, TopicWorker } from './topics/worker';
import { ProactiveController } from './proactive/controller';
import { ProactiveEngine } from './proactive/engine';
import { DeviceService } from './proactive/devices';
import { DELIVERY_PROVIDER_OVERRIDE, PushDelivery } from './proactive/delivery';
import { ProactiveScheduler } from './proactive/scheduler';
import { PluginController } from './plugins/controller';
import { PluginRouting } from './plugins/routing';
import { PLUGIN_ADAPTER_OVERRIDE, PluginService } from './plugins/service';
import { VoiceController } from './voice/controller';
import { VoiceService } from './voice/service';
import { SPEECH_TRANSPORT } from './voice/providers';
import type { AiProvider } from './ai/contracts';

@Controller('health')
class HealthController {
  @Get()
  check() { return { status: 'ok' }; }
}

@Module({})
export class AppModule {
  static register(db: Knex, config: Config, provider: AiProvider | null, speechTransport: typeof fetch): DynamicModule {
    return {
      module: AppModule,
      controllers: [HealthController, AuthController, PersonalController, BrainController, AssistantController, DiscoveryController, RadarController, TopicController, ProactiveController, PluginController, VoiceController],
      providers: [AuthService, AuthRateLimit, AccessGuard, PersonalService, BrainService, ConversationService, ContextService, MemoryService, MemoryWorker, DiscoveryScheduler, RadarRanking, RadarScheduler, TopicCatalog, TopicWorker,
        VoiceService, { provide: SPEECH_TRANSPORT, useValue: speechTransport },
        PluginService, PluginRouting, { provide: PLUGIN_ADAPTER_OVERRIDE, useValue: null },
        ProactiveEngine, DeviceService, PushDelivery, ProactiveScheduler, { provide: DELIVERY_PROVIDER_OVERRIDE, useValue: null },
        { provide: TOPIC_TRANSPORT, useValue: null },
        { provide: AI_PROVIDER_OVERRIDE, useValue: provider },
        { provide: DB, useValue: db }, { provide: CONFIG, useValue: config }],
    };
  }
}
