/**
 * Vonage Voice API: application JWTs (RS256), outbound calls and hangup. Calls use per-call answer and
 * event URLs on the current tunnel host, so the Vonage application's own webhook URLs never matter.
 */
import { createPrivateKey, randomUUID, sign } from 'node:crypto';
import type { KinConfig } from './config';

const API = 'https://api.nexmo.com/v1/calls';

/** Accepts the PEM itself, the PEM with literal "\n", or base64 of the PEM. */
export function vonagePrivateKey(raw: string): string {
  const s = raw.trim();
  if (s.includes('-----BEGIN')) return s.replace(/\\n/g, '\n');
  return Buffer.from(s, 'base64').toString('utf8');
}

const b64url = (v: Buffer | string) => Buffer.from(v).toString('base64url');

export function vonageJwt(applicationId: string, privateKeyPem: string, ttlSeconds = 300, now = Math.floor(Date.now() / 1000)): string {
  const head = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const body = b64url(JSON.stringify({ application_id: applicationId, iat: now, nbf: now - 5, exp: now + ttlSeconds, jti: randomUUID() }));
  const sig = sign('RSA-SHA256', Buffer.from(`${head}.${body}`), createPrivateKey(privateKeyPem));
  return `${head}.${body}.${b64url(sig)}`;
}

function auth(cfg: KinConfig) {
  if (!cfg.VONAGE_APPLICATION_ID || !cfg.VONAGE_PRIVATE_KEY) throw new Error('Vonage application is not configured');
  return `Bearer ${vonageJwt(cfg.VONAGE_APPLICATION_ID, vonagePrivateKey(cfg.VONAGE_PRIVATE_KEY))}`;
}

/** Vonage numbers are E.164 digits without "+". */
const digits = (n: string) => n.replace(/[^\d]/g, '');

export async function vonageCreateCall(cfg: KinConfig, to: string, answerUrl: string, eventUrl: string): Promise<{ ok: boolean; status: number; uuid?: string; detail: string }> {
  const res = await fetch(API, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: auth(cfg) },
    body: JSON.stringify({
      to: [{ type: 'phone', number: digits(to) }],
      from: { type: 'phone', number: digits(cfg.VONAGE_FROM_NUMBER ?? '') },
      answer_url: [answerUrl],
      answer_method: 'POST',
      event_url: [eventUrl],
      event_method: 'POST',
      ringing_timer: 35,
      length_timer: 600,
    }),
    signal: AbortSignal.timeout(10_000),
  });
  const body = (await res.json().catch(() => ({}))) as { uuid?: string; title?: string; detail?: string; error_title?: string; invalid_parameters?: unknown };
  const detail = [body.title ?? body.error_title, body.detail, body.invalid_parameters ? JSON.stringify(body.invalid_parameters) : ''].filter(Boolean).join(': ');
  return { ok: res.ok && !!body.uuid, status: res.status, uuid: body.uuid, detail };
}

export async function vonageHangup(cfg: KinConfig, uuid: string): Promise<void> {
  await fetch(`${API}/${encodeURIComponent(uuid)}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', Authorization: auth(cfg) },
    body: JSON.stringify({ action: 'hangup' }),
    signal: AbortSignal.timeout(5000),
  }).catch(() => undefined);
}

/** Call states that end a Vonage call (or one of its legs). */
export const VONAGE_TERMINAL = new Set(['completed', 'busy', 'timeout', 'failed', 'rejected', 'unanswered', 'cancelled', 'machine']);
