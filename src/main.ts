import 'reflect-metadata';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from './app.module';
import { configureApp } from './app.setup';
import { EnvVars } from './config/env.validation';

async function bootstrap() {
  // rawBody is needed to verify payment webhook signatures
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    bufferLogs: true,
    rawBody: true,
  });
  configureApp(app);
  app.enableShutdownHooks();
  const config = app.get<ConfigService<EnvVars, true>>(ConfigService);
  // Without this, every client behind a proxy shares the proxy's IP (and one rate-limit bucket).
  const hops = config.get('TRUST_PROXY_HOPS', { infer: true });
  if (hops > 0) app.set('trust proxy', hops);
  const port = config.get('PORT', { infer: true });
  await app.listen(port, '0.0.0.0');
}

bootstrap();
