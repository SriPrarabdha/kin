import { UserProfile } from '@clerk/nextjs';
import type { Metadata } from 'next';
import Link from 'next/link';
import { TopBar } from '@/components/ui';
import { redirect } from 'next/navigation';

export const metadata: Metadata = { title: 'Your account' };

export default function AccountPage() {
  if (process.env.DEV_LOGIN_ENABLED === 'true' && !process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY) redirect('/login');
  return (
    <div className="min-h-dvh pb-16">
      <TopBar title="Account" demo>
        <Link className="btn btn-secondary" href="/shop">
          Back to Kin
        </Link>
      </TopBar>
      <main id="main" className="mx-auto flex max-w-5xl flex-col gap-6 px-4 pt-8 sm:px-6">
        <p className="max-w-2xl text-muted">Add and verify your Indian mobile number here. Kin only ever calls a number you have verified, and only when you press the call button.</p>
        <UserProfile path="/account" />
      </main>
    </div>
  );
}
