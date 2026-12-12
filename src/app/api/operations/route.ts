import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/db';
import { apiError, undoOperation } from '@/lib/operations';
export async function GET() {
  return NextResponse.json(
    getDb()
      .prepare('SELECT id,kind,label,summary,created_at,undone_at FROM operations ORDER BY id DESC LIMIT 100')
      .all()
  );
}
export async function POST(req: NextRequest) {
  try {
    return NextResponse.json(undoOperation(getDb(), Number((await req.json()).id)));
  } catch (e) {
    return apiError(e);
  }
}
