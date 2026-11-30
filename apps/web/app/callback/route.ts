import { finishCatalogConnect } from '@kin/service';
import { infra } from '@/lib/server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * OAuth redirect for Swiggy and Zepto: both allowlist exactly http://localhost/callback, so this is served on
 * port 80 of this machine by the proxy. The provider is identified by the opaque state value.
 */
export async function GET(req: Request) {
  const url = new URL(req.url);
  const code = url.searchParams.get('code');
  const state = url.searchParams.get('state');
  const back = (q: string) => Response.redirect(`http://localhost/settings/providers?${q}`, 302);
  if (url.searchParams.get('error')) return back(`error=${encodeURIComponent(url.searchParams.get('error_description') ?? url.searchParams.get('error')!)}`);
  if (!code || !state) return back('error=missing%20code');
  try {
    const provider = await finishCatalogConnect(infra().deps, state, code, url.searchParams.get('iss'));
    return back(`connected=${provider}`);
  } catch (e) {
    return back(`error=${encodeURIComponent(e instanceof Error ? e.message : String(e))}`);
  }
}
