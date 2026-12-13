import { Global, Module } from '@nestjs/common';
import { REDIS_CLIENT } from './redis.constants';
import { RedisService } from './redis.service';

/**
 * Global: V20-02 consumes REDIS_CLIENT for the login-failure counter and CAPTCHA,
 * from whichever module those end up in.
 */
@Global()
@Module({
  providers: [
    RedisService,
    {
      provide: REDIS_CLIENT,
      useFactory: (service: RedisService) => service.client,
      inject: [RedisService],
    },
  ],
  exports: [REDIS_CLIENT],
})
export class RedisModule {}
