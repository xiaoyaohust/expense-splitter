import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/db';
import { apiError, LedgerError } from '@/lib/operations';
import { applyOrders, matchOrders, OrderRequest } from '@/lib/orders';
export async function GET() {
  return NextResponse.json(
    getDb()
      .prepare(
        "SELECT p.*,a.name AS account_name FROM pending_orders p JOIN accounts a ON a.id=p.account_id WHERE status != 'matched' ORDER BY p.id DESC"
      )
      .all()
  );
}
export async function POST(req: NextRequest) {
  try {
    const b = await req.json();
    const db = getDb();
    const request: OrderRequest = {
      account_id: Number(b.account_id),
      platform: b.platform,
      groups: b.groups,
      prefix: b.prefix,
    };
    if (b.action === 'match') return NextResponse.json(matchOrders(db, request));
    if (b.action === 'apply') {
      if (!Array.isArray(b.updates)) throw new LedgerError('请选择匹配的扣款', 400);
      const op = applyOrders(db, request, b.updates);
      return NextResponse.json({ success: true, count: op.value, operationId: op.operationId });
    }
    throw new LedgerError('操作无效', 400);
  } catch (e) {
    return apiError(e);
  }
}
