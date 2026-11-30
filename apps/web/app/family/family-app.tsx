'use client';
import { AccountButton } from '@/components/account-button';
import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { Empty, formatINR, TopBar } from '@/components/ui';

type Approval = {
  id: string;
  version: number;
  status: 'pending' | 'approved' | 'declined' | 'expired' | 'replaced';
  reason: string | null;
  decisionSource: string | null;
  createdAt: string;
  expiresAt: string;
  expiresInSeconds: number;
  decidedAt: string | null;
  shopper: string;
  provider: string;
  lines: Array<{ name: string; packs: number; requestedPacks: number | null; unitPricePaise: number | null; linePaise: number | null }>;
  subtotalPaise: number | null;
  adjustments: Array<{ label: string; paise: number }>;
  payablePaise: number;
  budgetPaise: number | null;
  thresholdPaise: number;
  address: string | null;
  eta: string | null;
};
type Inbox = { household: { id: string; policy: { thresholdPaise: number; version: number } }; me: { displayName: string }; approvals: Approval[]; roleplay?: boolean };

const STATUS_LABEL: Record<Approval['status'], string> = {
  pending: 'Waiting for you',
  approved: 'Approved',
  declined: 'Declined',
  expired: 'Expired',
  replaced: 'Replaced by a newer request',
};

export function FamilyApp({ displayName }: { displayName: string }) {
  const [inbox, setInbox] = useState<Inbox | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    const res = await fetch('/api/v1/family/approvals', { cache: 'no-store' });
    if (res.status === 401) return window.location.assign('/login');
    if (res.ok) setInbox(await res.json());
  }, []);

  useEffect(() => {
    void load();
    let id: ReturnType<typeof setInterval>;
    const schedule = () => {
      clearInterval(id);
      id = setInterval(() => void load(), document.hidden ? 10_000 : 2_000);
    };
    schedule();
    document.addEventListener('visibilitychange', schedule);
    return () => {
      clearInterval(id);
      document.removeEventListener('visibilitychange', schedule);
    };
  }, [load]);

  const decide = async (a: Approval, decision: 'approve' | 'decline', reason: string) => {
    setBusy(a.id);
    setError(null);
    const res = await fetch(`/api/v1/approvals/${a.id}/decision`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ decision, expectedVersion: a.version, ...(reason.trim() ? { reason: reason.trim() } : {}) }),
    });
    if (!res.ok) {
      const d = await res.json().catch(() => ({}));
      setError(d.message ?? 'That decision could not be saved.');
    }
    setBusy(null);
    void load();
  };

  const pending = inbox?.approvals.filter((a) => a.status === 'pending') ?? [];
  const past = inbox?.approvals.filter((a) => a.status !== 'pending') ?? [];

  return (
    <div className="min-h-dvh pb-16">
      <TopBar title="Family" demo>
        <Link href="/shop" className="btn btn-secondary">
          Shop
        </Link>
        <AccountButton />
      </TopBar>
      <main id="main" className="mx-auto flex max-w-4xl flex-col gap-8 px-4 pt-8 sm:px-6 lg:pt-12">
        <header className="flex flex-col gap-2">
          <h1 className="text-[2.25rem] leading-tight sm:text-[3rem]">Hello, {displayName}</h1>
          <p className="max-w-2xl text-muted">
            You approve or decline the exact basket below, including every fee. Approving never places an order: the parent hears the final details and decides.
          </p>
        </header>

        {inbox?.roleplay ? (
          <p className="rounded-[16px] bg-sky px-5 py-4 text-sky-ink">
            Demo role-play: you are acting as Rahul, the family member of your own fictional household. In a real household this is a different person with their own sign-in, and a parent can never approve their own exception.
          </p>
        ) : null}

        {error ? (
          <p role="alert" className="rounded-[16px] bg-ink px-5 py-4 text-white">
            {error}
          </p>
        ) : null}

        <section aria-labelledby="pending-h" className="flex flex-col gap-4">
          <h2 id="pending-h" className="text-[1.5rem]">
            Waiting for you {pending.length ? <span className="figure text-muted">({pending.length})</span> : null}
          </h2>
          {pending.length ? pending.map((a) => <ApprovalCard key={a.id} a={a} busy={busy === a.id} onDecide={decide} />) : <Empty>No requests are waiting. Routine orders under the household limit never come here.</Empty>}
        </section>

        {inbox ? <PolicyForm policy={inbox.household.policy} onSaved={load} /> : null}

        {past.length ? (
          <section aria-labelledby="past-h" className="flex flex-col gap-3">
            <h2 id="past-h" className="text-[1.25rem]">
              Earlier decisions
            </h2>
            <ul className="flex flex-col divide-y divide-[var(--p-line)] rounded-[24px] border hairline">
              {past.map((a) => (
                <li key={a.id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-4 text-lg">
                  <span>
                    {a.shopper} · {a.provider} · <span className="figure">{formatINR(a.payablePaise)}</span>
                  </span>
                  <span className="chip bg-surface">
                    {STATUS_LABEL[a.status]}
                    {a.decisionSource === 'demo_scenario' ? ' (simulated by demo scenario)' : ''}
                  </span>
                </li>
              ))}
            </ul>
          </section>
        ) : null}
      </main>
    </div>
  );
}

function ApprovalCard({ a, busy, onDecide }: { a: Approval; busy: boolean; onDecide: (a: Approval, d: 'approve' | 'decline', reason: string) => void }) {
  const [reason, setReason] = useState('');
  // Remaining time comes from the server, on the same clock that will expire the request.
  const minutesLeft = Math.ceil(a.expiresInSeconds / 60);
  return (
    <article className="flex flex-col gap-5 rounded-[24px] border-2 border-ink p-5 sm:p-7" aria-label={`Request from ${a.shopper}`}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="text-base text-muted">
            {a.shopper} · {a.provider} · {a.address}
          </p>
          <p className="figure text-[2.75rem] leading-none">{formatINR(a.payablePaise)}</p>
        </div>
        <div className="flex flex-col items-end gap-1 text-base">
          <span className="chip bg-sky text-sky-ink">Above the household limit of {formatINR(a.thresholdPaise)}</span>
          {a.budgetPaise !== null ? <span className="text-muted">Parent&apos;s budget {formatINR(a.budgetPaise)}</span> : null}
        </div>
      </div>
      <table className="w-full text-lg">
        <caption className="sr-only">Exact products and fees</caption>
        <tbody>
          {a.lines.map((l, i) => (
            <tr key={i} className="border-b hairline">
              <td className="py-2 pr-3">
                {l.name} × {l.packs}
                {l.requestedPacks !== null && l.requestedPacks !== l.packs ? <span className="ml-2 text-base text-muted">(asked {l.requestedPacks})</span> : null}
              </td>
              <td className="figure py-2 text-right">{formatINR(l.linePaise)}</td>
            </tr>
          ))}
          <tr>
            <td className="pt-2 pr-3 text-muted">Items</td>
            <td className="figure pt-2 text-right">{formatINR(a.subtotalPaise)}</td>
          </tr>
          {a.adjustments.map((x, i) => (
            <tr key={i}>
              <td className="pr-3 text-muted">{x.label}</td>
              <td className="figure text-right">{formatINR(x.paise)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="text-base text-muted">
        Estimated arrival {a.eta ?? 'unknown'} (an estimate) · expires in about {minutesLeft} min
      </p>
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
        <label className="flex flex-1 flex-col gap-1 text-base">
          <span>Note for the parent (optional)</span>
          <input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={140} className="min-h-12 rounded-full border hairline px-4 text-lg" />
        </label>
        <div className="flex gap-2">
          <button className="btn btn-primary btn-lg" disabled={busy} onClick={() => onDecide(a, 'approve', reason)}>
            Approve {formatINR(a.payablePaise)}
          </button>
          <button className="btn btn-secondary btn-lg" disabled={busy} onClick={() => onDecide(a, 'decline', reason)}>
            Decline
          </button>
        </div>
      </div>
    </article>
  );
}

function PolicyForm({ policy, onSaved }: { policy: { thresholdPaise: number; version: number }; onSaved: () => void }) {
  const [rupees, setRupees] = useState(String(policy.thresholdPaise / 100));
  const [msg, setMsg] = useState<string | null>(null);
  useEffect(() => setRupees(String(policy.thresholdPaise / 100)), [policy.thresholdPaise]);
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    const n = Number(rupees);
    if (!Number.isInteger(n) || n < 0) return setMsg('Enter whole rupees.');
    const res = await fetch('/api/v1/family/policy', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ thresholdPaise: n * 100, expectedVersion: policy.version }) });
    const d = await res.json().catch(() => ({}));
    setMsg(res.ok ? `Saved. Pending requests were replaced and will be re-evaluated (policy v${d.version}).` : (d.message ?? 'Could not save'));
    onSaved();
  };
  return (
    <section aria-labelledby="policy-h" className="panel flex flex-col gap-3 p-5 sm:p-7">
      <h2 id="policy-h" className="text-[1.25rem]">
        Household limit per order
      </h2>
      <p className="text-base text-muted">Orders above this need your approval. It is not a daily cap, and it never lets an order exceed the parent&apos;s own budget.</p>
      <form onSubmit={save} className="flex flex-wrap items-end gap-3">
        <label className="flex flex-col gap-1 text-base">
          <span>Limit in rupees</span>
          <input inputMode="numeric" value={rupees} onChange={(e) => setRupees(e.target.value)} className="figure min-h-12 w-40 rounded-full border hairline bg-white px-4 text-lg" />
        </label>
        <button className="btn btn-secondary btn-lg" type="submit">
          Save limit
        </button>
        <span className="text-base text-muted">Version {policy.version}</span>
      </form>
      {msg ? (
        <p role="status" className="text-base">
          {msg}
        </p>
      ) : null}
    </section>
  );
}
