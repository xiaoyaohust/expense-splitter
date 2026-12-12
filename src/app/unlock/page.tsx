'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';

export default function UnlockPage() {
  const [pin, setPin] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const router = useRouter();

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      const res = await fetch('/api/auth', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pin }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '验证失败');
      const next = new URLSearchParams(window.location.search).get('next');
      let dest = '/';
      if (next) {
        // Resolve exactly as the browser would ("/\evil.com" becomes "//evil.com") and only
        // accept same-origin destinations.
        try {
          const url = new URL(next, window.location.origin);
          if (url.origin === window.location.origin) dest = `${url.pathname}${url.search}${url.hash}`;
        } catch {
          /* fall back to "/" */
        }
      }
      router.replace(dest);
      router.refresh();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="min-h-screen bg-gray-50 flex items-center justify-center px-4">
      <form
        onSubmit={submit}
        className="w-full max-w-xs bg-white rounded-2xl border border-gray-200 shadow-sm p-6 flex flex-col gap-4"
      >
        <div>
          <h1 className="text-xl font-bold text-gray-800">Expense Splitter</h1>
          <p className="text-xs text-gray-500 mt-1">请输入局域网访问口令（LAN_PIN）</p>
        </div>
        <input
          type="password"
          inputMode="numeric"
          autoFocus
          value={pin}
          onChange={(e) => setPin(e.target.value)}
          placeholder="输入口令..."
          className="border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-400"
        />
        {error && (
          <p role="alert" className="text-xs text-red-600">
            {error}
          </p>
        )}
        <button
          type="submit"
          disabled={busy || !pin.trim()}
          className="bg-blue-600 hover:bg-blue-700 text-white rounded-lg py-2 text-sm font-medium disabled:opacity-50"
        >
          {busy ? '验证中...' : '解锁进入'}
        </button>
      </form>
    </div>
  );
}
