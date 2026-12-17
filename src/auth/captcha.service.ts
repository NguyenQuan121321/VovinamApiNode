import { randomBytes, randomInt } from 'node:crypto';
import { Inject, Injectable, ServiceUnavailableException } from '@nestjs/common';
import type Redis from 'ioredis';
import { REDIS_CLIENT, REDIS_KEYS } from '../redis/redis.constants';

/**
 * One-shot SVG CAPTCHA for the login flow (D1, UC-01.01): a 5-character challenge
 * stored under `auth:captcha:<token>` with a 5-minute TTL. Consumption is atomic
 * (GETDEL, Redis >= 6.2 — compose ships Redis 8), so a token verifies exactly
 * once and replaying it fails; the answer is stored uppercase and compared
 * case-insensitively.
 *
 * Fail-closed on Redis trouble: without the store a challenge cannot be issued
 * or verified, and guessing must never bypass the counter — 503 instead.
 */

export const CAPTCHA_TTL_SECONDS = 300;
/** Unambiguous alphabet: no I/O/0/1 lookalikes (same set as invite codes). */
const CAPTCHA_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const CAPTCHA_LENGTH = 5;
const REDIS_DEADLINE_MS = 3_000;

export interface CaptchaChallenge {
  /** 32-hex-char token the client echoes back with the login attempt. */
  captchaToken: string;
  /** Base64-encoded SVG image of the challenge. */
  captchaSvg: string;
}

@Injectable()
export class CaptchaService {
  constructor(@Inject(REDIS_CLIENT) private readonly redis: Redis) {}

  async issue(): Promise<CaptchaChallenge> {
    const token = randomBytes(16).toString('hex');
    const chars: string[] = [];
    for (let i = 0; i < CAPTCHA_LENGTH; i += 1) {
      chars.push(CAPTCHA_ALPHABET[randomInt(CAPTCHA_ALPHABET.length)] as string);
    }
    const answer = chars.join('');
    await this.answer(
      this.redis.set(REDIS_KEYS.authCaptcha(token), answer, 'EX', CAPTCHA_TTL_SECONDS),
      'captcha issue',
    );
    return {
      captchaToken: token,
      captchaSvg: Buffer.from(renderCaptchaSvg(chars), 'utf8').toString('base64'),
    };
  }

  /**
   * Atomically consumes the challenge and compares the answer. Unknown,
   * expired or already-used tokens fail uniformly (no distinction surfaced).
   */
  async consume(token: string, answer: string): Promise<boolean> {
    const stored = await this.answer(
      this.redis.getdel(REDIS_KEYS.authCaptcha(token)),
      'captcha consume',
    );
    return stored !== null && stored.toUpperCase() === answer.trim().toUpperCase();
  }

  private async answer<T>(command: Promise<T>, what: string): Promise<T> {
    let timer: NodeJS.Timeout | undefined;
    try {
      return await Promise.race([
        command,
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(new Error(`redis deadline exceeded: ${what}`)),
            REDIS_DEADLINE_MS,
          );
        }),
      ]);
    } catch {
      throw new ServiceUnavailableException('Service unavailable');
    } finally {
      if (timer !== undefined) {
        clearTimeout(timer);
      }
    }
  }
}

/**
 * Renders the 5 characters as an SVG with per-character rotation/color jitter and
 * noise strokes. Deliberately dependency-free: the BA's challenge is an
 * anti-replay rate-limit device on top of the counter, not a strong bot wall.
 */
function renderCaptchaSvg(chars: string[]): string {
  const width = 200;
  const height = 72;
  const colors = ['#1d4ed8', '#b91c1c', '#047857', '#7c3aed', '#b45309'];
  const parts: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`,
    `<rect width="${width}" height="${height}" fill="#f1f5f9"/>`,
  ];
  for (let i = 0; i < 4; i += 1) {
    const y = 8 + i * 16;
    parts.push(
      `<path d="M0 ${y + 6} Q ${width / 3} ${y - 6}, ${width} ${y + 8}" stroke="#94a3b8" stroke-width="1.5" fill="none" opacity="0.7"/>`,
    );
  }
  chars.forEach((char, i) => {
    const x = 24 + i * 34 + randomInt(-3, 4);
    const y = 48 + randomInt(-6, 7);
    const rotate = randomInt(-28, 29);
    const color = colors[i % colors.length] as string;
    parts.push(
      `<text x="${x}" y="${y}" font-family="Georgia, serif" font-size="38" font-weight="bold" fill="${color}" transform="rotate(${rotate} ${x} ${y})">${char}</text>`,
    );
  });
  parts.push('</svg>');
  return parts.join('');
}
