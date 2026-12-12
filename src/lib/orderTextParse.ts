// Pure local parser for pasted DoorDash / Amazon order emails or web order pages.
// Runs entirely in the browser/local server — no API key, no external network calls.
import { pad2 } from './dates';
import { importKey } from './importKey';
import type { OrderGroup } from './orders';
import type { Currency } from './types';

const MONTHS: Record<string, number> = {
  jan: 1,
  january: 1,
  feb: 2,
  february: 2,
  mar: 3,
  march: 3,
  apr: 4,
  april: 4,
  may: 5,
  jun: 6,
  june: 6,
  jul: 7,
  july: 7,
  aug: 8,
  august: 8,
  sep: 9,
  sept: 9,
  september: 9,
  oct: 10,
  october: 10,
  nov: 11,
  november: 11,
  dec: 12,
  december: 12,
};

const FEE_LINE_RE =
  /\b(subtotal|sub-total|tax|estimated tax|taxes|delivery fee|service fee|fees|tip|dasher tip|discount|promo|promotion|coupon|savings|credits?|dashpass|shipping|handling|gift card|rewards?|points|total|grand total|order total|total charged|amount charged|paid with|payment|balance|charged)\b/i;

function extractDate(text: string, fallbackMonth: string): string | null {
  // 2026-03-15 or 2026/03/15
  const iso = text.match(/\b(20\d{2})[-/](\d{1,2})[-/](\d{1,2})\b/);
  if (iso) return `${iso[1]}-${pad2(Number(iso[2]))}-${pad2(Number(iso[3]))}`;

  // Mar 15, 2026 / March 15, 2026 / Mar 15 2026
  const mdyText = text.match(
    /\b(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\.?\s+(\d{1,2})(?:st|nd|rd|th)?(?:,?\s*(20\d{2}))?\b/i
  );
  if (mdyText) {
    const mon = MONTHS[mdyText[1].toLowerCase()];
    const day = Number(mdyText[2]);
    const year = mdyText[3] ? Number(mdyText[3]) : Number(fallbackMonth.slice(0, 4));
    if (mon && day >= 1 && day <= 31) return `${year}-${pad2(mon)}-${pad2(day)}`;
  }

  // 03/15/2026
  const mdy = text.match(/\b(\d{1,2})\/(\d{1,2})\/(20\d{2})\b/);
  if (mdy) {
    const m = Number(mdy[1]);
    const d = Number(mdy[2]);
    if (m >= 1 && m <= 12 && d >= 1 && d <= 31) return `${mdy[3]}-${pad2(m)}-${pad2(d)}`;
  }

  return null;
}

function parseMoneyVal(s: string): number | null {
  const n = Number(s.replace(/,/g, ''));
  return Number.isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : null;
}

function extractTotal(lines: string[]): number | null {
  // Prefer explicit Grand Total / Order Total / Total Charged / Total lines (search from bottom up)
  const patterns = [
    /(?:grand\s+total|order\s+total|total\s+charged|total\s+for\s+this\s+order|amount\s+charged)\s*:?\s*\$?\s*([\d,]+\.\d{2})/i,
    /^total\s*:?\s*\$?\s*([\d,]+\.\d{2})$/i,
    /\btotal\b[^\n$]*\$\s*([\d,]+\.\d{2})/i,
  ];
  for (const pat of patterns) {
    for (let i = lines.length - 1; i >= 0; i--) {
      const m = lines[i].match(pat);
      if (m) {
        const v = parseMoneyVal(m[1]);
        if (v !== null) return v;
      }
      // Handle label on one line and "$42.18" on the next line
      if (/^(?:grand\s+total|order\s+total|total\s+charged|total)\s*:?$/i.test(lines[i]) && lines[i + 1]) {
        const nextM = lines[i + 1].match(/^\$?\s*([\d,]+\.\d{2})$/);
        if (nextM) {
          const v = parseMoneyVal(nextM[1]);
          if (v !== null) return v;
        }
      }
    }
  }
  return null;
}

function extractItems(lines: string[], total: number | null): { name: string; amount: number }[] {
  const items: { name: string; amount: number }[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line || FEE_LINE_RE.test(line)) continue;

    // Pattern 1: "1x Pork Xiao Long Bao $16.50" or "2 × Spicy Ramen  $24.00" or "Bounty Paper Towels $24.99"
    const sameLine = line.match(/^(?:(\d+)\s*[x×]\s+)?(.+?)\s+\$\s*([\d,]+\.\d{2})$/i);
    if (sameLine) {
      const qty = sameLine[1] ? `${sameLine[1]}x ` : '';
      const name = sameLine[2].replace(/\s*[-–·:]\s*$/, '').trim();
      const amount = parseMoneyVal(sameLine[3]);
      if (name.length >= 2 && amount !== null && !FEE_LINE_RE.test(name)) {
        if (total === null || amount <= total + 0.01) {
          items.push({ name: `${qty}${name}`, amount });
        }
      }
      continue;
    }

    // Pattern 2: Item line followed immediately by standalone "$16.50" on next line
    const next = lines[i + 1];
    if (next && /^\$\s*([\d,]+\.\d{2})$/.test(next) && !/^(order|placed|delivered|receipt|http|www\.)/i.test(line)) {
      const m = next.match(/^\$\s*([\d,]+\.\d{2})$/);
      const amount = m ? parseMoneyVal(m[1]) : null;
      const name = line.replace(/^(\d+)\s*[x×]\s+/i, '$1x ').trim();
      if (name.length >= 2 && amount !== null && !FEE_LINE_RE.test(name)) {
        if (total === null || amount <= total + 0.01) {
          items.push({ name, amount });
          i++;
        }
      }
    }
  }
  return items;
}

function extractRestaurantOrTitle(lines: string[], platform: 'doordash' | 'amazon'): string {
  for (const line of lines) {
    const fromMatch = line.match(
      /(?:your\s+order\s+from|order\s+from|receipt\s+from|thanks\s+for\s+ordering\s+from|restaurant|merchant|store)\s*:?\s*(.+)/i
    );
    if (fromMatch) {
      const cleaned = fromMatch[1]
        .replace(/\s+(?:is\s+confirmed|was\s+delivered|receipt|order\s+#.*)$/i, '')
        .replace(/[!.,]+$/, '')
        .trim();
      if (cleaned.length >= 2) return cleaned;
    }
  }
  if (platform === 'doordash') {
    // Fallback: first short non-metadata line
    for (const line of lines.slice(0, 8)) {
      if (
        line.length >= 2 &&
        line.length <= 60 &&
        !/\$|order\s*#|receipt|doordash|delivered|subtotal|total|date|^\d{1,2}[/-]/i.test(line)
      ) {
        return line;
      }
    }
  }
  return '';
}

function parseSingleOrderBlock(
  block: string,
  platform: 'doordash' | 'amazon',
  currency: Currency,
  fallbackMonth: string
): OrderGroup | null {
  const lines = block
    .split(/\r?\n/)
    .map((l) => l.replace(/\t+/g, ' ').replace(/\s+/g, ' ').trim())
    .filter(Boolean);
  if (lines.length === 0) return null;

  const date = extractDate(block, fallbackMonth);
  const month = date ? date.slice(0, 7) : fallbackMonth;
  let total = extractTotal(lines);
  const items = extractItems(lines, total);

  if (total === null) {
    if (items.length > 0) {
      total = Math.round(items.reduce((s, x) => s + x.amount, 0) * 100) / 100;
    } else {
      // Last resort: largest dollar amount in block
      const allMoney = [...block.matchAll(/\$\s*([\d,]+\.\d{2})/g)]
        .map((m) => parseMoneyVal(m[1]))
        .filter((v): v is number => v !== null);
      if (allMoney.length > 0) total = Math.max(...allMoney);
    }
  }
  if (!total || total <= 0) return null;

  const amzId = block.match(/(?:order\s*#\s*|order\s+id\s*:?\s*)(\d{3}-\d{7}-\d{7})/i)?.[1];
  const genericId = block.match(/(?:order\s*#\s*|order\s+id\s*:?\s*)([A-Z0-9-]{4,32})/i)?.[1];
  const orderId = amzId || genericId || null;

  const merchant = extractRestaurantOrTitle(lines, platform);
  const itemSummary = items.map((x) => x.name).join('; ');
  const description =
    platform === 'doordash'
      ? merchant
        ? itemSummary
          ? `${merchant} (${itemSummary})`
          : merchant
        : itemSummary || 'DoorDash 订单'
      : itemSummary || merchant || 'Amazon 订单';

  const key =
    orderId ||
    importKey({
      source: platform,
      date,
      month,
      amount: total,
      currency,
      rawDescription: description,
    });

  return {
    key,
    date,
    month,
    amount: total,
    itemAmounts: items.length > 0 ? items.map((x) => x.amount) : [total],
    items: items.length > 0 ? items : undefined,
    currency,
    description,
  };
}

/**
 * Parse pasted order email / receipt text (supports single or multiple orders separated by --- / === / Order #).
 */
export function parseOrderText(
  rawText: string,
  platform: 'doordash' | 'amazon',
  currency: Currency,
  fallbackMonth: string
): OrderGroup[] {
  const text = rawText.trim();
  if (!text) return [];

  // Split by explicit dividers (--- / ===) or repeated Amazon "Order #111-..." headers
  let blocks = text
    .split(/\n\s*(?:---+|\={3,})\s*\n/)
    .map((b) => b.trim())
    .filter(Boolean);

  if (blocks.length === 1 && platform === 'amazon') {
    const parts = text.split(/(?=(?:^|\n)\s*order\s*#\s*\d{3}-\d{7}-\d{7})/i).filter((p) => p.trim());
    if (parts.length > 1) blocks = parts;
  }

  const out: OrderGroup[] = [];
  const seenKeys = new Set<string>();
  for (const b of blocks) {
    const parsed = parseSingleOrderBlock(b, platform, currency, fallbackMonth);
    if (!parsed) continue;
    let k = parsed.key;
    let n = 2;
    while (seenKeys.has(k)) {
      k = `${parsed.key}#${n++}`;
    }
    seenKeys.add(k);
    out.push({ ...parsed, key: k });
  }
  return out;
}
