import { createHmac, timingSafeEqual } from 'crypto';

const PREFIX = 'sha256=';

/** Header value a provider sends: `sha256=<hex hmac of the raw request body>`. */
export function signPayload(rawBody: Buffer | string, secret: string): string {
  return PREFIX + createHmac('sha256', secret).update(rawBody).digest('hex');
}

export function verifySignature(
  rawBody: Buffer | string | undefined,
  header: string | undefined,
  secret: string,
): boolean {
  if (!rawBody || !header) return false;
  const expected = Buffer.from(signPayload(rawBody, secret));
  const received = Buffer.from(header);
  // timingSafeEqual throws on length mismatch, so compare lengths first
  return expected.length === received.length && timingSafeEqual(expected, received);
}
