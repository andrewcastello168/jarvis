import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import type { NextFunction, Request, Response } from 'express';
import type { Knex } from 'knex';
import { AppModule } from './app.module';
import type { Config } from './config';
import { ErrorResponseFilter } from './http';

export async function createApp(db: Knex, config: Config, quiet = false) {
  const app = await NestFactory.create(AppModule.register(db, config), { logger: quiet ? false : ['log', 'warn', 'error'], abortOnError: false });
  app.getHttpAdapter().getInstance().disable('x-powered-by');
  app.use((_request: Request, response: Response, next: NextFunction) => {
    response.setHeader('Cache-Control', 'no-store');
    next();
  });
  app.enableCors({ origin: config.webOrigins, credentials: true, allowedHeaders: ['Authorization', 'Content-Type'] });
  app.useGlobalFilters(new ErrorResponseFilter());
  return app;
}
