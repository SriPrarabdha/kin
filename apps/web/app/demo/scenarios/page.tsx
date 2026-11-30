import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { infra } from '@/lib/server';
import { requirePageMember } from '@/lib/page-auth';
import { ScenariosApp } from './scenarios-app';

export const metadata: Metadata = { title: 'Demo scenarios' };
export const dynamic = 'force-dynamic';

/** Mounted only when DEMO_CONTROLS_ENABLED and PROVIDER_MODE=demo; nothing a client sends can enable it. */
export default async function ScenariosPage() {
  if (!infra().deps.cfg.demoControls) notFound();
  await requirePageMember();
  return <ScenariosApp />;
}
