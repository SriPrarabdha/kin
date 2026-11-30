/**
 * Exotel outbound calls: "connect a number to a call flow". The flow (built once in App Bazaar) runs a
 * Voicebot applet that opens wss://<host>/voice/exotel?k=<stream key>; the gateway then binds the stream
 * to Kin's call record through Exotel's CallSid.
 */
import { createHash } from 'node:crypto';
import type { KinConfig } from './config';

/** Static secret in the flow's WebSocket URL, so only our own Exotel flow can open a call stream. */
export function exotelStreamKey(cfg: Pick<KinConfig, 'BETTER_AUTH_SECRET'>): string {
  return createHash('sha256').update(`kin-exotel:${cfg.BETTER_AUTH_SECRET}`).digest('base64url').slice(0, 24);
}

function base(cfg: KinConfig) {
  const host = cfg.EXOTEL_SUBDOMAIN.replace(/^https?:\/\//, '').replace(/\/.*$/, '');
  return `https://${host}/v1/Accounts/${encodeURIComponent(cfg.EXOTEL_ACCOUNT_SID ?? '')}`;
}
const auth = (cfg: KinConfig) => `Basic ${Buffer.from(`${cfg.EXOTEL_API_KEY}:${cfg.EXOTEL_API_TOKEN}`).toString('base64')}`;

export async function exotelCreateCall(cfg: KinConfig, to: string, statusUrl: string, customField: string): Promise<{ ok: boolean; status: number; sid?: string; detail: string }> {
  const form = new URLSearchParams({
    From: to,
    CallerId: cfg.EXOTEL_CALLER_ID ?? '',
    Url: `http://my.exotel.com/${cfg.EXOTEL_ACCOUNT_SID}/exoml/start_voice/${cfg.EXOTEL_APP_ID}`,
    CallType: 'trans',
    TimeLimit: '600',
    TimeOut: '35',
    StatusCallback: statusUrl,
    CustomField: customField.slice(0, 128),
  });
  form.append('StatusCallbackEvents[0]', 'terminal');
  form.append('StatusCallbackEvents[1]', 'answered');
  const res = await fetch(`${base(cfg)}/Calls/connect.json`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Authorization: auth(cfg) },
    body: form,
    signal: AbortSignal.timeout(10_000),
  });
  const text = await res.text();
  let body: { Call?: { Sid?: string }; RestException?: { Message?: string; Status?: number; Code?: number } } = {};
  try {
    body = JSON.parse(text);
  } catch {
    /* Exotel answers XML on some errors */
  }
  const sid = body.Call?.Sid;
  const detail = body.RestException?.Message ?? (sid ? '' : text.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 200));
  return { ok: res.ok && !!sid, status: res.status, sid, detail };
}

/** Ends an Exotel call (best effort; closing the Voicebot stream also moves the flow on to Hangup). */
export async function exotelHangup(cfg: KinConfig, sid: string): Promise<void> {
  await fetch(`${base(cfg)}/Calls/${encodeURIComponent(sid)}.json`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Authorization: auth(cfg) },
    body: new URLSearchParams({ Status: 'completed' }),
    signal: AbortSignal.timeout(5000),
  }).catch(() => undefined);
}

/** Terminal Exotel call statuses. */
export const EXOTEL_TERMINAL = new Set(['completed', 'failed', 'busy', 'no-answer', 'canceled', 'cancelled']);
