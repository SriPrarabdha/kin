'use client';
import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';

type CallInfo = { configured: boolean; verifiedPhone: string | null; call: { id: string; status: string; phone: string; endReason: string | null } | null };
const LIVE = new Set(['queued', 'dialing', 'ringing', 'in_progress']);
const STATUS: Record<string, { hi: string; en: string }> = {
  queued: { hi: 'कॉल लगा रही हूँ', en: 'Placing the call' },
  dialing: { hi: 'घंटी जा रही है', en: 'Ringing your phone' },
  ringing: { hi: 'घंटी जा रही है', en: 'Ringing your phone' },
  in_progress: { hi: 'कॉल चल रही है', en: 'On the call' },
  completed: { hi: 'कॉल पूरी हुई', en: 'Call ended' },
  failed: { hi: 'कॉल नहीं लग पाई', en: 'Call could not be placed' },
  no_answer: { hi: 'जवाब नहीं मिला', en: 'No answer' },
};

/** "Get a call from Kin": the whole demo over the phone, to the visitor's verified +91 number only. */
export function CallPanel({ lang }: { lang: 'hi' | 'en' }) {
  const [info, setInfo] = useState<CallInfo | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const load = useCallback(async () => {
    const r = await fetch('/api/v1/calls', { cache: 'no-store' });
    if (r.ok) setInfo(await r.json());
  }, []);
  useEffect(() => {
    void load();
  }, [load]);
  useEffect(() => {
    if (!info?.call || !LIVE.has(info.call.status)) return;
    const id = setInterval(() => void load(), 3000);
    return () => clearInterval(id);
  }, [info, load]);

  const call = async () => {
    setBusy(true);
    setMsg(null);
    const r = await fetch('/api/v1/calls', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) setMsg(d.message ?? 'Could not place the call.');
    setBusy(false);
    void load();
  };

  if (!info) return null;
  const live = info.call && LIVE.has(info.call.status);
  return (
    <section aria-labelledby="call-h" className="flex flex-col gap-3 rounded-[24px] bg-ink p-5 text-white sm:p-6">
      <div className="flex items-center justify-between gap-3">
        <h2 id="call-h" className="text-[1.35rem]">
          {lang === 'hi' ? 'फ़ोन पर किन से बात करें' : 'Talk to Kin on the phone'}
        </h2>
        <span className="chip bg-accent text-ink">{lang === 'hi' ? 'डेमो कॉल' : 'Demo call'}</span>
      </div>
      <p className="text-base text-white/75">
        {lang === 'hi'
          ? 'किन आपके सत्यापित नंबर पर कॉल करेगी और पूरा अनुभव फ़ोन पर कराएगी। कोई असली ऑर्डर या भुगतान नहीं होगा।'
          : 'Kin calls your verified number and runs the whole experience over the phone. No real order or payment happens.'}
      </p>
      {!info.configured ? (
        <p className="rounded-[16px] bg-white/10 px-4 py-3 text-base">{lang === 'hi' ? 'फ़ोन कॉल अभी चालू नहीं हैं।' : 'Phone calls are not switched on yet.'}</p>
      ) : !info.verifiedPhone ? (
        <Link href="/account" className="btn btn-mint btn-lg w-fit">
          {lang === 'hi' ? 'अपना +91 नंबर जोड़ें और सत्यापित करें' : 'Add and verify your +91 number'}
        </Link>
      ) : (
        <div className="flex flex-wrap items-center gap-3">
          <button className="btn btn-mint btn-lg" onClick={() => void call()} disabled={busy || !!live}>
            {live ? STATUS[info.call!.status]![lang] : lang === 'hi' ? `${info.verifiedPhone} पर कॉल करें` : `Call me on ${info.verifiedPhone}`}
          </button>
          {info.call && !live ? <span className="text-base text-white/70">{STATUS[info.call.status]?.[lang] ?? info.call.status}</span> : null}
        </div>
      )}
      {msg ? (
        <p role="alert" className="rounded-[16px] bg-white px-4 py-3 text-base text-ink">
          {msg}
        </p>
      ) : null}
      <p className="text-sm text-white/60">{lang === 'hi' ? 'कॉल पर: 1 दोबारा सुनें, 2 धीरे, 9 बंद करें।' : 'On the call: 1 repeat, 2 slower, 9 end.'}</p>
    </section>
  );
}
