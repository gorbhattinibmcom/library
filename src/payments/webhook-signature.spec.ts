import { signPayload, verifySignature } from './webhook-signature';

const secret = 'x'.repeat(32);
const body = JSON.stringify({ eventId: 'e1', type: 'payment.succeeded', providerRef: 'p1' });

describe('webhook signature', () => {
  it('accepts a correct signature', () => {
    expect(verifySignature(Buffer.from(body), signPayload(body, secret), secret)).toBe(true);
  });

  it('rejects a tampered body', () => {
    const sig = signPayload(body, secret);
    expect(verifySignature(Buffer.from(body.replace('e1', 'e2')), sig, secret)).toBe(false);
  });

  it('rejects a signature made with another secret', () => {
    expect(verifySignature(body, signPayload(body, 'y'.repeat(32)), secret)).toBe(false);
  });

  it('rejects missing or malformed headers without throwing', () => {
    expect(verifySignature(body, undefined, secret)).toBe(false);
    expect(verifySignature(body, '', secret)).toBe(false);
    expect(verifySignature(body, 'sha256=abc', secret)).toBe(false);
    expect(verifySignature(undefined, signPayload(body, secret), secret)).toBe(false);
  });
});
