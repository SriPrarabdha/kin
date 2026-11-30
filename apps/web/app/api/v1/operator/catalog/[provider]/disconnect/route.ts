import { disconnectCatalog, type CatalogProviderId } from '@kin/service';
import { infra, json } from '@/lib/server';

export const runtime = 'nodejs';

export async function POST(_req: Request, ctx: { params: Promise<{ provider: string }> }) {
  const { provider } = await ctx.params;
  if (provider !== 'swiggy' && provider !== 'zepto') return json({ error: 'UNKNOWN_PROVIDER' }, { status: 404 });
  await disconnectCatalog(infra().deps, provider as CatalogProviderId);
  return json({ ok: true });
}
