'use client';

import { UserButton } from '@clerk/nextjs';
import Link from 'next/link';

export function AccountButton() {
  return process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY
    ? <UserButton />
    : <Link className="btn btn-secondary" href="/login">Switch demo user</Link>;
}
