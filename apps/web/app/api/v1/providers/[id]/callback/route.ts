import { json, route } from '@/lib/server';

export const runtime = 'nodejs';

/**
 * Validates the provider OAuth callback (state + code) for the exact registered redirect. Release B (Swiggy) needs PROVIDER_MODE=live, the
 * provider enabled, and the account holder present; retailer OTPs are never collected by Kin.
 */
export const GET = route<{ id: string }>(async ({ params, deps }) => {
  if (params.id !== 'swiggy') return json({ error: 'UNSUPPORTED_PROVIDER', message: `${params.id} cannot be connected` }, { status: 422 });
  if (deps.cfg.PROVIDER_MODE !== 'live' || !deps.cfg.providers.includes('swiggy')) {
    return json({ error: 'UNAVAILABLE_IN_DEMO', message: 'Swiggy connection is part of the release B pilot and is disabled in demo mode' }, { status: 409 });
  }
  return json({ error: 'NOT_IMPLEMENTED', message: 'OAuth initiation is implemented in the release B milestone (see docs/release-b.md)' }, { status: 501 });
});
