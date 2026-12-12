import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/db';
import { BUILTIN_PRESETS } from '@/lib/presets';
import { ImportPreset } from '@/lib/types';

export const dynamic = 'force-dynamic';

export async function GET() {
  const rows = getDb().prepare('SELECT id, name, config FROM import_presets ORDER BY name').all() as {
    id: number;
    name: string;
    config: string;
  }[];
  const saved: ImportPreset[] = rows.map((r) => ({ ...(JSON.parse(r.config) as ImportPreset), id: r.id, name: r.name, builtin: false }));
  return NextResponse.json([...saved, ...BUILTIN_PRESETS]);
}

// POST ImportPreset — upsert by name
export async function POST(req: NextRequest) {
  const p = (await req.json()) as ImportPreset;
  const name = String(p.name ?? '').trim();
  if (!name) return NextResponse.json({ error: '请填写模板名称' }, { status: 400 });
  if (BUILTIN_PRESETS.some((b) => b.name === name)) {
    return NextResponse.json({ error: '与内置模板重名，请换一个名称' }, { status: 400 });
  }
  const config = JSON.stringify({ ...p, id: undefined, builtin: undefined, name });
  getDb()
    .prepare('INSERT INTO import_presets (name, config) VALUES (?, ?) ON CONFLICT(name) DO UPDATE SET config = excluded.config')
    .run(name, config);
  return NextResponse.json({ success: true });
}

export async function DELETE(req: NextRequest) {
  const id = Number(req.nextUrl.searchParams.get('id'));
  getDb().prepare('DELETE FROM import_presets WHERE id = ?').run(id);
  return NextResponse.json({ success: true });
}
