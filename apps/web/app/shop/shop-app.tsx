'use client';
import { AccountButton } from '@/components/account-button';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { RequestView } from '@kin/service';
import { formatINR, TopBar } from '@/components/ui';
import { CallPanel } from '@/components/call-panel';
import { Recognizer, SpeechOut } from '@/components/voice';

type Phase = 'idle' | 'listening' | 'thinking' | 'speaking';
type Lang = 'hi' | 'en';
type LogEntry = { id: string; who: 'kin' | 'you'; text: string; afterSeq?: number };

const T = {
  hi: {
    start: 'शुरू करें',
    continue: 'जारी रखें',
    stop: 'रोकें',
    repeat: 'फिर से',
    slower: 'धीरे',
    end: 'बंद करें',
    speak: 'बोलिए',
    type: 'लिखकर बताइए',
    send: 'भेजें',
    basket: 'आपकी सूची',
    emptyBasket: 'अभी सूची खाली है। जैसे कहिए: "एक किलो आटा, एक लीटर दूध और चाय पत्ती"',
    needsDetail: 'जानकारी चाहिए',
    budget: 'बजट',
    by: 'तक',
    compare: 'दुकानों की तुलना',
    review: 'ऑर्डर से पहले देखें',
    items: 'सामान',
    total: 'कुल',
    address: 'पता',
    arrival: 'अनुमानित पहुँच',
    payment: 'भुगतान',
    confirm: 'हाँ, डेमो ऑर्डर कन्फ़र्म करें',
    confirmLive: 'हाँ, ऑर्डर कर दो',
    estimate: 'अनुमान है, पक्का समय नहीं',
    you: 'आप',
    kin: 'किन',
    heard: 'सुना',
    micDenied: 'माइक्रोफ़ोन की अनुमति नहीं मिली। नीचे लिखकर या बटन से जवाब दीजिए।',
    unsupported: 'यह ब्राउज़र आवाज़ नहीं पहचानता। लिखकर या बटन से जवाब दीजिए।',
    order: 'ऑर्डर नंबर',
    demoOrder: 'डेमो ऑर्डर',
    notOrdered: 'अभी कोई ऑर्डर नहीं हुआ है।',
    limited: 'सीमित डेमो समझ',
    family: 'परिवार का जवाब',
    langToggle: 'English',
  },
  en: {
    start: 'Start',
    continue: 'Continue',
    stop: 'Stop',
    repeat: 'Repeat',
    slower: 'Slower',
    end: 'End',
    speak: 'Speak',
    type: 'Or type it',
    send: 'Send',
    basket: 'Your list',
    emptyBasket: 'The list is empty. Try: "One kilo atta, one litre milk and tea"',
    needsDetail: 'needs a detail',
    budget: 'Budget',
    by: 'by',
    compare: 'Stores compared',
    review: 'Review before ordering',
    items: 'Items',
    total: 'Total',
    address: 'Address',
    arrival: 'Estimated arrival',
    payment: 'Payment',
    confirm: 'Yes, confirm demo order',
    confirmLive: 'Yes, place order',
    estimate: 'An estimate, not a promise',
    you: 'You',
    kin: 'Kin',
    heard: 'Heard',
    micDenied: 'Microphone permission was not given. Answer with the buttons or type below.',
    unsupported: 'This browser cannot recognise speech. Answer with the buttons or type below.',
    order: 'Order number',
    demoOrder: 'Demo order',
    notOrdered: 'No order has been placed yet.',
    limited: 'Limited demo understanding',
    family: 'Family reply',
    langToggle: 'हिंदी',
  },
} as const;

const STATUS: Record<string, { hi: string; en: string; tone: 'mint' | 'sky' | 'plain' | 'ink' }> = {
  ready: { hi: 'तैयार', en: 'Ready', tone: 'plain' },
  listening: { hi: 'सुन रही हूँ', en: 'Listening', tone: 'mint' },
  thinking: { hi: 'समझ रही हूँ', en: 'Thinking', tone: 'plain' },
  speaking: { hi: 'बोल रही हूँ', en: 'Speaking', tone: 'plain' },
  needs_detail: { hi: 'एक जानकारी चाहिए', en: 'Needs a detail', tone: 'sky' },
  checking_stores: { hi: 'दुकानें देख रही हूँ', en: 'Checking stores', tone: 'plain' },
  needs_decision: { hi: 'आपका फ़ैसला चाहिए', en: 'Needs a decision', tone: 'sky' },
  waiting_for_family: { hi: 'परिवार के जवाब का इंतज़ार', en: 'Waiting for family', tone: 'plain' },
  ready_to_confirm: { hi: 'कन्फ़र्म के लिए तैयार', en: 'Ready to confirm', tone: 'sky' },
  processing: { hi: 'भेज रही हूँ', en: 'Processing', tone: 'plain' },
  outcome_unknown: { hi: 'नतीजा अभी पता नहीं', en: 'Outcome not yet known', tone: 'ink' },
  saved: { hi: 'सेव है', en: 'Saved', tone: 'plain' },
  complete: { hi: 'पूरा हुआ', en: 'Complete', tone: 'mint' },
};

const POLL_STATES = new Set(['checking_stores', 'processing', 'outcome_unknown', 'waiting_for_family']);
const LISTEN_STATES = new Set(['ready', 'needs_detail', 'needs_decision', 'ready_to_confirm']);
const uid = () => crypto.randomUUID();

async function api<T>(url: string, method: 'GET' | 'POST', payload?: unknown): Promise<{ ok: true; data: T } | { ok: false; status: number; error: string; message: string; latest?: T }> {
  const res = await fetch(url, { method, headers: payload ? { 'Content-Type': 'application/json' } : {}, body: payload ? JSON.stringify(payload) : undefined, cache: 'no-store' });
  const data = await res.json().catch(() => ({}));
  if (res.ok) return { ok: true, data: data as T };
  if (res.status === 401) window.location.assign('/login');
  return { ok: false, status: res.status, error: data.error ?? 'ERROR', message: data.message ?? 'Request failed', latest: data.latest };
}

export function ShopApp({ initial, displayName }: { initial: RequestView | null; displayName: string }) {
  const [view, setView] = useState<RequestView | null>(initial);
  const [phase, setPhase] = useState<Phase>('idle');
  const [started, setStarted] = useState(false);
  const [interim, setInterim] = useState('');
  const [typed, setTyped] = useState('');
  const [youSaid, setYouSaid] = useState<LogEntry[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  const [micProblem, setMicProblem] = useState<'denied' | 'unsupported' | null>(null);
  const [announce, setAnnounce] = useState('');

  const viewRef = useRef(view);
  const startedRef = useRef(false);
  const spokenSeq = useRef<number>(initial?.messages.at(-1)?.seq ?? 0);
  const epoch = useRef<number>(initial?.listeningEpoch ?? 0);
  const failures = useRef(0);
  const silenceAsked = useRef(false);
  const silenceTimers = useRef<ReturnType<typeof setTimeout>[]>([]);
  const busy = useRef(false);
  const rec = useMemo(() => new Recognizer(1200), []);
  const out = useMemo(() => new SpeechOut(), []);
  const typedRef = useRef<HTMLInputElement>(null);
  /** ?voice=off: buttons and typing only (no speech playback, no microphone). */
  const voiceOff = useRef(false);
  useEffect(() => {
    voiceOff.current = new URLSearchParams(window.location.search).get('voice') === 'off';
  }, []);

  const lang: Lang = view?.language ?? 'hi';
  const t = T[lang];

  useEffect(() => {
    viewRef.current = view;
  }, [view]);

  const clearSilence = () => {
    silenceTimers.current.forEach(clearTimeout);
    silenceTimers.current = [];
  };

  /* ------------------------------------------------------------ speaking */

  const speakNew = useCallback(
    async (v: RequestView): Promise<boolean> => {
      const fresh = v.messages.filter((m) => m.seq > spokenSeq.current);
      if (voiceOff.current) {
        spokenSeq.current = fresh.at(-1)?.seq ?? spokenSeq.current;
        return true;
      }
      for (const m of fresh) {
        spokenSeq.current = m.seq;
        setPhase('speaking');
        setAnnounce(STATUS.speaking![v.language]);
        const r = await out.speak({ messageId: m.id }, m.speech, v.language, v.speechRate, v.ttsMode === 'server' ? 'server' : 'browser');
        if (r === 'cancelled') return false;
        if (r === 'failed') setNotice(v.language === 'hi' ? 'आवाज़ नहीं चल पाई; संदेश नीचे लिखा है।' : "Couldn't play the voice; the message is shown below.");
      }
      return true;
    },
    [out],
  );

  /* ----------------------------------------------------------- listening */

  const listen = useCallback((resume = false) => {
    const v = viewRef.current;
    if (!v || !startedRef.current) return;
    if (voiceOff.current) {
      setPhase('idle');
      return;
    }
    if (!rec.supported()) {
      setMicProblem('unsupported');
      setPhase('idle');
      return;
    }
    if (micProblem === 'denied') {
      setPhase('idle');
      return;
    }
    if (!resume) {
      clearSilence();
      epoch.current += 1;
    }
    setInterim('');
    setPhase('listening');
    setAnnounce(STATUS.listening![v.language]);
    let heardSomething = false;
    rec.start(v.language === 'hi' ? 'hi-IN' : 'en-IN', {
      onSpeechStart: () => {
        heardSomething = true;
        clearSilence();
      },
      onInterim: (x) => {
        heardSomething = true;
        setInterim(x);
      },
      onFinal: (x) => {
        clearSilence();
        failures.current = 0;
        silenceAsked.current = false;
        void sendTurn(x);
      },
      onError: (code) => {
        if (code === 'not-allowed' || code === 'service-not-allowed') {
          clearSilence();
          setMicProblem('denied');
          setPhase('idle');
          return;
        }
        if (code === 'unsupported') {
          clearSilence();
          setMicProblem('unsupported');
          setPhase('idle');
          return;
        }
        if (code === 'no-speech') return; // silence is handled by the timers and is never approval
        failures.current += 1;
        if (failures.current >= 2) {
          clearSilence();
          setPhase('idle');
          setNotice(v.language === 'hi' ? 'आवाज़ पहचानने में दिक्कत है। बटन से चुनिए या लिखिए।' : 'Speech recognition is having trouble. Use the buttons or type.');
          typedRef.current?.focus();
        } else setTimeout(() => listen(true), 600);
      },
      onIdle: () => {
        // The browser ended recognition without speech: reopen inside the same silence window.
        if (!heardSomething && startedRef.current && !busy.current && viewRef.current && LISTEN_STATES.has(viewRef.current.parentStatus)) setTimeout(() => listen(true), 250);
      },
    });
    if (resume) return;
    // 15 s of silence: ask once. 60 s: save and stop capture.
    silenceTimers.current.push(
      setTimeout(async () => {
        if (silenceAsked.current || !startedRef.current) return;
        silenceAsked.current = true;
        rec.stop();
        setPhase('speaking');
        const r = await out.speak({ key: 'silence_check' }, v.language === 'hi' ? 'क्या हम आगे बढ़ें?' : 'Shall we continue?', v.language, v.speechRate, v.ttsMode === 'server' ? 'server' : 'browser');
        if (r !== 'cancelled' && startedRef.current) listen(true);
      }, 15_000),
    );
    silenceTimers.current.push(
      setTimeout(() => {
        if (startedRef.current && silenceAsked.current) void endConversation(true);
      }, 60_000),
    );
  }, [rec, out, micProblem]);

  /* ------------------------------------------------------- after a reply */

  const afterReply = useCallback(
    async (v: RequestView) => {
      setView(v);
      viewRef.current = v;
      const completed = await speakNew(v);
      if (!completed) return;
      if (v.state === 'READY_FOR_REVIEW' && v.activeQuestion?.kind === 'present_review') {
        setPhase('thinking');
        const r = await api<RequestView>(`/api/v1/requests/${v.requestId}/review`, 'POST', { expectedRevision: v.revision });
        if (r.ok) return afterReply(r.data);
        if (!r.ok && r.latest) return afterReply(r.latest);
      }
      if (startedRef.current && LISTEN_STATES.has(v.parentStatus) && v.activeQuestion?.kind !== 'present_review') listen();
      else setPhase('idle');
    },
    [speakNew, listen],
  );

  const handleResult = useCallback(
    async (r: Awaited<ReturnType<typeof api<RequestView>>>) => {
      busy.current = false;
      if (r.ok) return afterReply(r.data);
      if (r.latest) {
        // Something changed meanwhile: show the latest state and re-ask the current question.
        setNotice(lang === 'hi' ? 'बीच में कुछ बदला, मैं फिर से पूछती हूँ।' : 'Something changed; asking again.');
        spokenSeq.current = Math.max(0, (r.latest.messages.at(-1)?.seq ?? 1) - 1);
        return afterReply(r.latest);
      }
      setNotice(r.message);
      setPhase('idle');
    },
    [afterReply, lang],
  );

  const sendTurn = useCallback(
    async (text: string) => {
      const v = viewRef.current;
      if (!v || busy.current) return;
      busy.current = true;
      rec.stop();
      setInterim('');
      setPhase('thinking');
      setAnnounce(STATUS.thinking![v.language]);
      setYouSaid((xs) => [...xs.slice(-20), { id: uid(), who: 'you', text, afterSeq: v.messages.at(-1)?.seq ?? 0 }]);
      const r = await api<RequestView>(`/api/v1/requests/${v.requestId}/turns`, 'POST', {
        transcript: text,
        language: v.language,
        turnId: uid(),
        listeningEpoch: epoch.current,
        expectedRevision: v.revision,
        activeQuestionId: v.activeQuestion?.id ?? null,
        inputMode: 'voice',
      });
      await handleResult(r);
    },
    [rec, handleResult],
  );

  const sendCommand = useCallback(
    async (command: Record<string, unknown>, label?: string) => {
      const v = viewRef.current;
      if (!v || busy.current) return;
      busy.current = true;
      out.cancel();
      rec.stop();
      clearSilence();
      setPhase('thinking');
      if (label) setYouSaid((xs) => [...xs.slice(-20), { id: uid(), who: 'you', text: label, afterSeq: v.messages.at(-1)?.seq ?? 0 }]);
      const r = await api<RequestView>(`/api/v1/requests/${v.requestId}/commands`, 'POST', { commandId: uid(), expectedRevision: v.revision, activeQuestionId: v.activeQuestion?.id ?? null, command });
      await handleResult(r);
    },
    [out, rec, handleResult],
  );

  /* ------------------------------------------------------------ controls */

  const start = async () => {
    setNotice(null);
    startedRef.current = true;
    setStarted(true);
    failures.current = 0;
    setPhase('thinking');
    const r = await api<RequestView>('/api/v1/requests', 'POST', {});
    if (!r.ok) {
      setNotice(r.message);
      setPhase('idle');
      return;
    }
    // A new request speaks its greeting; a resumed one speaks only what is new since this page loaded.
    if (!viewRef.current || viewRef.current.requestId !== r.data.requestId) spokenSeq.current = 0;
    await afterReply(r.data);
  };

  /** Stop cancels speech, discards stale callbacks and starts a fresh listening epoch. */
  const stop = () => {
    out.cancel();
    rec.stop();
    clearSilence();
    epoch.current += 1;
    if (startedRef.current) listen();
    else setPhase('idle');
  };

  const endConversation = async (bySilence = false) => {
    startedRef.current = false;
    setStarted(false);
    out.cancel();
    rec.stop();
    clearSilence();
    setPhase('idle');
    const v = viewRef.current;
    if (!v || ['CONFIRMED', 'SUBMITTING', 'OUTCOME_UNKNOWN'].includes(v.state)) return;
    const r = await api<RequestView>(`/api/v1/requests/${v.requestId}/commands`, 'POST', { commandId: uid(), expectedRevision: v.revision, command: { kind: 'end', span: bySilence ? 'silence timeout' : 'end button' } });
    if (r.ok) {
      spokenSeq.current = r.data.messages.at(-1)?.seq ?? spokenSeq.current;
      setView(r.data);
    }
  };

  const repeat = async () => {
    const v = viewRef.current;
    if (!v) return;
    out.cancel();
    rec.stop();
    clearSilence();
    const last = v.messages.at(-1);
    if (!last) return;
    setPhase('speaking');
    const r = await out.speak({ messageId: last.id }, last.speech, v.language, v.speechRate, v.ttsMode === 'server' ? 'server' : 'browser');
    if (r !== 'cancelled' && startedRef.current && LISTEN_STATES.has(v.parentStatus)) listen();
    else if (r !== 'cancelled') setPhase('idle');
  };

  const slower = () => sendCommand({ kind: 'slow_down', span: 'slower button' }, T[lang].slower);
  const toggleLang = () => sendCommand({ kind: 'set_language', language: lang === 'hi' ? 'en' : 'hi', span: 'language button' });

  const confirm = async () => {
    const v = viewRef.current;
    const challengeId = (v?.review as { challengeId?: string } | null)?.challengeId;
    if (!v || !challengeId || busy.current) return;
    busy.current = true;
    out.cancel();
    rec.stop();
    clearSilence();
    setPhase('thinking');
    setYouSaid((xs) => [...xs, { id: uid(), who: 'you', text: t.confirm, afterSeq: v.messages.at(-1)?.seq ?? 0 }]);
    const r = await api<RequestView>(`/api/v1/requests/${v.requestId}/confirm`, 'POST', { challengeId, expectedRevision: v.revision, commandId: uid(), explicitConsent: true });
    await handleResult(r);
  };

  const submitTyped = (e: React.FormEvent) => {
    e.preventDefault();
    const x = typed.trim();
    if (!x) return;
    setTyped('');
    out.cancel();
    if (!startedRef.current) {
      startedRef.current = true;
      setStarted(true);
    }
    void sendTurn(x);
  };

  /* -------------------------------------------------------------- polling */

  useEffect(() => {
    if (!view || !POLL_STATES.has(view.parentStatus)) return;
    let cancelled = false;
    const tick = async () => {
      if (cancelled) return;
      const v = viewRef.current;
      if (!v) return;
      const r = await api<RequestView>(`/api/v1/requests/${v.requestId}`, 'GET');
      if (cancelled || !r.ok) return;
      if (r.data.revision !== v.revision || r.data.messages.at(-1)?.seq !== v.messages.at(-1)?.seq) {
        if (startedRef.current) await afterReply(r.data);
        else setView(r.data);
      }
    };
    const id = setInterval(() => void tick(), document.hidden ? 10_000 : 2_000);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, [view, afterReply]);

  useEffect(() => () => {
    out.cancel();
    rec.stop();
    clearSilence();
  }, [out, rec]);

  /* --------------------------------------------------------------- render */

  const statusKey = phase !== 'idle' ? phase : (view?.parentStatus ?? 'ready');
  const status = STATUS[statusKey] ?? STATUS.ready!;
  const review = view?.review as null | {
    store: { name: string; nameHi: string } | null;
    lines: Array<{ name: string; packs: number; unitPricePaise: number | null; linePaise: number | null }>;
    subtotalPaise: number | null;
    adjustments: Array<{ label: string; paise: number }>;
    payablePaise: number | null;
    eta: { text: string } | null;
    address: string | null;
    paymentMethod: string;
    challengeId: string | null;
    source: string;
  };
  const kinLog: LogEntry[] = (view?.messages ?? []).map((m) => ({ id: m.id, who: 'kin', text: m.display, afterSeq: m.seq }));
  const lastKin = kinLog.at(-1);
  const actions = view?.actions ?? [];
  const confirmAction = actions.find((a) => a.id === 'confirm');
  const otherActions = actions.filter((a) => a.id !== 'confirm');

  return (
    <div className="min-h-dvh bg-white pb-36 lg:pb-12">
      <TopBar title={lang === 'hi' ? 'खरीदारी' : 'Shop'} demo={view?.demo ?? true}>
        <button className="btn btn-secondary" onClick={toggleLang} disabled={!view} aria-label={lang === 'hi' ? 'Switch to English' : 'हिंदी में बदलें'}>
          {t.langToggle}
        </button>
        <button className="btn btn-secondary" onClick={() => void endConversation()} disabled={!started}>
          {t.end}
        </button>
        <a className="btn btn-secondary hidden sm:inline-flex" href="/family">
          {lang === 'hi' ? 'परिवार' : 'Family'}
        </a>
        <AccountButton />
      </TopBar>

      <div className="sr-only" aria-live="polite" role="status">
        {announce}
      </div>

      <main id="main" className="mx-auto grid max-w-6xl gap-6 px-4 pt-6 sm:px-6 lg:grid-cols-[1.05fr_0.95fr] lg:grid-rows-[auto_1fr] lg:gap-x-10 lg:gap-y-6 lg:pt-10">
        {/* Conversation column */}
        <section aria-labelledby="talk-h" className="flex flex-col gap-5 lg:col-start-1 lg:row-start-1">
          <div className="flex flex-wrap items-center gap-3">
            <h1 id="talk-h" className="text-[2rem] leading-tight sm:text-[2.5rem]" lang={lang}>
              {lang === 'hi' ? `नमस्ते, ${displayName === 'Sunita' ? 'सुनीता जी' : displayName}` : `Hello, ${displayName}`}
            </h1>
            <StatusChip label={status[lang]} tone={status.tone} live={phase === 'listening'} />
            {view?.interpreter === 'rules' ? (
              <span className="chip bg-surface text-muted" title="Deterministic phrase rules, not free-form model understanding">
                {t.limited}
              </span>
            ) : null}
          </div>

          <div className="flex flex-col gap-4 rounded-[24px] bg-sky px-5 py-5 text-sky-ink sm:px-8 sm:py-7">
            <div className="flex items-center gap-3">
              <VoiceOrb phase={phase} />
              <span className="text-base font-medium">{lang === 'hi' ? 'किन' : 'Kin'}</span>
            </div>
            <div className="flex min-h-[6rem] flex-col justify-end gap-3" lang={lang}>
              {lastKin ? (
                <p key={lastKin.id} className="enter text-[1.5rem] leading-snug sm:text-[1.75rem]">
                  {lastKin.text}
                </p>
              ) : (
                <p className="text-[1.5rem] leading-snug sm:text-[1.75rem]">{lang === 'hi' ? 'शुरू करें दबाइए और बताइए क्या मँगवाना है।' : 'Press Start and say what you need.'}</p>
              )}
              {interim ? (
                <p className="text-lg opacity-80">
                  <span className="font-medium">{t.heard}:</span> {interim}
                </p>
              ) : null}
            </div>
          </div>

          {otherActions.length ? (
            <div className="flex flex-wrap gap-3" role="group" aria-label={lang === 'hi' ? 'जवाब चुनें' : 'Choose an answer'}>
              {otherActions.map((a) => (
                <button key={a.id} className={`btn btn-lg ${a.tone === 'primary' ? 'btn-mint' : 'btn-secondary'}`} onClick={() => void sendCommand(a.command, a.label)} disabled={phase === 'thinking'}>
                  {a.label}
                </button>
              ))}
            </div>
          ) : null}

          {micProblem ? (
            <p role="alert" className="rounded-[16px] bg-ink px-5 py-4 text-white">
              {micProblem === 'denied' ? t.micDenied : t.unsupported}
            </p>
          ) : null}
          {notice ? (
            <p role="status" className="rounded-[16px] bg-surface px-5 py-4">
              {notice}
            </p>
          ) : null}

          <form onSubmit={submitTyped} className="flex gap-2">
            <label htmlFor="typed" className="sr-only">
              {t.type}
            </label>
            <input
              id="typed"
              ref={typedRef}
              value={typed}
              onChange={(e) => setTyped(e.target.value)}
              placeholder={t.type}
              lang={lang}
              autoComplete="off"
              className="min-h-14 w-full rounded-full border hairline bg-white px-5 text-lg outline-none focus-visible:outline-2"
            />
            <button className="btn btn-secondary btn-lg shrink-0" type="submit" disabled={!typed.trim() || phase === 'thinking'}>
              {t.send}
            </button>
          </form>

        </section>

        {/* Basket and review column: second on phones, right column on desktop */}
        <section aria-labelledby="basket-h" className="flex flex-col gap-5 lg:col-start-2 lg:row-span-2 lg:row-start-1">
          <CallPanel lang={lang} />
          <div className="panel flex flex-col gap-4 p-5 sm:p-6">
            <div className="flex items-baseline justify-between gap-3">
              <h2 id="basket-h" className="text-[1.5rem]">
                {t.basket}
              </h2>
              {view?.budgetPaise != null || view?.deadline ? (
                <p className="text-base text-muted">
                  {view?.budgetPaise != null ? (
                    <>
                      {t.budget} <span className="figure text-ink">{formatINR(view.budgetPaise)}</span>
                    </>
                  ) : null}
                  {view?.deadline ? <> · {lang === 'hi' ? `${view.deadline.text} ${t.by}` : `${t.by} ${view.deadline.text}`}</> : null}
                </p>
              ) : null}
            </div>
            {view && view.lines.length ? (
              <ul className="flex flex-col divide-y divide-[var(--p-line)]">
                {view.lines.map((l) => (
                  <li key={l.id} className="flex min-h-14 items-center justify-between gap-3 py-3" lang={lang}>
                    <div className="flex flex-col">
                      <span className="text-[1.2rem] leading-snug">{l.text}</span>
                      <span className="text-base text-muted">
                        {l.packs != null ? (lang === 'hi' ? `${l.packs} पैकेट` : `${l.packs} ${l.packs === 1 ? 'pack' : 'packs'}`) : null}
                        {!l.resolved ? (
                          <span className="ml-2 inline-flex items-center gap-1 rounded-full bg-white px-2 py-0.5 text-sm text-ink">
                            <span aria-hidden="true">?</span> {t.needsDetail}
                          </span>
                        ) : null}
                      </span>
                    </div>
                    <span className="figure text-[1.2rem]">{l.linePaise != null ? formatINR(l.linePaise) : ''}</span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-lg text-muted" lang={lang}>
                {t.emptyBasket}
              </p>
            )}
          </div>

          {view?.comparison && view.comparison.length && !review ? (
            <div className="flex flex-col gap-3 rounded-[24px] border hairline p-5 sm:p-6">
              <h2 className="text-[1.25rem]">{t.compare}</h2>
              <ul className="grid gap-3 sm:grid-cols-2">
                {view.comparison.map((c, i) => (
                  <li key={c.providerId} className={`rounded-[16px] p-4 ${i === 0 ? 'bg-accent' : 'bg-surface'}`}>
                    <p className="text-base">{lang === 'hi' ? c.store?.nameHi : c.store?.name}</p>
                    <p className="figure text-[2rem] leading-tight">{formatINR(c.payablePaise)}</p>
                    <p className="text-base text-muted">{lang === 'hi' ? 'चार्ज मिलाकर' : 'incl. charges'}{c.eta ? ` · ~${c.eta}` : ''}</p>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          {review ? (
            <div className="flex flex-col gap-4 rounded-[24px] border-2 border-ink p-5 sm:p-6" aria-labelledby="review-h">
              <div className="flex items-center justify-between gap-3">
                <h2 id="review-h" className="text-[1.5rem]" lang={lang}>
                  {t.review}
                </h2>
                <span className="text-base text-muted">{lang === 'hi' ? review.store?.nameHi : review.store?.name}</span>
              </div>
              <ul className="flex flex-col gap-2" lang={lang}>
                {review.lines.map((l, i) => (
                  <li key={i} className="flex justify-between gap-3 text-lg">
                    <span>
                      {l.name} × {l.packs}
                    </span>
                    <span className="figure">{formatINR(l.linePaise)}</span>
                  </li>
                ))}
              </ul>
              <dl className="grid grid-cols-[1fr_auto] gap-x-3 gap-y-2 border-t hairline pt-3 text-lg">
                <dt>{t.items}</dt>
                <dd className="figure text-right">{formatINR(review.subtotalPaise)}</dd>
                {review.adjustments.map((a, i) => (
                  <FeeRow key={i} label={a.label} paise={a.paise} />
                ))}
                <dt className="pt-2 text-[1.5rem] font-medium">{t.total}</dt>
                <dd className="figure pt-2 text-right text-[2.25rem] leading-none font-medium">{formatINR(review.payablePaise)}</dd>
              </dl>
              <dl className="grid gap-1 text-lg" lang={lang}>
                <div className="flex justify-between gap-3">
                  <dt className="text-muted">{t.address}</dt>
                  <dd>{review.address}</dd>
                </div>
                <div className="flex justify-between gap-3">
                  <dt className="text-muted">{t.arrival}</dt>
                  <dd>
                    {review.eta?.text ?? '—'} <span className="block text-right text-sm text-muted">{t.estimate}</span>
                  </dd>
                </div>
                <div className="flex justify-between gap-3">
                  <dt className="text-muted">{t.payment}</dt>
                  <dd>{review.paymentMethod}</dd>
                </div>
              </dl>
              {view?.state === 'AWAITING_PARENT' && review.challengeId && confirmAction ? (
                <button className="btn btn-primary btn-xl w-full" onClick={() => void confirm()} disabled={phase === 'thinking'}>
                  {view.demo ? t.confirm : t.confirmLive}
                </button>
              ) : null}
            </div>
          ) : null}

          {view?.order ? (
            <div className="rounded-[24px] bg-accent p-5 sm:p-6" role="status">
              <p className="text-base">{view.order.source === 'demo' ? t.demoOrder : ''}</p>
              <p className="text-[1.5rem]">
                {t.order} <span className="figure">{view.order.displayNumber}</span>
              </p>
              <p className="figure text-[2rem]">{formatINR(view.order.payablePaise)}</p>
            </div>
          ) : view && view.state !== 'CONFIRMED' && view.lines.length ? (
            <p className="text-base text-muted" lang={lang}>
              {t.notOrdered}
            </p>
          ) : null}
        </section>

        <section aria-label={lang === 'hi' ? 'पूरी बातचीत' : 'Full conversation'} className="lg:col-start-1 lg:row-start-2">
            <ol className="flex flex-col gap-3" aria-label={lang === 'hi' ? 'बातचीत' : 'Conversation'}>
            {mergeLog(kinLog, youSaid).map((e) => (
              <li key={e.id} className={`max-w-[92%] rounded-[16px] px-4 py-3 text-lg ${e.who === 'kin' ? 'bg-surface' : 'ml-auto bg-ink text-white'}`} lang={lang}>
                <span className="sr-only">{e.who === 'kin' ? t.kin : t.you}: </span>
                {e.text}
              </li>
            ))}
          </ol>
        </section>
      </main>

      {/* Persistent control bar: Start/Stop, Repeat and Slower reachable without scrolling. */}
      <nav aria-label={lang === 'hi' ? 'आवाज़ नियंत्रण' : 'Voice controls'} className="fixed inset-x-0 bottom-0 z-40 border-t hairline bg-white/95 backdrop-blur lg:static lg:mx-auto lg:mt-8 lg:max-w-6xl lg:border-0 lg:bg-transparent lg:px-6">
        <div className="mx-auto flex max-w-6xl items-center gap-2 px-4 py-3 sm:gap-3 sm:px-6 lg:px-0">
          {phase === 'speaking' || phase === 'listening' ? (
            <button className="btn btn-primary btn-lg flex-1 sm:flex-none" onClick={stop}>
              <span aria-hidden="true">■</span> {t.stop}
            </button>
          ) : !started || phase === 'idle' ? (
            <button
              className="btn btn-primary btn-lg flex-1 sm:flex-none"
              onClick={() => (started ? listen() : void start())}
              disabled={phase !== 'idle' || (started && !!micProblem)}
            >
              <MicIcon /> {started ? t.speak : view && view.lines.length ? t.continue : t.start}
            </button>
          ) : (
            <button className="btn btn-primary btn-lg flex-1 sm:flex-none" disabled>
              <span className="bars inline-flex h-5 items-center gap-[3px]" aria-hidden="true">
                <span className="h-4" />
                <span className="h-5" />
                <span className="h-3" />
              </span>
              {status[lang]}
            </button>
          )}
          <button className="btn btn-secondary btn-lg" onClick={() => void repeat()} disabled={!view?.messages.length}>
            {t.repeat}
          </button>
          <button className="btn btn-secondary btn-lg" onClick={() => void slower()} disabled={!view || phase === 'thinking'}>
            {t.slower}
          </button>
        </div>
      </nav>
    </div>
  );
}

function FeeRow({ label, paise }: { label: string; paise: number }) {
  return (
    <>
      <dt>{label}</dt>
      <dd className="figure text-right">{formatINR(paise)}</dd>
    </>
  );
}

/** Chronological transcript: each of your turns follows the Kin message it answered. The latest Kin line is in the panel. */
function mergeLog(kin: LogEntry[], you: LogEntry[]): LogEntry[] {
  const out: LogEntry[] = [];
  const last = kin.at(-1)?.afterSeq ?? 0;
  for (const k of kin) {
    if (k.afterSeq !== last) out.push(k);
    for (const y of you) if (y.afterSeq === k.afterSeq) out.push(y);
  }
  for (const y of you) if ((y.afterSeq ?? 0) > last) out.push(y);
  return out.slice(-8);
}

function StatusChip({ label, tone, live }: { label: string; tone: 'mint' | 'sky' | 'plain' | 'ink'; live: boolean }) {
  const cls = tone === 'mint' ? 'bg-accent text-ink' : tone === 'sky' ? 'bg-sky-deep text-sky-ink' : tone === 'ink' ? 'bg-ink text-white' : 'bg-surface text-ink';
  return (
    <span className={`chip ${cls}`}>
      <span aria-hidden="true" className={`relative inline-block h-2.5 w-2.5 rounded-full ${tone === 'ink' ? 'bg-white' : 'bg-ink'} ${live ? 'breathe' : ''}`} />
      {tone === 'ink' ? <span aria-hidden="true">!</span> : null}
      {label}
    </span>
  );
}

function VoiceOrb({ phase }: { phase: Phase }) {
  return (
    <span aria-hidden="true" className="relative inline-flex h-12 w-12 shrink-0 items-center justify-center">
      <span className={`absolute inset-0 rounded-full transition-colors duration-300 ${phase === 'listening' ? 'bg-accent breathe' : 'bg-white/70'}`} />
      {phase === 'speaking' || phase === 'thinking' ? (
        <span className="bars relative flex h-6 items-center gap-[3px] text-sky-ink">
          <span className="h-3" />
          <span className="h-6" />
          <span className="h-4" />
          <span className="h-5" />
        </span>
      ) : (
        <span className="relative h-3.5 w-3.5 rounded-full bg-sky-ink" />
      )}
    </span>
  );
}

function MicIcon() {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
      <rect x="9" y="3" width="6" height="12" rx="3" />
      <path d="M5 11a7 7 0 0 0 14 0M12 18v3" />
    </svg>
  );
}
