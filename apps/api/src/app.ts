import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import type { NextFunction, Request, Response } from 'express';
import type { IncomingMessage, RequestListener, ServerResponse } from 'node:http';
import knex, { type Knex } from 'knex';
import { refreshManagement } from './admin/runtime.js';
import { AppModule } from './app.module.js';
import { readConfig, type Config } from './config.js';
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

// Vercel loads src/app directly and owns the HTTP listener.
let ready: Promise<RequestListener> | undefined;

async function initializeHandler(): Promise<RequestListener> {
  const config = readConfig({ ...process.env, VERCEL: '1' });
  const db = knex((await import('../knexfile.cjs')).default);
  let app: Awaited<ReturnType<typeof createApp>> | undefined;
  try {
    app = await createApp(db, config, true);
    await app.init();
    return app.getHttpAdapter().getInstance();
  } catch (error) {
    try {
      await app?.close();
    } finally {
      await db.destroy();
    }
    throw error;
  }
}

export default async function handler(request: IncomingMessage, response: ServerResponse) {
  // Concurrent cold requests share initialization. A failed start can recover.
  ready ??= initializeHandler().catch((error: unknown) => {
    ready = undefined;
    const message = error instanceof Error ? error.message : '';
    console.error(message.startsWith('Invalid JARVIS environment:') || message.startsWith('Configure JARVIS_DATABASE_URL ')
      ? message : 'JARVIS startup failed. Check API configuration, database connectivity and schema.');
    throw new Error('JARVIS API initialization failed.');
  });
  const serve = await ready;
  serve(request, response);
}
