import { SignIn } from '@clerk/nextjs';
import type { Metadata } from 'next';
import { AuthShell } from '@/components/auth-shell';
import { ClerkPhoneStep } from '@/components/clerk-phone-step';
import { redirect } from 'next/navigation';

export const metadata: Metadata = { title: 'Sign in' };

export default function SignInPage() {
  if (process.env.DEV_LOGIN_ENABLED === 'true' && !process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY) redirect('/login');
  return (
    <AuthShell>
      <ClerkPhoneStep>
        <SignIn signUpUrl="/sign-up" fallbackRedirectUrl="/shop" />
      </ClerkPhoneStep>
    </AuthShell>
  );
}
