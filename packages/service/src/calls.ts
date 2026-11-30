/**
 * Outbound demo calls through Exotel, Twilio, Vonage or Plivo, to an Indian mobile number the signed-in visitor
 * types. Abuse limits: per user, per number (whoever asks), per IP and global, at most 3 calls at once; every call
 * opens with "automated assistant, demo" and the callee can end it with 9.
 */
import { createHash, randomBytes } from 'node:crypto';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import * as s from '@kin/db';
import { membershipOf, requireRole, type Actor } from './access';
import type { KinConfig } from './config';
import type { Deps } from './context';
import { ServiceError, unprocessable } from './errors';
import { enforce, LIMITS } from './ratelimit';
import { openRequest } from './requests';
import { vonageCreateCall } from './vonage';
import { exotelCreateCall } from './exotel';

export const INDIAN_MOBILE = /^\+91[6-9]\d{9}$/;

/** "98765 43210", "+91-98765-43210", "09876543210", "919876543210" → "+919876543210"; anything else → null. */
export function normalizeIndianMobile(input: string): string | null {
  const d = String(input ?? '').replace(/[^\d+]/g, '');
  const digits = d.replace(/\D/g, '');
  let n: string | null = null;
  if (/^[6-9]\d{9}$/.test(digits)) n = `+91${digits}`;
  else if (/^0[6-9]\d{9}$/.test(digits)) n = `+91${digits.slice(1)}`;
  else if (/^91[6-9]\d{9}$/.test(digits)) n = `+${digits}`;
  return n && INDIAN_MOBILE.test(n) ? n : null;
}
const MAX_CONCURRENT_CALLS = 3;

let tunnelCache: { at: number; url: string } | null = null;

/** The public HTTPS origin: PUBLIC_BASE_URL, or the current Cloudflare quick tunnel hostname. */
export async function publicBaseUrl(cfg: KinConfig): Promise<string> {
  if (cfg.PUBLIC_BASE_URL) return cfg.PUBLIC_BASE_URL.replace(/\/$/, '');
  if (tunnelCache && Date.now() - tunnelCache.at < 30_000) return tunnelCache.url;
  const r = await fetch(`${cfg.CLOUDFLARED_METRICS_URL}/quicktunnel`, { signal: AbortSignal.timeout(3000) });
  const j = (await r.json()) as { hostname?: string };
  if (!j.hostname) throw new ServiceError(503, 'TUNNEL_UNAVAILABLE', 'public tunnel is not ready');
  tunnelCache = { at: Date.now(), url: `https://${j.hostname}` };
  return tunnelCache.url;
}

export const hashToken = (t: string) => createHash('sha256').update(t).digest('hex');

export async function placeCall(deps: Deps, actor: Actor, phoneE164: string, opts: { ip?: string } = {}) {
  const cfg = deps.cfg;
  if (!cfg.CALLS_ENABLED) throw new ServiceError(503, 'CALLS_DISABLED', 'phone calls are turned off');
  if (!cfg.callsConfigured) throw new ServiceError(503, 'CALLS_NOT_CONFIGURED', 'the phone provider is not configured yet');
  if (!INDIAN_MOBILE.test(phoneE164)) throw unprocessable('PHONE_NOT_INDIAN_MOBILE', 'Kin can only call Indian mobile numbers (+91)');
  const m = await membershipOf(deps.db, actor);
  requireRole(m, 'parent');
  const live = await deps.db
    .select({ id: s.phoneCalls.id, userId: s.phoneCalls.userId })
    .from(s.phoneCalls)
    .where(and(inArray(s.phoneCalls.status, ['queued', 'dialing', 'ringing', 'in_progress']), sql`${s.phoneCalls.createdAt} > now() - interval '15 minutes'`));
  if (live.some((c) => c.userId === actor.userId)) throw new ServiceError(409, 'CALL_IN_PROGRESS', 'a call to you is already in progress');
  if (live.length >= MAX_CONCURRENT_CALLS) throw new ServiceError(503, 'LINES_BUSY', 'all demo lines are busy, please try again in a few minutes');
  await enforce(deps.db, LIMITS.call(actor.userId, phoneE164, opts.ip));

  const base = await publicBaseUrl(cfg);
  const { view } = await openRequest(deps, actor, {});
  const token = randomBytes(24).toString('base64url');
  const [call] = await deps.db
    .insert(s.phoneCalls)
    .values({ householdId: m.householdId, userId: actor.userId, requestId: view.requestId, phoneE164, status: 'queued', streamTokenHash: hashToken(token) })
    .returning();
  const q = `call=${call!.id}&t=${token}&p=${cfg.telephony}`;
  const answer = `${base}/voice/answer?${q}`;
  const hangup = `${base}/voice/hangup?${q}`;
  let providerId: string | undefined;
  let status = 0;
  let detail = '';
  if (cfg.telephony === 'exotel') {
    const r = await exotelCreateCall(cfg, phoneE164, hangup, call!.id);
    status = r.status;
    providerId = r.sid;
    detail = r.detail;
  } else if (cfg.telephony === 'twilio') {
    const form = new URLSearchParams({ To: phoneE164, From: cfg.TWILIO_FROM_NUMBER!, Url: answer, Method: 'POST', StatusCallback: hangup, StatusCallbackMethod: 'POST', Timeout: '35', TimeLimit: '600' });
    form.append('StatusCallbackEvent', 'completed');
    const res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${cfg.TWILIO_SID}/Calls.json`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Authorization: `Basic ${Buffer.from(`${cfg.TWILIO_SID}:${cfg.TWILIO_TOKEN}`).toString('base64')}` },
      body: form,
      signal: AbortSignal.timeout(10_000),
    });
    const body = (await res.json().catch(() => ({}))) as { sid?: string; message?: string; code?: number };
    status = res.status;
    providerId = res.ok ? body.sid : undefined;
    detail = body.message ? `${body.code ?? ''} ${body.message}` : '';
  } else if (cfg.telephony === 'vonage') {
    const r = await vonageCreateCall(cfg, phoneE164, answer, hangup);
    status = r.status;
    providerId = r.uuid;
    detail = r.detail;
  } else {
    const res = await fetch(`https://api.plivo.com/v1/Account/${cfg.PLIVO_AUTH_ID}/Call/`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Basic ${Buffer.from(`${cfg.PLIVO_AUTH_ID}:${cfg.PLIVO_AUTH_TOKEN}`).toString('base64')}` },
      body: JSON.stringify({ from: cfg.PLIVO_FROM_NUMBER, to: phoneE164, answer_url: answer, answer_method: 'POST', hangup_url: hangup, hangup_method: 'POST', ring_timeout: 35, time_limit: 600, caller_name: 'Kin demo' }),
      signal: AbortSignal.timeout(10_000),
    });
    const body = (await res.json().catch(() => ({}))) as { request_uuid?: string; error?: string; message?: string };
    status = res.status;
    providerId = res.ok ? body.request_uuid : undefined;
    detail = String(body.error ?? body.message ?? '');
  }
  if (!providerId) {
    await deps.db.update(s.phoneCalls).set({ status: 'failed', endReason: `${cfg.telephony} ${status}: ${detail.slice(0, 200)}`, endedAt: new Date() }).where(eq(s.phoneCalls.id, call!.id));
    deps.log.warn({ status, provider: cfg.telephony, detail }, 'call request refused');
    throw new ServiceError(502, 'CALL_FAILED', /21219|unverified|whitelist|non-?whitelisted|not (a )?verified|trial/i.test(detail) ? 'This trial phone account can only call numbers verified in its console.' : 'The phone provider refused the call; see the server log.');
  }
  await deps.db.update(s.phoneCalls).set({ status: 'dialing', providerRequestUuid: providerId, providerCallUuid: cfg.telephony === 'plivo' ? null : providerId }).where(eq(s.phoneCalls.id, call!.id));
  deps.log.info({ callId: call!.id, provider: cfg.telephony }, 'call placed');
  return { callId: call!.id, requestId: view.requestId };
}


export async function latestCall(deps: Deps, actor: Actor) {
  const [c] = await deps.db.select().from(s.phoneCalls).where(eq(s.phoneCalls.userId, actor.userId)).orderBy(desc(s.phoneCalls.createdAt)).limit(1);
  return c ? { id: c.id, status: c.status, phone: c.phoneE164.replace(/^(\+91)(\d{2})\d{6}(\d{2})$/, '$1 $2•••• ••$3'), createdAt: c.createdAt, endReason: c.endReason } : null;
}
