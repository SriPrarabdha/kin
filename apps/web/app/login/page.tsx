import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { LoginButtons } from './buttons';

export const metadata: Metadata = { title: 'Sign in' };
export const dynamic = 'force-dynamic';

/** Public visitors use Clerk. The seeded fictional accounts are only for local development and tests. */
export default function LoginPage() {
  if (process.env.DEV_LOGIN_ENABLED !== 'true') redirect('/sign-in');
  return (
    <main id="main" className="mx-auto flex min-h-dvh max-w-xl flex-col justify-center gap-8 px-4 py-12 sm:px-6">
      <div className="flex flex-col gap-3">
        <span className="chip w-fit bg-sky text-sky-ink">Development-only sign-in</span>
        <h1 className="text-[2.5rem] leading-[1.05] sm:text-[3.25rem]">Who is using Kin?</h1>
        <p className="text-muted">
          Seeded fictional accounts for local development. Public visitors <Link className="underline" href="/sign-in">sign in with Clerk</Link>.
        </p>
      </div>
      <LoginButtons />
    </main>
  );
}
