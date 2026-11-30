'use client';
import { useState } from 'react';

export function LoginButtons() {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const go = async (role: 'parent' | 'family_admin') => {
    setBusy(role);
    setError(null);
    const res = await fetch('/api/v1/dev-login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ role }) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      setError(data.message ?? 'Sign-in failed');
      setBusy(null);
      return;
    }
    window.location.assign(data.next);
  };
  return (
    <div className="flex flex-col gap-3">
      <button className="btn btn-primary btn-xl w-full justify-between" onClick={() => go('parent')} disabled={!!busy}>
        <span className="flex flex-col items-start text-left">
          <span>Sunita · parent</span>
          <span className="text-base font-normal opacity-75">Shops by voice in Hindi or English</span>
        </span>
        <span aria-hidden="true">→</span>
      </button>
      <button className="btn btn-secondary btn-xl w-full justify-between" onClick={() => go('family_admin')} disabled={!!busy}>
        <span className="flex flex-col items-start text-left">
          <span>Rahul · family</span>
          <span className="text-base font-normal opacity-75">Approves occasional exceptions</span>
        </span>
        <span aria-hidden="true">→</span>
      </button>
      {error ? (
        <p role="alert" className="rounded-[16px] bg-ink px-5 py-4 text-white">
          {error}
        </p>
      ) : null}
    </div>
  );
}
