import { Currency, Payer } from './types';
import { guessCategory, guessSource } from './categorize';
import { addDays, pad2, todayStr } from './dates';

export interface QuickParseResult {
  payer?: Payer;
  amount?: number;
  currency?: Currency;
  description: string;
  coefficient?: number;
  source?: string;
  category?: string;
  date?: string;
}

/**
 * Parse one line like:
 *   "Yiqing 128 买菜 微信"
 *   "$23.5 doordash 晚饭"
 *   "昨天 yao 45.5刀 打车 x0.5"
 *   "12/3 ¥200 电费"
 */
export function quickParse(input: string, today = todayStr()): QuickParseResult {
  const result: QuickParseResult = { description: '' };
  let text = ` ${input.trim()} `;

  const take = (re: RegExp, fn: (m: RegExpMatchArray) => void) => {
    const m = text.match(re);
    if (m) {
      fn(m);
      text = text.replace(m[0], ' ');
    }
  };

  // payer
  take(/(?:^|\s)(yao|yiqing)(?=\s)/i, (m) => {
    result.payer = m[1].toLowerCase() === 'yao' ? 'Yao' : 'Yiqing';
  });

  // dates
  take(/(?:^|\s)(今天|昨天|前天)(?=\s)/, (m) => {
    result.date = addDays(today, m[1] === '今天' ? 0 : m[1] === '昨天' ? -1 : -2);
  });
  if (!result.date) {
    take(/(?:^|\s)(?:(\d{4})[-/])?(\d{1,2})[-/月](\d{1,2})日?(?=\s)/, (m) => {
      const y = m[1] ? Number(m[1]) : Number(today.slice(0, 4));
      result.date = `${y}-${pad2(Number(m[2]))}-${pad2(Number(m[3]))}`;
    });
  }

  // coefficient: x0.5 / *0.5 / ×0.5
  take(/(?:^|\s)[x×*]\s?(\d*\.?\d+)(?=\s)/i, (m) => {
    result.coefficient = parseFloat(m[1]);
  });

  // amount with currency markers
  take(
    /(?:^|\s)(\$|usd\s?|¥|￥|rmb\s?|cny\s?)?(-?\d+(?:\.\d+)?)\s?(刀|美元|美金|usd|块|元|rmb|cny)?(?=\s)/i,
    (m) => {
      result.amount = parseFloat(m[2]);
      const marker = `${m[1] ?? ''}${m[3] ?? ''}`.toLowerCase();
      if (/\$|usd|刀|美元|美金/.test(marker)) result.currency = 'USD';
      else if (/¥|￥|rmb|cny|块|元/.test(marker)) result.currency = 'CNY';
    }
  );

  const rest = text.replace(/\s+/g, ' ').trim();
  const src = guessSource(rest);
  if (src) {
    result.source = src;
    // payment-channel words are not useful in the description
    const cleaned = rest.replace(/(?:^|\s)(微信|wechat|wx|支付宝|alipay|zfb|现金|cash)(?=\s|$)/gi, ' ').replace(/\s+/g, ' ').trim();
    result.description = cleaned || rest;
  } else {
    result.description = rest;
  }
  if (!result.currency && (src === 'doordash' || src === 'amazon')) result.currency = 'USD';
  if (!result.currency && (src === 'wechat' || src === 'alipay')) result.currency = 'CNY';

  const cat = guessCategory(rest);
  if (cat) result.category = cat;
  return result;
}
