import { clerkClient } from '@clerk/nextjs/server';
import { INDIAN_MOBILE, latestCall, placeCall, ServiceError } from '@kin/service';
import { json, route } from '@/lib/server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** The visitor's verified Indian mobile from Clerk. Kin never dials a number typed into the page. */
async function verifiedPhone(userId: string): Promise<string | null> {
  const user = await (await clerkClient()).users.getUser(userId);
  const verified = user.phoneNumbers.filter((p) => p.verification?.status === 'verified' && INDIAN_MOBILE.test(p.phoneNumber));
  const primary = verified.find((p) => p.id === user.primaryPhoneNumberId);
  return (primary ?? verified[0])?.phoneNumber ?? null;
}

export const GET = route(async ({ actor, deps }) => {
  let phone: string | null = null;
  try {
    phone = await verifiedPhone(actor.userId);
  } catch {
    phone = null; // dev-login users have no Clerk profile
  }
  return {
    configured: deps.cfg.callsConfigured && deps.cfg.CALLS_ENABLED,
    verifiedPhone: phone ? phone.replace(/^(\+91)(\d{2})\d{6}(\d{2})$/, '$1 $2•••• ••$3') : null,
    call: await latestCall(deps, actor),
  };
});

export const POST = route(async ({ actor, deps }) => {
  const phone = await verifiedPhone(actor.userId).catch(() => null);
  if (!phone) throw new ServiceError(422, 'PHONE_NOT_VERIFIED', 'Add and verify your Indian mobile number in your account first.');
  const r = await placeCall(deps, actor, phone);
  return json(r, { status: 202 });
}, { mutation: true });
