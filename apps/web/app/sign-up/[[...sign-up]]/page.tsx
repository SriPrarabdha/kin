import { SignUp } from '@clerk/nextjs';
import type { Metadata } from 'next';
import { AuthShell } from '@/components/auth-shell';
import { redirect } from 'next/navigation';

export const metadata: Metadata = { title: 'Create your demo account' };

export default function SignUpPage() {
  if (process.env.DEV_LOGIN_ENABLED === 'true' && !process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY) redirect('/login');
  return (
    <AuthShell>
      <SignUp signInUrl="/sign-in" fallbackRedirectUrl="/shop" />
    </AuthShell>
  );
}
