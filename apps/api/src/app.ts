import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import type { NextFunction, Request, Response } from 'express';
import type { Knex } from 'knex';
import { refreshManagement } from './admin/runtime.js';
import { AppModule } from './app.module.js';
import type { Config } from './config.js';
import type { AiProvider } from './ai/contracts.js';
import { ErrorResponseFilter } from './http.js';

export async function createApp(db: Knex, config: Config, quiet = false, provider: AiProvider | null = null) {
  const app = await NestFactory.create(AppModule.register(db, config, provider), { logger: quiet ? false : ['log', 'warn', 'error'], abortOnError: false });
  app.getHttpAdapter().getInstance().disable('x-powered-by');
  app.use((_request: Request, response: Response, next: NextFunction) => {
    response.setHeader('Cache-Control', 'no-store');
    next();
  });
  const current = await db.raw("select to_regclass('jarvis_system') as management");
  if (current.rows[0].management) {
    config.management.available = true;
    app.use(async (request: Request, _response: Response, next: NextFunction) => {
      try {
        if (request.path === '/plugins/lapse/callback' || request.headers.authorization || request.path.startsWith('/internal/jobs/')) await refreshManagement(db, config);
        next();
      } catch { next(new Error('Runtime policy unavailable.')); }
    });
  }
  app.enableCors({ origin: config.webOrigins, credentials: true, allowedHeaders: ['Authorization', 'Content-Type'] });
  app.useGlobalFilters(new ErrorResponseFilter());
  return app;
}
