import { clerkClient } from '@clerk/nextjs/server';
import { INDIAN_MOBILE, latestCall, normalizeIndianMobile, placeCall, ServiceError } from '@kin/service';
import { body, json, route } from '@/lib/server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** An Indian mobile already on the visitor's Clerk profile, if any: only used to prefill the form. */
async function profilePhone(userId: string): Promise<string | null> {
  const user = await (await clerkClient()).users.getUser(userId);
  const nums = user.phoneNumbers.map((p) => p.phoneNumber).filter((p) => INDIAN_MOBILE.test(p));
  return nums[0] ?? null;
}

export const GET = route(async ({ actor, deps }) => {
  const suggested = await profilePhone(actor.userId).catch(() => null);
  return {
    configured: deps.cfg.callsConfigured && deps.cfg.CALLS_ENABLED,
    suggestedPhone: suggested,
    call: await latestCall(deps, actor),
  };
});

/** Body: {"phone": "+91 98765 43210"} (any common Indian mobile format). */
export const POST = route(async ({ req, actor, deps }) => {
  const b = (await body(req)) as { phone?: unknown };
  const phone = normalizeIndianMobile(typeof b.phone === 'string' ? b.phone.slice(0, 32) : '');
  if (!phone) throw new ServiceError(422, 'PHONE_NOT_INDIAN_MOBILE', 'Enter a 10-digit Indian mobile number (starting with 6, 7, 8 or 9).');
  const ip = req.headers.get('cf-connecting-ip') ?? req.headers.get('x-real-ip') ?? 'local';
  const r = await placeCall(deps, actor, phone, { ip });
  return json(r, { status: 202 });
}, { mutation: true });
