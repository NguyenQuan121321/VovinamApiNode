import { pino, type DestinationStream, type Logger } from 'pino';
import { EnvService } from '../config/env.service';

export const APP_LOGGER = Symbol('APP_LOGGER');

const REDACT_PATHS = [
  'password',
  'currentPassword',
  'newPassword',
  'authorization',
  'token',
  'accessToken',
  'refreshToken',
  'secret',
  'captchaAnswer',
  'cccd',
  'idNumber',
  'req.headers.authorization',
  'req.headers.cookie',
  'req.body.password',
  'req.body.currentPassword',
  'req.body.newPassword',
  'req.body.captchaAnswer',
  'req.body.cccd',
  'req.body.token',
  'req.body.refreshToken',
  '*.password',
  '*.currentPassword',
  '*.newPassword',
  '*.token',
  '*.accessToken',
  '*.refreshToken',
  '*.secret',
  '*.captchaAnswer',
  '*.cccd',
  '*.idNumber',
];

export function createAppLogger(env: EnvService, destination?: DestinationStream): Logger {
  const options = {
    level: env.isProduction ? 'info' : 'debug',
    redact: { paths: REDACT_PATHS, censor: '[REDACTED]' },
    base: null,
  };
  return destination === undefined ? pino(options) : pino(options, destination);
}
