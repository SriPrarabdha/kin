import { and, eq } from 'drizzle-orm';
import { orders } from '@kin/db';
import { membershipOf, notFound } from '@kin/service';
import { route } from '@/lib/server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Evidence-backed order status. Demo orders are labelled as demo. */
export const GET = route<{ id: string }>(async ({ params, actor, deps }) => {
  const m = await membershipOf(deps.db, actor);
  const [o] = await deps.db.select().from(orders).where(and(eq(orders.id, params.id), eq(orders.householdId, m.householdId))).limit(1);
  if (!o) throw notFound('order not found');
  return { id: o.id, displayNumber: o.displayNumber, source: o.source, payablePaise: o.payablePaise, paymentMethod: o.paymentMethod, paymentState: o.paymentState, fulfilmentState: o.fulfilmentState, eta: o.eta, createdAt: o.createdAt };
});
