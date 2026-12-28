import { buildSignatureHeader, signPayload, verifySignature } from './webhook-signature';

const secret = 'whsec_test_secret_1234';
const body = Buffer.from(JSON.stringify({ type: 'payment.succeeded', data: { providerRef: 'x' } }));
const now = 1_800_000_000;

describe('webhook signature', () => {
  it('accepts a correctly signed, fresh request', () => {
    const header = buildSignatureHeader(secret, body, now);
    expect(verifySignature(header, body, secret, 300, now)).toBe(true);
  });

  it('rejects a tampered body', () => {
    const header = buildSignatureHeader(secret, body, now);
    expect(
      verifySignature(header, Buffer.from('{"type":"payment.failed"}'), secret, 300, now),
    ).toBe(false);
  });

  it('rejects the wrong secret', () => {
    const header = buildSignatureHeader('other-secret-other-secret', body, now);
    expect(verifySignature(header, body, secret, 300, now)).toBe(false);
  });

  it('rejects stale and future timestamps (replay protection)', () => {
    const old = buildSignatureHeader(secret, body, now - 301);
    expect(verifySignature(old, body, secret, 300, now)).toBe(false);
    const future = buildSignatureHeader(secret, body, now + 301);
    expect(verifySignature(future, body, secret, 300, now)).toBe(false);
    const edge = buildSignatureHeader(secret, body, now - 300);
    expect(verifySignature(edge, body, secret, 300, now)).toBe(true);
  });

  it('cannot reuse a signature with a different timestamp', () => {
    const sig = signPayload(secret, now, body);
    expect(verifySignature(`t=${now + 1},v1=${sig}`, body, secret, 300, now)).toBe(false);
  });

  it.each([
    undefined,
    '',
    'garbage',
    't=abc,v1=00',
    `t=${now}`,
    `v1=00`,
    `t=${now},v1=zz`,
    `t=${now},v1=`,
  ])('rejects malformed header %p', (header) => {
    expect(verifySignature(header as string | undefined, body, secret, 300, now)).toBe(false);
  });

  it('rejects a signature of the wrong length', () => {
    expect(verifySignature(`t=${now},v1=abcd`, body, secret, 300, now)).toBe(false);
  });
});
