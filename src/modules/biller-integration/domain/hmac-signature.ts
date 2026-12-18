import { createHmac, timingSafeEqual } from 'node:crypto';

/** Constant-time check of a hex HMAC-SHA256 signature over the exact raw bytes received. */
export function verifyHmacSha256(
  secret: string,
  rawBody: Buffer,
  signature: string | undefined,
): boolean {
  if (!signature || !/^[0-9a-fA-F]{64}$/.test(signature)) return false;
  const expected = createHmac('sha256', secret).update(rawBody).digest();
  const received = Buffer.from(signature, 'hex');
  return received.length === expected.length && timingSafeEqual(received, expected);
}
