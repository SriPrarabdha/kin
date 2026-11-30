import { ConfirmBody } from '@kin/contracts';
import { confirmOrder } from '@kin/service';
import { body, json, route } from '@/lib/server';

export const runtime = 'nodejs';

export const POST = route<{ id: string }>(async ({ req, params, actor, deps }) => {
  const b = ConfirmBody.parse(await body(req));
  const view = await confirmOrder(deps, actor, params.id, b);
  return json(view, { status: view.state === 'SUBMITTING' ? 202 : 200 });
}, { mutation: true });
