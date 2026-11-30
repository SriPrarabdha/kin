/**
 * Authenticated encryption (AES-256-GCM) for provider tokens and address details.
 * The key is deployment-managed and independent from the session secret; the key ID supports rotation.
 */
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';

export type KeyRing = { current: { id: string; key: Buffer }; previous: Array<{ id: string; key: Buffer }> };

export function keyRingFromEnv(env: { TOKEN_ENCRYPTION_KEY?: string; TOKEN_KEY_ID?: string; TOKEN_PREVIOUS_KEYS?: string }): KeyRing {
  const raw = env.TOKEN_ENCRYPTION_KEY;
  if (!raw || raw.length < 32) throw new Error('TOKEN_ENCRYPTION_KEY must be set (32+ characters, base64 or hex recommended)');
  const derive = (s: string) => createHash('sha256').update(s).digest();
  const previous = (env.TOKEN_PREVIOUS_KEYS ?? '')
    .split(',')
    .filter(Boolean)
    .map((pair) => {
      const [id, k] = pair.split(':');
      return { id: id!, key: derive(k!) };
    });
  return { current: { id: env.TOKEN_KEY_ID || 'k1', key: derive(raw) }, previous };
}

export function encryptSecret(ring: KeyRing, plaintext: string, aad = 'kin'): { ciphertext: string; keyId: string } {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', ring.current.key, iv);
  c.setAAD(Buffer.from(aad));
  const body = Buffer.concat([c.update(plaintext, 'utf8'), c.final()]);
  const tag = c.getAuthTag();
  return { ciphertext: Buffer.concat([iv, tag, body]).toString('base64'), keyId: ring.current.id };
}

export function decryptSecret(ring: KeyRing, ciphertext: string, keyId: string, aad = 'kin'): string {
  const k = keyId === ring.current.id ? ring.current : ring.previous.find((p) => p.id === keyId);
  if (!k) throw new Error(`unknown key id ${keyId}`);
  const raw = Buffer.from(ciphertext, 'base64');
  const d = createDecipheriv('aes-256-gcm', k.key, raw.subarray(0, 12));
  d.setAAD(Buffer.from(aad));
  d.setAuthTag(raw.subarray(12, 28));
  return Buffer.concat([d.update(raw.subarray(28)), d.final()]).toString('utf8');
}
