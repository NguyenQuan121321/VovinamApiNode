import { ServiceUnavailableException } from '@nestjs/common';
import type Redis from 'ioredis';
import { REDIS_KEYS } from '../redis/redis.constants';
import { CAPTCHA_TTL_SECONDS, CaptchaService } from './captcha.service';

function makeRedis(): jest.Mocked<Redis> {
  return { set: jest.fn(), getdel: jest.fn() } as unknown as jest.Mocked<Redis>;
}

describe('CaptchaService (D1: one-shot SVG challenge on Redis)', () => {
  let redis: jest.Mocked<Redis>;
  let service: CaptchaService;

  beforeEach(() => {
    redis = makeRedis();
    service = new CaptchaService(redis);
  });

  it('issues a 32-hex token, a 5-char challenge and a base64 SVG with the 5-minute TTL', async () => {
    redis.set.mockResolvedValue('OK');
    const challenge = await service.issue();

    expect(challenge.captchaToken).toMatch(/^[0-9a-f]{32}$/);
    const svg = Buffer.from(challenge.captchaSvg, 'base64').toString('utf8');
    expect(svg.startsWith('<svg')).toBe(true);
    // 5 rendered characters (font-size annotations excluded by the text element count).
    expect(svg.match(/<text /g)?.length).toBe(5);
    expect(redis.set).toHaveBeenCalledWith(
      REDIS_KEYS.authCaptcha(challenge.captchaToken),
      expect.stringMatching(/^[A-HJ-NP-Z2-9]{5}$/),
      'EX',
      CAPTCHA_TTL_SECONDS,
    );
  });

  it('consumes a matching challenge atomically (GETDEL) and accepts case differences', async () => {
    redis.getdel.mockResolvedValue('Ab3Xy');
    await expect(service.consume('tok', 'ab3xy')).resolves.toBe(true);
    expect(redis.getdel).toHaveBeenCalledWith(REDIS_KEYS.authCaptcha('tok'));
  });

  it('rejects unknown, expired (null) and wrong answers uniformly', async () => {
    redis.getdel.mockResolvedValue(null);
    await expect(service.consume('tok', 'A1B2C')).resolves.toBe(false);

    redis.getdel.mockResolvedValue('Ab3Xy');
    await expect(service.consume('tok', 'ZZZZZ')).resolves.toBe(false);
  });

  it('fails closed with 503 when Redis is unreachable', async () => {
    redis.set.mockRejectedValue(new Error('connection closed'));
    await expect(service.issue()).rejects.toBeInstanceOf(ServiceUnavailableException);

    redis.getdel.mockRejectedValue(new Error('connection closed'));
    await expect(service.consume('tok', 'A1B2C')).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );

    jest.useFakeTimers();
    redis.set.mockImplementation(() => new Promise(() => undefined));
    const issuePromise = service.issue();
    const expectation = expect(issuePromise).rejects.toBeInstanceOf(ServiceUnavailableException);
    await jest.advanceTimersByTimeAsync(3_100);
    await expectation;
    jest.useRealTimers();
  });
});
