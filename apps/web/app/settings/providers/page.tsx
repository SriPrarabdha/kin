import type { Metadata } from 'next';
import { ProvidersApp } from './providers-app';

export const metadata: Metadata = { title: 'Store connections' };
export const dynamic = 'force-dynamic';

/** Operator page. The proxy serves it only on this machine (never through the public tunnel). */
export default function ProvidersPage() {
  return <ProvidersApp />;
}
