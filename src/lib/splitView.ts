import { convert, round2 } from './money';
import type { Currency, Payer } from './types';

export interface SplitTotals {
  personal: number;
  shared: number;
  paid: Record<Payer, number>;
  share: Record<Payer, number>;
  missingRate: boolean;
}

const empty = (): Record<Payer, number> => ({ Yao: 0, Yiqing: 0 });

export function splitTotals(
  rows: { payer: Payer; amount: number; coefficient: number; currency: Currency; kind: string }[],
  target: Currency,
  usdCny: number | null
): SplitTotals {
  const paid = empty();
  const share = empty();
  let personal = 0;
  let shared = 0;
  let missingRate = false;
  for (const row of rows) {
    if (row.kind === 'income' || row.kind === 'transfer') continue;
    const amount = convert(row.amount, row.currency, target, usdCny);
    if (amount === null) {
      missingRate = true;
      continue;
    }
    paid[row.payer] += amount;
    const other: Payer = row.payer === 'Yao' ? 'Yiqing' : 'Yao';
    share[row.payer] += amount * (1 - row.coefficient);
    share[other] += amount * row.coefficient;
    if (row.coefficient > 0.0001) shared += amount;
    else personal += amount;
  }
  return {
    personal: round2(personal),
    shared: round2(shared),
    paid: { Yao: round2(paid.Yao), Yiqing: round2(paid.Yiqing) },
    share: { Yao: round2(share.Yao), Yiqing: round2(share.Yiqing) },
    missingRate,
  };
}
