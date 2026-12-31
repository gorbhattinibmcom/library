/** Request data that must never reach the logs. */
export const LOG_REDACT_PATHS = [
  'req.headers.authorization',
  'req.headers.cookie',
  'req.headers["x-webhook-signature"]',
  'res.headers["set-cookie"]',
];

export const LOG_REDACT_CENSOR = '[REDACTED]';
