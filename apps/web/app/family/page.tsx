import type { Metadata } from 'next';
import { requirePageMember } from '@/lib/page-auth';
import { FamilyApp } from './family-app';

export const metadata: Metadata = { title: 'Family' };
export const dynamic = 'force-dynamic';

export default async function FamilyPage() {
  const { member } = await requirePageMember('family_admin', { allowRoleplay: true });
  return <FamilyApp displayName={member.role === 'parent' ? 'Rahul' : member.displayName} />;
}
