import { ClerkProvider } from '@clerk/nextjs';
import type { Metadata, Viewport } from 'next';
import { DM_Mono, Instrument_Sans, Noto_Sans_Devanagari } from 'next/font/google';
import './globals.css';

const instrument = Instrument_Sans({ subsets: ['latin'], axes: ['wdth'], variable: '--font-instrument', display: 'swap' });
const mono = DM_Mono({ subsets: ['latin'], weight: ['400', '500'], variable: '--font-dm-mono', display: 'swap' });
const devanagari = Noto_Sans_Devanagari({ subsets: ['devanagari'], weight: ['400', '500'], variable: '--font-devanagari', display: 'swap' });

export const metadata: Metadata = {
  title: { default: 'Kin', template: '%s · Kin' },
  description: 'Kin is a voice grocery assistant for older adults in India. This build is a demonstration with fictional stores.',
  icons: { icon: '/favicon.svg' },
};
export const viewport: Viewport = { width: 'device-width', initialScale: 1, themeColor: '#ffffff' };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  const page = (
    <html lang="en" className={`${instrument.variable} ${mono.variable} ${devanagari.variable}`}>
      <body>
        <a href="#main" className="skip-link">
          Skip to content
        </a>
        {children}
      </body>
    </html>
  );
  return process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY ? (
    <ClerkProvider signInUrl="/sign-in" signUpUrl="/sign-up" signInFallbackRedirectUrl="/shop" signUpFallbackRedirectUrl="/shop" appearance={{ variables: { colorPrimary: '#232323', borderRadius: '16px', fontFamily: 'var(--font-instrument), system-ui, sans-serif' } }}>
      {page}
    </ClerkProvider>
  ) : page;
}
