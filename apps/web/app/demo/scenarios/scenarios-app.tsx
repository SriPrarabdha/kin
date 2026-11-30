'use client';
import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { TopBar } from '@/components/ui';

type State = { scenario: string; scenarios: Array<{ id: string; title: string; description: string }>; events: Array<{ at: string; action: string; result: string; data: unknown }> };

export function ScenariosApp() {
  const [s, setS] = useState<State | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const load = useCallback(async () => {
    const r = await fetch('/api/v1/demo/scenario', { cache: 'no-store' });
    if (r.ok) setS(await r.json());
  }, []);
  useEffect(() => void load(), [load]);
  const apply = async (scenario: string, reset: boolean) => {
    setBusy(true);
    const r = await fetch('/api/v1/demo/scenario', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ scenario, reset }) });
    setMsg(r.ok ? (reset ? `Reset the fictional data and set "${scenario}". Start a new conversation on /shop.` : `Scenario set to "${scenario}".`) : 'Could not change the scenario.');
    setBusy(false);
    void load();
  };
  return (
    <div className="min-h-dvh pb-16">
      <TopBar title="Demo scenarios" demo>
        <Link className="btn btn-secondary" href="/shop">
          Shop
        </Link>
        <Link className="btn btn-secondary" href="/family">
          Family
        </Link>
      </TopBar>
      <main id="main" className="mx-auto flex max-w-5xl flex-col gap-6 px-4 pt-8 sm:px-6 lg:pt-12">
        <header className="flex flex-col gap-2">
          <h1 className="text-[2.25rem] leading-tight sm:text-[3rem]">Fault scenarios</h1>
          <p className="max-w-2xl text-muted">Operator controls for the fictional stores only. They can never touch a live provider account. Reset clears demo requests, carts and orders and restarts the demo clock at 11:00 IST.</p>
        </header>
        {msg ? (
          <p role="status" className="rounded-[16px] bg-surface px-5 py-4">
            {msg}
          </p>
        ) : null}
        <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {(s?.scenarios ?? []).map((x) => (
            <li key={x.id} className={`flex flex-col gap-3 rounded-[24px] p-5 ${s?.scenario === x.id ? 'bg-accent' : 'bg-surface'}`}>
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-[1.2rem]">{x.title}</h2>
                {s?.scenario === x.id ? <span className="chip bg-white">Active</span> : null}
              </div>
              <p className="text-base">{x.description}</p>
              <div className="mt-auto flex flex-wrap gap-2">
                <button className="btn btn-primary" disabled={busy} onClick={() => void apply(x.id, true)}>
                  Reset and use
                </button>
                <button className="btn btn-secondary" disabled={busy || s?.scenario === x.id} onClick={() => void apply(x.id, false)}>
                  Switch only
                </button>
              </div>
            </li>
          ))}
        </ul>
        <section aria-labelledby="ev-h" className="flex flex-col gap-3">
          <h2 id="ev-h" className="text-[1.25rem]">
            Recent redacted events
          </h2>
          <ol className="flex flex-col divide-y divide-[var(--p-line)] rounded-[24px] border hairline font-mono text-sm">
            {(s?.events ?? []).map((e, i) => (
              <li key={i} className="flex flex-wrap gap-3 px-5 py-3">
                <span className="text-muted">{new Date(e.at).toLocaleTimeString()}</span>
                <span>{e.action}</span>
                <span className="text-muted">{e.result}</span>
              </li>
            ))}
          </ol>
        </section>
      </main>
    </div>
  );
}
