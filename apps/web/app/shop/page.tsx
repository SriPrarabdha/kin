import type { Metadata } from 'next';
import { currentRequestId, getView } from '@kin/service';
import { infra } from '@/lib/server';
import { requirePageMember } from '@/lib/page-auth';
import { ShopApp } from './shop-app';

export const metadata: Metadata = { title: 'Shop' };
export const dynamic = 'force-dynamic';

export default async function ShopPage() {
  const { actor, member } = await requirePageMember('parent');
  const { deps } = infra();
  const id = await currentRequestId(deps, actor);
  const view = id ? await getView(deps, actor, id) : null;
  return <ShopApp initial={view} displayName={member.displayName} />;
}
