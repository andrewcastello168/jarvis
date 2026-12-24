import { AdminGuard, AccountController } from './admin/access.js';
import { AdminController } from './admin/controller.js';
import { ProviderController } from './admin/providers.js';
import { CatalogController } from './admin/catalog.js';
import { ChannelsController } from './personalization/controller.js';
import { InterestRecommendations } from './personalization/recommendations.js';
import { ChannelSubscriptions } from './personalization/subscriptions.js';
import { InterestValidation } from './personalization/validation.js';
import { Controller, type DynamicModule, Get, Module } from '@nestjs/common';
import type { Knex } from 'knex';
import { AccessGuard, AuthController, AuthRateLimit, AuthService } from './auth.js';
import { CONFIG, DB, type Config } from './config.js';
import { PersonalController, PersonalService } from './personal.js';
import { BrainController } from './ai/controller.js';
import { AI_PROVIDER_OVERRIDE, BrainService } from './ai/service.js';
import { AssistantController } from './assistant/controller.js';
import { ConversationService } from './assistant/conversations.js';
import { ContextService } from './assistant/context.js';
import { MemoryService } from './assistant/memories.js';
import { MemoryWorker } from './assistant/memory-worker.js';
import { DiscoveryController } from './discovery/controller.js';
import { DiscoveryPoller } from './discovery/poller.js';
import { SecureFeedHttp } from './discovery/http.js';
import { InternalJobs, JobRunner } from './internal/jobs.js';
import { DiscoveryScheduler } from './discovery/scheduler.js';
import { RadarController } from './radar/controller.js';
import { RadarRanking } from './radar/ranking.js';
import { RadarScheduler } from './radar/scheduler.js';
import { TopicCatalog } from './topics/catalog.js';
import { TopicCollection } from './topics/collection.js';
import { TopicController } from './topics/controller.js';
import { TOPIC_TRANSPORT, TopicWorker } from './topics/worker.js';
import { AutomationController, Automations } from './proactive/automations.js';
import { ProactiveController } from './proactive/controller.js';
import { ProactiveEngine } from './proactive/engine.js';
import { DeviceService } from './proactive/devices.js';
import { DELIVERY_PROVIDER_OVERRIDE, PushDelivery } from './proactive/delivery.js';
import { ProactiveScheduler } from './proactive/scheduler.js';
import { PluginController, LapseCallback } from './plugins/controller.js';
import { PluginRouting } from './plugins/routing.js';
import { PLUGIN_ADAPTER_OVERRIDE, PluginService } from './plugins/service.js';
import type { AiProvider } from './ai/contracts.js';

@Controller()
class HealthController {
  @Get(['', 'health'])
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
