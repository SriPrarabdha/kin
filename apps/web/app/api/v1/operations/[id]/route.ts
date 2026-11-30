import { and, eq } from 'drizzle-orm';
import { providerOperations } from '@kin/db';
import { membershipOf, notFound } from '@kin/service';
import { route } from '@/lib/server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const GET = route<{ id: string }>(async ({ params, actor, deps }) => {
  const m = await membershipOf(deps.db, actor);
  const [op] = await deps.db
    .select({ id: providerOperations.id, type: providerOperations.type, status: providerOperations.status, requestId: providerOperations.requestId, updatedAt: providerOperations.updatedAt })
    .from(providerOperations)
    .where(and(eq(providerOperations.id, params.id), eq(providerOperations.householdId, m.householdId)))
    .limit(1);
  if (!op) throw notFound('operation not found');
  return op;
});
