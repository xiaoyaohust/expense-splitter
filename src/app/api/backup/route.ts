import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/db';
import { todayStr } from '@/lib/dates';
import { applyRestore, databaseFingerprint, prepareRestore, listBackups, readBackup } from '@/lib/backup';
import { apiError, LedgerError } from '@/lib/operations';
export const dynamic = 'force-dynamic';
export async function GET(req: NextRequest) {
  if (req.nextUrl.searchParams.get('list') === '1') return NextResponse.json(listBackups());
  const name = req.nextUrl.searchParams.get('name');
  if (name) {
    try {
      return new Response(new Uint8Array(readBackup(name)), {
        headers: {
          'Content-Type': 'application/vnd.sqlite3',
          'Content-Disposition': `attachment; filename="${name}"`,
          'Cache-Control': 'no-store',
        },
      });
    } catch (e) {
      return apiError(e);
    }
  }
  return new Response(new Uint8Array(getDb().serialize()), {
    headers: {
      'Content-Type': 'application/vnd.sqlite3',
      'Content-Disposition': `attachment; filename="expenses-backup-${todayStr()}.db"`,
      'Cache-Control': 'no-store',
    },
  });
}
export async function POST(req: NextRequest) {
  try {
    const file = (await req.formData()).get('file');
    if (!(file instanceof File)) throw new LedgerError('请选择备份文件', 400);
    const preview = prepareRestore(Buffer.from(await file.arrayBuffer()));
    return NextResponse.json({ ...preview, fingerprint: databaseFingerprint(getDb()) });
  } catch (e) {
    return apiError(e);
  }
}
export async function PUT(req: NextRequest) {
  try {
    const b = await req.json();
    return NextResponse.json(applyRestore(getDb(), String(b.token), String(b.fingerprint)));
  } catch (e) {
    return apiError(e);
  }
}
