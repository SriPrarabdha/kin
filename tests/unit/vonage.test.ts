import { generateKeyPairSync, verify } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { loadConfig, vonageJwt, vonagePrivateKey } from '@kin/service';

const base = {
  DATABASE_URL: 'postgres://x@localhost/x',
  BETTER_AUTH_SECRET: 'a'.repeat(40),
  BETTER_AUTH_URL: 'http://localhost',
  TOKEN_ENCRYPTION_KEY: 'b'.repeat(40),
};

describe('vonage', () => {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const pem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();

  it('accepts the private key as PEM, escaped PEM or base64', () => {
    expect(vonagePrivateKey(pem)).toBe(pem.trim());
    expect(vonagePrivateKey(pem.trim().replace(/\n/g, '\\n'))).toBe(pem.trim());
    expect(vonagePrivateKey(Buffer.from(pem).toString('base64'))).toBe(pem);
  });

  it('signs an RS256 application JWT', () => {
    const jwt = vonageJwt('app-123', pem, 300, 1_700_000_000);
    const [h, b, sig] = jwt.split('.');
    expect(JSON.parse(Buffer.from(h!, 'base64url').toString())).toEqual({ alg: 'RS256', typ: 'JWT' });
    const claims = JSON.parse(Buffer.from(b!, 'base64url').toString());
    expect(claims).toMatchObject({ application_id: 'app-123', iat: 1_700_000_000, exp: 1_700_000_300 });
    expect(typeof claims.jti).toBe('string');
    expect(verify('RSA-SHA256', Buffer.from(`${h}.${b}`), publicKey, Buffer.from(sig!, 'base64url'))).toBe(true);
  });

  it('selects the configured telephony provider', () => {
    const vonage = { VONAGE_APPLICATION_ID: 'a', VONAGE_PRIVATE_KEY: 'k', VONAGE_FROM_NUMBER: '+14155550100' };
    expect(loadConfig({ ...base } as NodeJS.ProcessEnv).telephony).toBeNull();
    expect(loadConfig({ ...base, ...vonage } as NodeJS.ProcessEnv).telephony).toBe('vonage');
    // A Twilio account without a number does not count as configured.
    expect(loadConfig({ ...base, ...vonage, TWILIO_SID: 'AC', TWILIO_TOKEN: 't' } as NodeJS.ProcessEnv).telephony).toBe('vonage');
    expect(loadConfig({ ...base, TELEPHONY_PROVIDER: 'vonage' } as NodeJS.ProcessEnv).callsConfigured).toBe(false);
  });
});

describe('exotel', () => {
  it('is selected only when the flow, number and account are all configured', async () => {
    const { exotelStreamKey } = await import('@kin/service');
    const exo = { EXOTEL_API_KEY: 'k', EXOTEL_API_TOKEN: 't', EXOTEL_ACCOUNT_SID: 's', EXOTEL_CALLER_ID: '08012345678' };
    expect(loadConfig({ ...base, ...exo } as NodeJS.ProcessEnv).telephony).toBeNull();
    expect(loadConfig({ ...base, ...exo, EXOTEL_APP_ID: '123' } as NodeJS.ProcessEnv).telephony).toBe('exotel');
    const key = exotelStreamKey(loadConfig({ ...base } as NodeJS.ProcessEnv));
    expect(key).toMatch(/^[A-Za-z0-9_-]{24}$/);
    expect(exotelStreamKey({ BETTER_AUTH_SECRET: 'c'.repeat(40) })).not.toBe(key);
  });
});

describe('typed Indian mobile numbers', () => {
  it('normalises common formats and rejects everything else', async () => {
    const { normalizeIndianMobile } = await import('@kin/service');
    for (const s of ['9876543210', '98765 43210', '+91 98765-43210', '09876543210', '919876543210', '+919876543210']) expect(normalizeIndianMobile(s)).toBe('+919876543210');
    for (const s of ['', '12345', '5876543210', '+1 415 555 0100', '+9198765432101', '98765abc10', '0091 98765 43210x']) expect(normalizeIndianMobile(s)).toBeNull();
  });
});
