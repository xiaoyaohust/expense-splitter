import { addDays, isValidDate, pad2, todayStr } from './dates';
import { guessCategory } from './categorize';
import { importKey } from './importKey';
import type { ParsedRow, RowKind } from './importParse';
import { quickParse } from './quickParse';
import type { Currency, Payer } from './types';

export interface TransferParseOptions {
  fallbackMonth: string;
  currency: Currency;
  payer: Payer | '';
  source: 'wechat' | 'alipay';
  today?: string;
}

const SKIP_RE = /提现|充值|零钱通|余额宝|信用卡还款|不计收支/;

function validDate(y: number, m: number, d: number): string | null {
  const s = `${y}-${pad2(m)}-${pad2(d)}`;
  return isValidDate(s) ? s : null;
}

export function findDate(text: string, fallbackMonth: string, today: string): string | null {
  const iso = text.match(/\b(20\d{2})[-/](\d{1,2})[-/](\d{1,2})\b/);
  if (iso) return validDate(Number(iso[1]), Number(iso[2]), Number(iso[3]));
  const cn = text.match(/(20\d{2})年(\d{1,2})月(\d{1,2})日/);
  if (cn) return validDate(Number(cn[1]), Number(cn[2]), Number(cn[3]));
  const rel = text.match(/今天|昨天|前天/);
  if (rel) return addDays(today, rel[0] === '今天' ? 0 : rel[0] === '昨天' ? -1 : -2);
  if (!/20\d{2}/.test(text)) {
    const md = text.match(/(?:^|\s)(\d{1,2})[-/月](\d{1,2})日?(?=\s|$)/);
    if (md) return validDate(Number(fallbackMonth.slice(0, 4)), Number(md[1]), Number(md[2]));
  }
  return null;
}

function amountToken(line: string): { value: number; sign: '-' | '+' | ''; raw: string } | null {
  const t = line.trim();
  const re = /([+-])?\s*(?:¥|￥|\$|人民币|美元)?\s*(\d{1,7}(?:,\d{3})*(?:\.\d{1,2})?)\s*(?:元|块|美元|刀)?/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(t))) {
    const value = Number(m[2].replace(/,/g, ''));
    if (!Number.isFinite(value) || value <= 0) continue;
    const at = m.index ?? 0;
    const around = t.slice(Math.max(0, at - 2), at + m[0].length + 2);
    if (/20\d{2}/.test(around) && !m[1] && !/[¥￥$]/.test(m[0])) continue;
    if (value >= 2000 && value <= 2100 && /20\d{2}/.test(t) && !m[1] && !/[¥￥$元块]/.test(m[0])) continue;
    return { value, sign: (m[1] as '-' | '+' | undefined) ?? '', raw: m[0] };
  }
  return null;
}

function isPureAmount(line: string): boolean {
  return /^(?:支出|收入|退款)?\s*[+-]?\s*(?:¥|￥|\$)?\s*\d{1,7}(?:,\d{3})*(?:\.\d{1,2})?\s*(?:元|块)?$/.test(
    line.trim()
  );
}

function isMeta(line: string): boolean {
  const t = line.trim();
  if (/^(当前状态|支付成功|交易成功|支付方式|收单机构|商户全称|转账单号|账单详情|微信支付|支付宝|交易时间|付款方式)$/.test(t))
    return true;
  if (/^(当前状态|支付方式|收单机构|商户全称|转账单号|交易单号|订单号|付款方式|收款方)[:：]/.test(t)) return true;
  return /支付成功|交易成功|已存入零钱|对方已收钱/.test(t) && t.length < 24;
}

function externalId(text: string): string | null {
  return text.match(/(?:交易单号|转账单号|订单号|流水号)[:：\s]*([A-Za-z0-9-]{6,})/)?.[1] ?? null;
}

function classify(text: string, sign: '-' | '+' | '', magnitude: number): { kind: RowKind; amount: number; reason: string } {
  if (SKIP_RE.test(text)) return { kind: 'skip', amount: magnitude, reason: '充值/提现/还款，默认不计入消费' };
  if (/退款|退货/.test(text)) return { kind: 'refund', amount: -magnitude, reason: '退款' };
  if ((/收入|收款/.test(text) && !/支出/.test(text)) || sign === '+')
    return { kind: 'income', amount: -magnitude, reason: '收入（不影响消费与分摊）' };
  return { kind: 'expense', amount: magnitude, reason: '' };
}

function rowFrom(partial: {
  idx: number;
  date: string | null;
  month: string;
  amount: number;
  currency: Currency;
  raw: string;
  description: string;
  payer: Payer | '';
  coefficient: number;
  category: string;
  source: string;
  external_id: string | null;
  kind: RowKind;
  reason: string;
  occurrence: number;
}): ParsedRow {
  const key = importKey({
    source: partial.source,
    external_id: partial.external_id,
    date: partial.date,
    month: partial.month,
    amount: partial.amount,
    currency: partial.currency,
    rawDescription: partial.raw,
    occurrence: partial.external_id ? 1 : partial.occurrence,
  });
  return {
    idx: partial.idx,
    date: partial.date,
    month: partial.month,
    amount: partial.amount,
    currency: partial.currency,
    rawDescription: partial.raw,
    description: partial.description || '转账',
    payer: partial.payer,
    coefficient: partial.coefficient,
    category: partial.category,
    external_id: partial.external_id,
    order_id: null,
    kind: partial.kind,
    reason: partial.reason,
    key,
  };
}

function fromQuick(line: string, idx: number, opts: TransferParseOptions, today: string, occurrence: number): ParsedRow {
  const q = quickParse(line, today);
  const date = q.date ?? findDate(line, opts.fallbackMonth, today);
  const month = date?.slice(0, 7) ?? opts.fallbackMonth;
  const magnitude = Math.abs(q.amount ?? 0);
  const sign: '-' | '+' | '' = q.amount !== undefined && q.amount < 0 ? '-' : /(?:^|\s)\+/.test(line) ? '+' : '';
  let kind: RowKind = 'invalid';
  let amount = magnitude;
  let reason = '金额无法识别';
  if (q.amount) {
    const c = classify(line, sign, magnitude);
    if (q.amount < 0 && c.kind === 'income' && !/收入|收款/.test(line)) {
      kind = 'expense';
      amount = magnitude;
      reason = '';
    } else {
      kind = c.kind;
      amount = c.amount;
      reason = c.reason;
    }
  }
  const parsedCurrency = q.currency;
  if (parsedCurrency && parsedCurrency !== opts.currency) {
    kind = 'invalid';
    reason = `文本是 ${parsedCurrency}，账户是 ${opts.currency}`;
  }
  const description = q.description || '转账';
  return rowFrom({
    idx,
    date,
    month,
    amount: amount || 0,
    currency: opts.currency,
    raw: line.trim(),
    description,
    payer: q.payer || opts.payer,
    coefficient: q.coefficient ?? 1,
    category: q.category || guessCategory(description),
    source: q.source === 'wechat' || q.source === 'alipay' ? q.source : opts.source,
    external_id: externalId(line),
    kind,
    reason,
    occurrence,
  });
}

function parseBlock(lines: string[], idx: number, opts: TransferParseOptions, today: string, occurrence: number): ParsedRow {
  const blob = lines.join('\n');
  const date = findDate(blob, opts.fallbackMonth, today);
  const month = date?.slice(0, 7) ?? opts.fallbackMonth;
  const pure = lines.find(isPureAmount);
  const chosen = (pure ? amountToken(pure) : null) ?? lines.map(amountToken).find(Boolean) ?? null;
  const note = lines.find((l) => /(?:转账备注|商品说明|商品|转账说明|备注)[:：]/.test(l));
  const noteText = note?.split(/[:：]/).slice(1).join('：').trim();
  const title = lines.find((l) => {
    if (isPureAmount(l) || isMeta(l)) return false;
    if (/^(支出|收入|退款)$/.test(l)) return false;
    if (findDate(l, opts.fallbackMonth, today) && l.length < 24) return false;
    return true;
  });
  const description = (noteText || title || '转账').replace(/^(转账-转给|转账-来自)/, '').trim() || '转账';
  let kind: RowKind = 'invalid';
  let amount = 0;
  let reason = '金额无法识别';
  if (chosen) {
    const c = classify(blob, chosen.sign, chosen.value);
    kind = c.kind;
    amount = c.amount;
    reason = c.reason;
  }
  const leading = blob.match(/^(yao|yiqing)\b/im);
  const payer = leading ? (leading[1].toLowerCase() === 'yao' ? 'Yao' : 'Yiqing') : opts.payer;
  const coef = blob.match(/(?:^|\s)[x×*]\s?(\d*\.?\d+)(?=\s|$)/i);
  return rowFrom({
    idx,
    date,
    month,
    amount,
    currency: opts.currency,
    raw: blob,
    description,
    payer,
    coefficient: coef ? parseFloat(coef[1]) : 1,
    category: guessCategory(`${description} ${blob}`),
    source: /支付宝|alipay/i.test(blob) ? 'alipay' : /微信|wechat/i.test(blob) ? 'wechat' : opts.source,
    external_id: externalId(blob),
    kind,
    reason,
    occurrence,
  });
}

function isOneLiner(line: string): boolean {
  if (isPureAmount(line)) return false;
  const a = amountToken(line);
  return !!a && line.replace(a.raw, '').trim().length > 0;
}

function splitGroups(lines: string[], fallbackMonth: string, today: string): string[][] {
  const groups: string[][] = [];
  let cur: string[] = [];
  let sawAmount = false;
  let sawDate = false;
  const flush = () => {
    if (cur.length) groups.push(cur);
    cur = [];
    sawAmount = false;
    sawDate = false;
  };
  for (const line of lines) {
    const pure = isPureAmount(line);
    const dated = !!findDate(line, fallbackMonth, today) && line.length < 28;
    const field = /[:：]/.test(line) || /备注|商品|说明|单号/.test(line);
    if (sawAmount && pure) flush();
    else if (sawAmount && sawDate && !isMeta(line) && !pure && !dated && !field) flush();
    cur.push(line);
    if (pure) sawAmount = true;
    if (dated) sawDate = true;
  }
  flush();
  return groups.filter((g) => g.some((l) => amountToken(l)));
}

export function parseTransferText(text: string, opts: TransferParseOptions): ParsedRow[] {
  const today = opts.today ?? todayStr();
  const blocks = text
    .split(/\n\s*---\s*\n/)
    .map((part) => part.split(/\n/).map((l) => l.trim()).filter(Boolean))
    .filter((lines) => lines.length);
  const pieces: string[][] = [];
  for (const lines of blocks) {
    if (lines.length === 1 && isOneLiner(lines[0])) pieces.push(lines);
    else if (lines.every(isOneLiner)) lines.forEach((l) => pieces.push([l]));
    else pieces.push(...splitGroups(lines, opts.fallbackMonth, today));
  }
  const counts = new Map<string, number>();
  return pieces.map((lines, idx) => {
    const row = lines.length === 1 && isOneLiner(lines[0])
      ? fromQuick(lines[0], idx, opts, today, 1)
      : parseBlock(lines, idx, opts, today, 1);
    const n = (counts.get(row.key) ?? 0) + 1;
    counts.set(row.key, n);
    if (n === 1 || row.external_id) return row;
    const again = lines.length === 1 && isOneLiner(lines[0])
      ? fromQuick(lines[0], idx, opts, today, n)
      : parseBlock(lines, idx, opts, today, n);
    return again;
  });
}
