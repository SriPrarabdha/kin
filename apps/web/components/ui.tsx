'use client';
import Link from 'next/link';
import type { ReactNode } from 'react';

export function formatINR(paise: number | null | undefined): string {
  if (paise === null || paise === undefined) return '—';
  const r = Math.floor(Math.abs(paise) / 100);
  const p = Math.abs(paise) % 100;
  const s = String(r);
  const grouped = s.length <= 3 ? s : `${s.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ',')},${s.slice(-3)}`;
  return `${paise < 0 ? '−' : ''}₹${grouped}${p ? '.' + String(p).padStart(2, '0') : ''}`;
}

export function Mark({ size = 28 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true">
      <circle cx="16" cy="16" r="14" fill="none" stroke="currentColor" strokeWidth="3.5" />
      <circle cx="16" cy="16" r="5" fill="#a1ffcb" stroke="currentColor" strokeWidth="2" />
    </svg>
  );
}

export function TopBar({ children, title, demo }: { children?: ReactNode; title?: string; demo?: boolean }) {
  return (
    <header className="sticky top-0 z-30 border-b hairline bg-white/95 backdrop-blur supports-[backdrop-filter]:bg-white/85">
      <div className="mx-auto flex max-w-6xl items-center gap-3 px-4 py-3 sm:px-6">
        <Link href="/" className="flex min-h-12 items-center gap-2 rounded-full pr-2 text-[1.375rem] font-medium tracking-tight" aria-label="Kin home">
          <Mark />
          <span>Kin</span>
        </Link>
        {title ? <span className="hidden text-base text-muted sm:inline">/ {title}</span> : null}
        {demo ? (
          <span className="chip bg-sky text-sky-ink" title="Fictional stores and simulated checkout">
            Demo
          </span>
        ) : null}
        <div className="ml-auto flex items-center gap-2">{children}</div>
      </div>
    </header>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <p className="rounded-[16px] bg-surface px-5 py-6 text-muted">{children}</p>;
}
