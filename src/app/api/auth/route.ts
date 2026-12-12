import { NextRequest, NextResponse } from 'next/server';
import { timingSafeEqual } from 'crypto';
import { PIN_COOKIE, pinToken } from '@/lib/pinAuth';

// Global (not per-IP: forwarded-for headers can be spoofed) back-off against PIN guessing.
// After 5 consecutive wrong PINs: locked 30s, doubling per further failure, capped at 15 min.
// Devices that already unlocked keep working via their cookie.
const FREE_ATTEMPTS = 5;
const BASE_LOCK_MS = 30_000;
const MAX_LOCK_MS = 15 * 60_000;
const state = { failures: 0, lockedUntil: 0 };

function samePin(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

export async function GET() {
  return NextResponse.json({ enabled: !!process.env.LAN_PIN?.trim() });
}

export async function POST(req: NextRequest) {
  const expectedPin = process.env.LAN_PIN?.trim();
  if (!expectedPin) return NextResponse.json({ success: true });

  const now = Date.now();
  if (now < state.lockedUntil) {
    const wait = Math.ceil((state.lockedUntil - now) / 1000);
    return NextResponse.json(
      { error: `尝试次数过多，请 ${wait} 秒后再试` },
      { status: 429, headers: { 'Retry-After': String(wait) } }
    );
  }

  const body = await req.json().catch(() => ({}));
  const input = String(body.pin ?? '').trim();
  if (!samePin(input, expectedPin)) {
    state.failures++;
    if (state.failures >= FREE_ATTEMPTS) {
      const lock = Math.min(BASE_LOCK_MS * 2 ** (state.failures - FREE_ATTEMPTS), MAX_LOCK_MS);
      state.lockedUntil = now + lock;
      return NextResponse.json(
        { error: `口令不正确，已锁定 ${Math.ceil(lock / 1000)} 秒` },
        { status: 429, headers: { 'Retry-After': String(Math.ceil(lock / 1000)) } }
      );
    }
    return NextResponse.json(
      { error: `口令不正确（还可尝试 ${FREE_ATTEMPTS - state.failures} 次）` },
      { status: 401 }
    );
  }

  state.failures = 0;
  state.lockedUntil = 0;
  const token = await pinToken(expectedPin);
  const res = NextResponse.json({ success: true });
  const https =
    req.nextUrl.protocol === 'https:' || req.headers.get('x-forwarded-proto') === 'https';
  res.cookies.set(PIN_COOKIE, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: https,
    path: '/',
    maxAge: 60 * 60 * 24 * 30,
  });
  return res;
}

export async function DELETE() {
  const res = NextResponse.json({ success: true });
  res.cookies.set(PIN_COOKIE, '', { httpOnly: true, sameSite: 'lax', path: '/', maxAge: 0 });
  return res;
}
