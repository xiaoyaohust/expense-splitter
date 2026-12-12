import type { MerchantRule } from './types';

// Keyword-based category / source guessing. Order matters: first match wins.

const CATEGORY_RULES: [string, RegExp][] = [
  ['房租', /rent|房租|租金|物业/i],
  ['水电网', /comcast|xfinity|pg&e|pge|electric|utility|utilities|water|internet|verizon|at&t|t-mobile|水费|电费|燃气|网费|话费|宽带/i],
  ['餐饮', /doordash|uber\s*eats|grubhub|restaurant|cafe|coffee|starbucks|pizza|sushi|餐|饭|外卖|奶茶|咖啡|美团|饿了么|火锅|烧烤/i],
  ['买菜', /costco|whole\s*foods|trader\s*joe|safeway|kroger|h\s*mart|99\s*ranch|grocery|market|买菜|超市|菜|水果|盒马|叮咚/i],
  ['交通', /uber|lyft|shell|chevron|gas|parking|toll|metro|bart|caltrain|加油|停车|地铁|打车|滴滴|高铁|公交/i],
  ['旅行', /airline|airbnb|hotel|marriott|hilton|expedia|united|delta|机票|酒店|旅行|携程/i],
  ['医疗', /pharmacy|cvs|walgreens|clinic|hospital|dental|医院|药|体检/i],
  ['娱乐', /netflix|spotify|hulu|disney|youtube|steam|cinema|movie|电影|会员|游戏/i],
  ['购物', /amazon|amzn|target|walmart|ikea|best\s*buy|淘宝|京东|拼多多|天猫|购物/i],
];

export function guessCategory(text: string): string {
  for (const [cat, re] of CATEGORY_RULES) {
    if (re.test(text)) return cat;
  }
  return '';
}

const SOURCE_RULES: [string, RegExp][] = [
  ['wechat', /微信|wechat|\bwx\b/i],
  ['alipay', /支付宝|alipay|\bzfb\b/i],
  ['doordash', /doordash/i],
  ['amazon', /amazon|amzn|亚马逊/i],
  ['cash', /现金|\bcash\b/i],
];

export function guessSource(text: string): string | null {
  for (const [src, re] of SOURCE_RULES) {
    if (re.test(text)) return src;
  }
  return null;
}

export const DEFAULT_CATEGORIES = ['餐饮', '买菜', '日用', '房租', '水电网', '交通', '购物', '娱乐', '医疗', '旅行', '其他'];

/** Match custom merchant rules (case-insensitive substring; longest keyword wins for specificity). */
export function matchMerchantRule(text: string, rules: MerchantRule[]): MerchantRule | null {
  const hay = text.toLowerCase();
  let best: MerchantRule | null = null;
  for (const r of rules) {
    const kw = r.keyword.trim().toLowerCase();
    if (!kw || !hay.includes(kw)) continue;
    if (!best || kw.length > best.keyword.trim().length) best = r;
  }
  return best;
}
