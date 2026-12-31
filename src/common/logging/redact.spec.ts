import pino from 'pino';
import { LOG_REDACT_CENSOR, LOG_REDACT_PATHS } from './redact';

describe('log redaction', () => {
  it('censors credentials and signatures but keeps other headers', () => {
    const lines: string[] = [];
    const logger = pino(
      { redact: { paths: LOG_REDACT_PATHS, censor: LOG_REDACT_CENSOR } },
      { write: (s: string) => void lines.push(s) },
    );
    logger.info({
      req: {
        headers: {
          authorization: 'Bearer secret-token',
          cookie: 'sid=abc',
          'x-webhook-signature': 'sha256=deadbeef',
          'user-agent': 'jest',
        },
      },
    });
    const out = lines.join('');
    expect(out).not.toContain('secret-token');
    expect(out).not.toContain('sid=abc');
    expect(out).not.toContain('deadbeef');
    expect(out).toContain(LOG_REDACT_CENSOR);
    expect(out).toContain('jest');
  });
});
