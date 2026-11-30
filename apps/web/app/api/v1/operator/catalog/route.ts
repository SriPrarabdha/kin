import { catalogStatus } from '@kin/service';
import { infra, json } from '@/lib/server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Operator-only (localhost; the proxy refuses this path through the public tunnel). */
export async function GET() {
  const { deps } = infra();
  return json({ providers: await catalogStatus(deps.db), liveCatalog: deps.cfg.liveCatalog, enabled: deps.cfg.providers });
}
