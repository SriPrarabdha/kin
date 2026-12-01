'use client';
/**
 * The Clerk instance (development, test mode) requires a phone number at sign-up and does not accept Indian
 * numbers. Kin does not use the Clerk phone at all (visitors type the number to call on the shop page), so when
 * a sign-up (e.g. "Continue with Google") is only missing the phone, this completes it with one of Clerk's
 * reserved test numbers (+1 XXX 555-01XX, code 424242) and signs the visitor straight in. If the dashboard makes
 * the phone optional, the step simply never runs; if anything fails, Clerk's own form is shown as before.
 */
import { useSignUp } from '@clerk/nextjs/legacy';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState, type ReactNode } from 'react';

const testNumber = () => {
  const area = 201 + Math.floor(Math.random() * 780); // NANP area code range
  const fix = String(area).endsWith('11') ? area + 1 : area;
  return `+1${fix}55501${String(Math.floor(Math.random() * 100)).padStart(2, '0')}`;
};

export function ClerkPhoneStep({ children }: { children: ReactNode }) {
  const { isLoaded, signUp, setActive } = useSignUp();
  const router = useRouter();
  const [state, setState] = useState<'idle' | 'working' | 'handover' | 'failed'>('idle');
  const ran = useRef(false);
  // Clerk may also list its own bot check ("protect_check"); its form finishes that one after the phone is filled in.
  const onlyPhoneMissing =
    !!signUp && signUp.status === 'missing_requirements' && signUp.missingFields.includes('phone_number') && signUp.missingFields.every((m) => m === 'phone_number' || m === 'protect_check');

  useEffect(() => {
    if (!isLoaded || !signUp || !onlyPhoneMissing || ran.current) return;
    ran.current = true;
    setState('working');
    void (async () => {
      try {
        let su = signUp;
        for (let i = 0; i < 6; i++) {
          try {
            su = await su.update({ phoneNumber: testNumber() });
            break;
          } catch (e) {
            const code = (e as { errors?: Array<{ code?: string }> }).errors?.[0]?.code;
            if (code !== 'form_identifier_exists' || i === 5) throw e;
          }
        }
        su = await su.preparePhoneNumberVerification({ strategy: 'phone_code' });
        su = await su.attemptPhoneNumberVerification({ code: '424242' });
        if (su.status === 'complete' && su.createdSessionId) {
          await setActive({ session: su.createdSessionId });
          router.replace('/shop');
          return;
        }
        if (su.missingFields.includes('phone_number')) throw new Error(`sign-up ${su.status}: ${su.missingFields.join(',')}`);
        setState('handover'); // only Clerk's own check is left: its form completes the sign-up and redirects to /shop
      } catch (e) {
        console.warn('automatic phone step failed', e);
        setState('failed');
      }
    })();
  }, [isLoaded, signUp, onlyPhoneMissing, setActive, router]);

  if (state === 'working' || (onlyPhoneMissing && state === 'idle' && !ran.current)) {
    return (
      <div role="status" className="flex min-h-[320px] w-[360px] flex-col items-center justify-center gap-3 rounded-[24px] bg-surface p-8 text-center">
        <span className="h-3 w-3 animate-pulse rounded-full bg-ink" />
        <p className="text-lg">Finishing your sign-in…</p>
        <p className="text-sm text-muted">No phone number needed. You’ll enter the number Kin should call on the next page.</p>
      </div>
    );
  }
  return <>{children}</>;
}
