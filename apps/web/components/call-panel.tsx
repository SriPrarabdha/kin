'use client';
import { useCallback, useEffect, useState } from 'react';

type CallInfo = { configured: boolean; suggestedPhone: string | null; call: { id: string; status: string; phone: string; endReason: string | null } | null };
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
const LAST = 'kin.callNumber';
const tenDigits = (s: string) => s.replace(/\D/g, '').replace(/^(?:91|0)(?=[6-9]\d{9}$)/, '').slice(0, 10);
const pretty = (d: string) => (d.length > 5 ? `${d.slice(0, 5)} ${d.slice(5)}` : d);

/** "Get a call from Kin": the whole demo over the phone, to the Indian mobile the visitor enters. */
export function CallPanel({ lang }: { lang: 'hi' | 'en' }) {
  const [info, setInfo] = useState<CallInfo | null>(null);
  const [num, setNum] = useState('');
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
    // Prefill: this browser's last number, else an Indian number on the profile.
    let last = '';
    try {
      last = localStorage.getItem(LAST) ?? '';
    } catch {
      /* storage unavailable */
    }
    setNum((n) => n || tenDigits(last || info?.suggestedPhone || ''));
  }, [info?.suggestedPhone]);
  useEffect(() => {
    if (!info?.call || !LIVE.has(info.call.status)) return;
    const id = setInterval(() => void load(), 3000);
    return () => clearInterval(id);
  }, [info, load]);

  const valid = /^[6-9]\d{9}$/.test(num);
  const call = async () => {
    if (!valid) return;
    setBusy(true);
    setMsg(null);
    try {
      localStorage.setItem(LAST, num);
    } catch {
      /* storage unavailable */
    }
    const r = await fetch('/api/v1/calls', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ phone: `+91${num}` }) });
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
          ? 'अपना मोबाइल नंबर डालिए। किन अभी कॉल करेगी और पूरा अनुभव फ़ोन पर कराएगी। कोई असली ऑर्डर या भुगतान नहीं होगा।'
          : 'Enter your mobile number. Kin calls you now and runs the whole experience over the phone. No real order or payment happens.'}
      </p>
      {!info.configured ? (
        <p className="rounded-[16px] bg-white/10 px-4 py-3 text-base">{lang === 'hi' ? 'फ़ोन कॉल अभी चालू नहीं हैं।' : 'Phone calls are not switched on yet.'}</p>
      ) : (
        <form
          className="flex flex-wrap items-center gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            void call();
          }}
        >
          <label className="flex h-[52px] items-center gap-2 rounded-full bg-white/10 px-4 text-lg focus-within:ring-2 focus-within:ring-accent">
            <span className="text-white/70">+91</span>
            <span className="sr-only">{lang === 'hi' ? 'मोबाइल नंबर' : 'Mobile number'}</span>
            <input
              inputMode="numeric"
              autoComplete="tel-national"
              placeholder="98765 43210"
              className="w-[9.5rem] bg-transparent tracking-wide text-white outline-none placeholder:text-white/35"
              value={pretty(num)}
              onChange={(e) => setNum(tenDigits(e.target.value))}
              disabled={busy || !!live}
            />
          </label>
          <button type="submit" className="btn btn-mint btn-lg" disabled={busy || !!live || !valid}>
            {live ? STATUS[info.call!.status]![lang] : lang === 'hi' ? 'मुझे कॉल करें' : 'Call me'}
          </button>
          {info.call && !live ? <span className="text-base text-white/70">{STATUS[info.call.status]?.[lang] ?? info.call.status}</span> : null}
        </form>
      )}
      {msg ? (
        <p role="alert" className="rounded-[16px] bg-white px-4 py-3 text-base text-ink">
          {msg}
        </p>
      ) : null}
      <p className="text-sm text-white/60">
        {lang === 'hi'
          ? 'सिर्फ़ अपना नंबर डालें। कॉल पर: 1 दोबारा सुनें, 2 धीरे, 9 बंद करें।'
          : 'Only enter your own number. On the call: 1 repeat, 2 slower, 9 end.'}
      </p>
    </section>
  );
}
