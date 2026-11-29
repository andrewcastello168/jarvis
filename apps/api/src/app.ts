import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import type { NextFunction, Request, Response } from 'express';
import type { Knex } from 'knex';
import { AppModule } from './app.module';
import type { Config } from './config';
import type { AiProvider } from './ai/contracts';
import { ErrorResponseFilter } from './http';

export async function createApp(db: Knex, config: Config, quiet = false, provider: AiProvider | null = null, speechTransport: typeof fetch = fetch) {
  const app = await NestFactory.create(AppModule.register(db, config, provider, speechTransport), { logger: quiet ? false : ['log', 'warn', 'error'], abortOnError: false });
  app.getHttpAdapter().getInstance().disable('x-powered-by');
  app.use((_request: Request, response: Response, next: NextFunction) => {
    response.setHeader('Cache-Control', 'no-store');
    next();
  });
  app.enableCors({ origin: config.webOrigins, credentials: true, allowedHeaders: ['Authorization', 'Content-Type'] });
  app.useGlobalFilters(new ErrorResponseFilter());
  return app;
}
