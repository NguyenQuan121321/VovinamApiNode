import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import Redis from 'ioredis';
import { AppConfigModule } from '../config/app-config.module';
import { EnvService } from '../config/env.service';
import { REDIS_CLIENT, REDIS_KEYS } from './redis.constants';
import { RedisModule } from './redis.module';
import { RedisService, redactUrl } from './redis.service';

interface MockClient {
  status: string;
  connect: jest.Mock;
  ping: jest.Mock;
  quit: jest.Mock;
  disconnect: jest.Mock;
  on: jest.Mock;
}

jest.mock('ioredis', () => ({
  __esModule: true,
  default: jest.fn((): MockClient => ({
    status: 'ready',
    connect: jest.fn().mockResolvedValue('OK'),
    ping: jest.fn().mockResolvedValue('PONG'),
    quit: jest.fn().mockResolvedValue('OK'),
    disconnect: jest.fn(),
    on: jest.fn(),
  })),
}));

const REDIS_URL = 'redis://:s3cret-p@ss@10.0.0.1:6379';

function makeService(): { service: RedisService; client: MockClient } {
  const env = new EnvService(new ConfigService({ NODE_ENV: 'test', REDIS_URL }));
  const service = new RedisService(env);
  const results = (Redis as unknown as jest.Mock).mock.results;
  const constructed = results[results.length - 1];
  if (constructed === undefined) throw new Error('ioredis was not constructed');
  return { service, client: constructed.value as MockClient };
}

function errorListenerOf(client: MockClient): (error: Error) => void {
  const call = client.on.mock.calls.find(([event]) => event === 'error');
  return call[1] as (error: Error) => void;
}

describe('RedisService', () => {
  let loggerError: jest.SpyInstance;
  let loggerWarn: jest.SpyInstance;

  beforeEach(() => {
    loggerError = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    loggerWarn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });

  it('connects lazily to REDIS_URL and pings before the boot continues', async () => {
    const { service, client } = makeService();

    // Nothing is attempted before onModuleInit.
    expect(Redis).toHaveBeenLastCalledWith(REDIS_URL, {
      lazyConnect: true,
      maxRetriesPerRequest: 2,
      connectTimeout: 5_000,
      commandTimeout: 10_000,
    });
    expect(client.connect).not.toHaveBeenCalled();

    await service.onModuleInit();

    expect(client.connect).toHaveBeenCalledTimes(1);
    expect(client.ping).toHaveBeenCalledTimes(1);
    expect(client.disconnect).not.toHaveBeenCalled();
  });

  it('fails the boot, names the cause and stops reconnecting when Redis does not answer', async () => {
    const { service, client } = makeService();
    // The sequence ioredis really produces: the cause on 'error', then a bare rejection.
    errorListenerOf(client)(new Error('connect ECONNREFUSED 127.0.0.1:6379'));
    client.connect.mockRejectedValue(new Error('Connection is closed.'));

    await expect(service.onModuleInit()).rejects.toThrow(
      'Redis is unreachable at startup: connect ECONNREFUSED 127.0.0.1:6379',
    );
    expect(client.disconnect).toHaveBeenCalledTimes(1);
  });

  it('falls back to the rejection itself when no connection error preceded it', async () => {
    const { service, client } = makeService();
    client.ping.mockRejectedValue(new Error('LOADING Redis is loading the dataset in memory'));

    await expect(service.onModuleInit()).rejects.toThrow(
      'Redis is unreachable at startup: LOADING Redis is loading the dataset in memory',
    );
  });

  it('never lets REDIS_URL credentials reach an error or a log line', async () => {
    const leaking = `connect ECONNREFUSED ${REDIS_URL}`;

    const rejected = makeService();
    rejected.client.ping.mockRejectedValue(new Error(leaking));
    await expect(rejected.service.onModuleInit()).rejects.toThrow(
      'Redis is unreachable at startup: connect ECONNREFUSED redis://***@10.0.0.1:6379',
    );
    await expect(rejected.service.onModuleInit()).rejects.not.toThrow('s3cret-p@ss');

    // A rejection that is not an Error goes through the same redaction.
    const primitive = makeService();
    primitive.client.connect.mockRejectedValue(leaking);
    await expect(primitive.service.onModuleInit()).rejects.toThrow('redis://***@10.0.0.1:6379');
    await expect(primitive.service.onModuleInit()).rejects.not.toThrow('s3cret-p@ss');

    // So does the runtime connection-error listener.
    const listening = makeService();
    errorListenerOf(listening.client)(new Error(leaking));
    errorListenerOf(listening.client)(new Error('plain message without credentials'));
    expect(loggerError).toHaveBeenNthCalledWith(
      1,
      'Redis connection error: connect ECONNREFUSED redis://***@10.0.0.1:6379',
    );
    expect(loggerError).toHaveBeenNthCalledWith(
      2,
      'Redis connection error: plain message without credentials',
    );
    expect(JSON.stringify(loggerError.mock.calls)).not.toContain('s3cret-p@ss');
  });

  it('redacts the whole userinfo of a URL, up to the last @, and nothing else', () => {
    expect(redactUrl('redis://user:p@ss@host:6379/0 and rediss://host:6380')).toBe(
      'redis://***@host:6379/0 and rediss://host:6380',
    );
    expect(redactUrl('10.0.0.1:6379 /api/auth user@example.com')).toBe(
      '10.0.0.1:6379 /api/auth user@example.com',
    );
  });

  it('quits gracefully on shutdown', async () => {
    const { service, client } = makeService();
    client.status = 'ready';

    await service.onModuleDestroy();

    expect(client.quit).toHaveBeenCalledTimes(1);
    expect(client.disconnect).not.toHaveBeenCalled();
  });

  it('does not try to connect just to quit a client that never connected', async () => {
    const { service, client } = makeService();
    client.status = 'wait';

    await service.onModuleDestroy();

    expect(client.quit).not.toHaveBeenCalled();
    expect(client.disconnect).not.toHaveBeenCalled();
  });

  it('survives a refused QUIT during shutdown', async () => {
    const { service, client } = makeService();
    client.quit.mockRejectedValue(new Error(`Connection is closed ${REDIS_URL}`));

    await expect(service.onModuleDestroy()).resolves.toBeUndefined();

    expect(client.disconnect).toHaveBeenCalledTimes(1);
    expect(loggerWarn).toHaveBeenCalledWith(
      'Redis did not accept QUIT during shutdown: Connection is closed redis://***@10.0.0.1:6379',
    );
  });

  it('names the auth keys of the Redis-only surface', () => {
    expect(REDIS_KEYS.authFail('thao.van@example.com')).toBe('auth:fail:thao.van@example.com');
    expect(REDIS_KEYS.authCaptcha('c0ffee')).toBe('auth:captcha:c0ffee');
  });

  describe('RedisModule', () => {
    it('exports the same client the service owns and drives it through the module lifecycle', async () => {
      const moduleRef = await Test.createTestingModule({
        imports: [AppConfigModule, RedisModule],
      })
        .overrideProvider(EnvService)
        .useValue(new EnvService(new ConfigService({ NODE_ENV: 'test', REDIS_URL })))
        .compile();

      const service = moduleRef.get(RedisService);
      const client = service.client as unknown as MockClient;
      expect(moduleRef.get(REDIS_CLIENT)).toBe(client);

      await moduleRef.init();
      expect(client.connect).toHaveBeenCalledTimes(1);
      expect(client.ping).toHaveBeenCalledTimes(1);

      await moduleRef.close();
      expect(client.quit).toHaveBeenCalledTimes(1);
    });
  });
});
