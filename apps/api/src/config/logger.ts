import pino from 'pino';
import { getEnv } from './env.js';

export const logger = pino({
  level: getEnv().LOG_LEVEL,
  redact: {
    paths: [
      'req.headers.authorization',
      'req.headers["x-device-key"]',
      'req.headers.cookie',
      'password',
      'passwordHash',
      'refreshToken',
      'apiKey',
    ],
    censor: '[REDACTED]',
  },
  base: {
    service: 'transitpulse-api',
  },
});
