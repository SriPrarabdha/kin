'use client';
import { useCallback, useEffect, useState } from 'react';
import { TopBar } from '@/components/ui';

type P = { id: string; name: string; status: string; address: string | null; tools: string[] | null; lastError: string | null; updatedAt: string | null };
const STATUS: Record<string, string> = { disconnected: 'Disconnected', authenticating: 'Signing in', connected: 'Connected', expired: 'Expired: reconnect', unavailable: 'Unavailable' };

export function ProvidersApp() {
  const [data, setData] = useState<{ providers: P[]; liveCatalog: boolean; enabled: string[] } | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const load = useCallback(async () => {
    const r = await fetch('/api/v1/operator/catalog', { cache: 'no-store' });
    if (r.ok) setData(await r.json());
  }, []);
  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    if (q.get('connected')) setNote(`Connected ${q.get('connected')}. Searches now use your account's live catalogue (read-only).`);
    if (q.get('error')) setNote(`Sign-in did not complete: ${q.get('error')}`);
    void load();
  }, [load]);
  const releaseB = async (enabled: boolean) => {
    const r = await fetch('/api/v1/operator/release-b', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ enabled }) });
    const d = await r.json().catch(() => ({}));
    setNote(r.ok ? (enabled ? 'Your account now uses your real Swiggy cart. Start a new list on /shop.' : 'Back to demo stores.') : (d.message ?? 'Sign in at http://localhost first.'));
  };
  const disconnect = async (id: string) => {
    await fetch(`/api/v1/operator/catalog/${id}/disconnect`, { method: 'POST' });
    void load();
  };
  return (
    <div className="min-h-dvh pb-16">
      <TopBar title="Store connections" demo />
      <main id="main" className="mx-auto flex max-w-4xl flex-col gap-6 px-4 pt-8 sm:px-6 lg:pt-12">
        <header className="flex flex-col gap-2">
          <h1 className="text-[2.25rem] leading-tight sm:text-[3rem]">Live catalogue</h1>
          <p className="max-w-2xl text-muted">
            Operator only, on this machine. Connect your own Swiggy Instamart and Zepto accounts once. Kin uses them read-only to price its demo stores with real products and stock, cached and rate limited. It never adds to your cart or places an order. You sign in on Swiggy&apos;s or Zepto&apos;s own page; Kin never sees your OTP.
          </p>
          {!data?.liveCatalog ? <p className="rounded-[16px] bg-sky px-4 py-3 text-sky-ink">Set ENABLED_PROVIDERS=swiggy_catalog,zepto_catalog to use these for the demo stores.</p> : null}
        </header>
        {note ? (
          <p role="status" className="rounded-[16px] bg-surface px-5 py-4">
            {note}
          </p>
        ) : null}
        <ul className="grid gap-4 sm:grid-cols-2">
          {(data?.providers ?? []).map((p) => (
            <li key={p.id} className="flex flex-col gap-3 rounded-[24px] border hairline p-5">
              <div className="flex items-center justify-between gap-3">
                <h2 className="text-[1.25rem]">{p.name}</h2>
                <span className={`chip ${p.status === 'connected' ? 'bg-accent' : 'bg-sky text-sky-ink'}`}>{STATUS[p.status] ?? p.status}</span>
              </div>
              {p.address ? <p className="text-base text-muted">Searches use: {p.address}</p> : null}
              {p.tools ? <p className="text-sm text-muted">Tools offered: {p.tools.join(', ')}</p> : null}
              {p.lastError ? <p className="text-sm text-muted">Last error: {p.lastError}</p> : null}
              <div className="flex flex-wrap gap-2">
                <a className="btn btn-primary w-fit" href={`/api/v1/operator/catalog/${p.id}/connect`}>
                  {p.status === 'connected' ? 'Reconnect' : `Connect ${p.name}`}
                </a>
                {p.status === 'connected' ? (
                  <button className="btn btn-secondary" onClick={() => void disconnect(p.id)}>
                    Disconnect
                  </button>
                ) : null}
              </div>
            </li>
          ))}
        </ul>
        <section className="flex flex-col gap-3 rounded-[24px] border-2 border-ink p-5 sm:p-6" aria-labelledby="rb-h">
          <h2 id="rb-h" className="text-[1.35rem]">
            Release B: review a real Swiggy cart
          </h2>
          <p className="text-base text-muted">
            For your own signed-in account only. Kin searches Swiggy Instamart, replaces your Swiggy cart with the basket you agree to (it stops if the cart already has items it did not add), reads back the itemised bill and ends with &ldquo;Cart ready for review. No order has been placed.&rdquo; Checkout stays disabled. Sign in at http://localhost first.
          </p>
          <div className="flex flex-wrap gap-2">
            <button className="btn btn-primary" onClick={() => void releaseB(true)}>
              Use my real Swiggy cart
            </button>
            <button className="btn btn-secondary" onClick={() => void releaseB(false)}>
              Back to demo stores
            </button>
          </div>
        </section>
        <p className="text-sm text-muted">The sign-in returns to http://localhost/callback, which both providers allow. Open this page as http://localhost/settings/providers on this machine.</p>
      </main>
    </div>
  );
}
