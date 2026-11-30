import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { membershipOf, type Actor, type Member } from '@kin/service';
import { actorFrom } from './server';

/** Server-side page guard: a session and an active household membership, optionally a role. */
export async function requirePageMember(role?: Member['role'], opts: { allowRoleplay?: boolean } = {}): Promise<{ actor: Actor; member: Member }> {
  const h = await headers();
  const actor = await actorFrom(new Request('http://local/', { headers: h }));
  if (!actor) redirect('/sign-in');
  let member: Member;
  try {
    const { infra } = await import('./server');
    member = await membershipOf(infra().deps.db, actor);
  } catch {
    redirect('/sign-in');
  }
  if (role && member.role !== role && !(opts.allowRoleplay && role === 'family_admin')) redirect(member.role === 'parent' ? '/shop' : '/family');
  return { actor, member };
}
