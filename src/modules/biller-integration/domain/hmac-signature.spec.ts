import { createHmac } from 'node:crypto';
import { verifyHmacSha256 } from './hmac-signature.js';

describe('verifyHmacSha256', () => {
  const body = Buffer.from('{"reference":"PL-1"}');
  const valid = createHmac('sha256', 'secret').update(body).digest('hex');

  it('accepts the right signature (any case)', () => {
    expect(verifyHmacSha256('secret', body, valid)).toBe(true);
    expect(verifyHmacSha256('secret', body, valid.toUpperCase())).toBe(true);
  });

  it('rejects wrong, short or missing signatures', () => {
    expect(verifyHmacSha256('other', body, valid)).toBe(false);
    expect(verifyHmacSha256('secret', body, valid.slice(2))).toBe(false);
    expect(verifyHmacSha256('secret', body, undefined)).toBe(false);
    expect(verifyHmacSha256('secret', body, 'not-hex-at-all')).toBe(false);
  });
});
