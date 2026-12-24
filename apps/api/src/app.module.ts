import { AdminGuard, AccountController } from './admin/access';
import { AdminController } from './admin/controller';
import { ProviderController } from './admin/providers';
import { CatalogController } from './admin/catalog';
import { ChannelsController } from './personalization/controller';
import { InterestRecommendations } from './personalization/recommendations';
import { ChannelSubscriptions } from './personalization/subscriptions';
import { InterestValidation } from './personalization/validation';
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
import { DiscoveryPoller } from './discovery/poller';
import { SecureFeedHttp } from './discovery/http';
import { InternalJobs, JobRunner } from './internal/jobs';
import { DiscoveryScheduler } from './discovery/scheduler';
import { RadarController } from './radar/controller';
import { RadarRanking } from './radar/ranking';
import { RadarScheduler } from './radar/scheduler';
import { TopicCatalog } from './topics/catalog';
import { TopicCollection } from './topics/collection';
import { TopicController } from './topics/controller';
import { TOPIC_TRANSPORT, TopicWorker } from './topics/worker';
import { AutomationController, Automations } from './proactive/automations';
import { ProactiveController } from './proactive/controller';
import { ProactiveEngine } from './proactive/engine';
import { DeviceService } from './proactive/devices';
import { DELIVERY_PROVIDER_OVERRIDE, PushDelivery } from './proactive/delivery';
import { ProactiveScheduler } from './proactive/scheduler';
import { PluginController, LapseCallback } from './plugins/controller';
import { PluginRouting } from './plugins/routing';
import { PLUGIN_ADAPTER_OVERRIDE, PluginService } from './plugins/service';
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
      controllers: [AutomationController, HealthController, AdminController, AccountController, CatalogController, ProviderController, AuthController, PersonalController, BrainController, AssistantController, DiscoveryController, RadarController, TopicController, ChannelsController, ProactiveController, PluginController, LapseCallback, InternalJobs],
      providers: [JobRunner, AuthService, AuthRateLimit, AccessGuard, AdminGuard, PersonalService, BrainService, ConversationService, ContextService, MemoryService, MemoryWorker, DiscoveryScheduler, RadarRanking, RadarScheduler, TopicCatalog, TopicCollection, TopicWorker, InterestRecommendations, ChannelSubscriptions, InterestValidation,
        PluginService, PluginRouting, { provide: PLUGIN_ADAPTER_OVERRIDE, useValue: null },
        Automations, ProactiveEngine, DeviceService, PushDelivery, ProactiveScheduler, { provide: DELIVERY_PROVIDER_OVERRIDE, useValue: null },
        { provide: DiscoveryPoller, inject: [DB, CONFIG],
          useFactory: (database: Knex, runtime: Config) => new DiscoveryPoller(database, runtime.discovery, new SecureFeedHttp(runtime.discovery.maxBytes)) },
        { provide: TOPIC_TRANSPORT, useValue: null },
        { provide: AI_PROVIDER_OVERRIDE, useValue: provider },
        { provide: DB, useValue: db }, { provide: CONFIG, useValue: config }],
    };
  }
}
