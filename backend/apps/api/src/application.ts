import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module.js';

export async function createApplication(logger: false | undefined = undefined) {
  const app = await NestFactory.create(AppModule, { logger, rawBody: true });
  app.setGlobalPrefix('api');
  const origins = (process.env.CORS_ORIGINS ?? '')
    .split(',').map((value) => value.trim()).filter(Boolean);
  if (origins.length) app.enableCors({ origin: origins });
  app.enableShutdownHooks();
  return app;
}
