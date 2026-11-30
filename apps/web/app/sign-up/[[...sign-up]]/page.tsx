import { SignUp } from '@clerk/nextjs';
import type { Metadata } from 'next';
import { AuthShell } from '@/components/auth-shell';

export const metadata: Metadata = { title: 'Create your demo account' };

export default function SignUpPage() {
  return (
    <AuthShell>
      <SignUp signInUrl="/sign-in" fallbackRedirectUrl="/shop" />
    </AuthShell>
  );
}
