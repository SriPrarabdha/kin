import { connectCatalog, type CatalogProviderId } from '@kin/service';
import { infra, json } from '@/lib/server';

export const runtime = 'nodejs';

/** Starts the provider's own sign-in (OTP on Swiggy's / Zepto's page). Kin never sees the OTP. */
export async function GET(_req: Request, ctx: { params: Promise<{ provider: string }> }) {
  const { provider } = await ctx.params;
  if (provider !== 'swiggy' && provider !== 'zepto') return json({ error: 'UNKNOWN_PROVIDER' }, { status: 404 });
  try {
    const url = await connectCatalog(infra().deps, provider as CatalogProviderId);
    return Response.redirect(url ?? 'http://localhost/settings/providers?connected=' + provider, 302);
  } catch (e) {
    return json({ error: 'CONNECT_FAILED', message: e instanceof Error ? e.message : String(e) }, { status: 502 });
  }
}
