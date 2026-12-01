import Link from 'next/link';
import type { ReactNode } from 'react';
import { Mark } from './ui';

export function AuthShell({ children }: { children: ReactNode }) {
  return (
    <main id="main" className="mx-auto grid min-h-dvh max-w-6xl items-center gap-10 px-4 py-10 sm:px-6 lg:grid-cols-[1fr_auto]">
      <div className="flex max-w-xl flex-col gap-5">
        <Link href="/" className="flex w-fit items-center gap-2 text-[1.5rem] font-medium">
          <Mark /> Kin
        </Link>
        <h1 className="text-[2.5rem] leading-[1.05] sm:text-[3.25rem]">Try Kin as a parent shopping by voice.</h1>
        <p className="text-muted">
          Sign in to get your own private demo household. Stores, prices and checkout are a demonstration: no real order or payment ever happens. Continue with Google in one step; no phone number is needed to sign in. To get a call from Kin, you type your Indian mobile number on the shop page.
        </p>
      </div>
      <div className="justify-self-center">{children}</div>
    </main>
  );
}
