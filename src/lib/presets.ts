import { ImportPreset } from './types';

// Best-effort built-in formats. Column names follow each provider's export headers;
// if a provider changes its format, map the columns by hand and save as a custom preset.
export const BUILTIN_PRESETS: ImportPreset[] = [
  {
    name: '微信支付账单',
    builtin: true,
    mode: 'import',
    match: ['交易时间', '交易对方', '收/支', '交易单号'],
    columns: {
      date: ['交易时间'],
      description: ['交易对方', '商品'],
      amount: ['金额(元)', '金额（元）', '金额'],
      direction: ['收/支'],
      external_id: ['交易单号'],
    },
    dateFormat: 'YMD',
    amountSign: 'expense_positive',
    skipKeywords: ['零钱提现', '零钱充值', '零钱通', '信用卡还款', '转入零钱'],
    defaults: { currency: 'CNY', source: 'wechat' },
  },
  {
    name: '支付宝账单',
    builtin: true,
    mode: 'import',
    match: ['交易时间', '交易对方', '收/支', '交易订单号'],
    columns: {
      date: ['交易时间'],
      description: ['交易对方', '商品说明'],
      amount: ['金额'],
      direction: ['收/支'],
      external_id: ['交易订单号'],
    },
    dateFormat: 'YMD',
    amountSign: 'expense_positive',
    skipKeywords: ['余额宝', '信用卡还款', '提现', '充值'],
    defaults: { currency: 'CNY', source: 'alipay' },
  },
  {
    name: 'Chase 信用卡',
    builtin: true,
    mode: 'import',
    match: ['Transaction Date', 'Post Date', 'Description', 'Amount'],
    columns: {
      date: ['Transaction Date'],
      description: ['Description'],
      amount: ['Amount'],
    },
    dateFormat: 'MDY',
    amountSign: 'expense_negative',
    skipKeywords: ['AUTOMATIC PAYMENT', 'Payment Thank You', 'AUTOPAY'],
    defaults: { currency: 'USD', source: 'bank:Chase' },
  },
  {
    name: 'Amex 信用卡',
    builtin: true,
    mode: 'import',
    match: ['Date', 'Description', 'Amount'],
    columns: {
      date: ['Date'],
      description: ['Description'],
      amount: ['Amount'],
    },
    dateFormat: 'MDY',
    amountSign: 'expense_positive',
    skipKeywords: ['AUTOPAY', 'ONLINE PAYMENT', 'MOBILE PAYMENT', 'PAYMENT - THANK YOU'],
    defaults: { currency: 'USD', source: 'bank:Amex' },
  },
  {
    name: 'BoA 银行/信用卡',
    builtin: true,
    mode: 'import',
    match: ['Posted Date', 'Payee', 'Amount'],
    columns: {
      date: ['Posted Date'],
      description: ['Payee'],
      amount: ['Amount'],
    },
    dateFormat: 'MDY',
    amountSign: 'expense_negative',
    skipKeywords: ['PAYMENT - THANK YOU', 'ONLINE BANKING PAYMENT', 'BA ELECTRONIC PAYMENT'],
    defaults: { currency: 'USD', source: 'bank:BoA' },
  },
  {
    name: 'Citi 信用卡',
    builtin: true,
    mode: 'import',
    match: ['Status', 'Date', 'Description', 'Debit', 'Credit'],
    columns: {
      date: ['Date'],
      description: ['Description'],
      debit: ['Debit'],
      credit: ['Credit'],
    },
    dateFormat: 'MDY',
    amountSign: 'expense_positive',
    skipKeywords: ['AUTOPAY', 'ONLINE PAYMENT', 'PAYMENT THANK YOU'],
    defaults: { currency: 'USD', source: 'bank:Citi' },
  },
  {
    name: 'Apple Card',
    builtin: true,
    mode: 'import',
    match: ['Transaction Date', 'Clearing Date', 'Description', 'Merchant', 'Amount (USD)'],
    columns: {
      date: ['Transaction Date'],
      description: ['Merchant', 'Description'],
      amount: ['Amount (USD)'],
    },
    dateFormat: 'MDY',
    amountSign: 'expense_positive',
    skipKeywords: ['ACH DEPOSIT', 'INTERNET TRANSFER', 'PAYMENT'],
    defaults: { currency: 'USD', source: 'bank:Apple Card' },
  },
  {
    name: 'Discover 信用卡',
    builtin: true,
    mode: 'import',
    match: ['Trans. Date', 'Post Date', 'Description', 'Amount'],
    columns: {
      date: ['Trans. Date'],
      description: ['Description'],
      amount: ['Amount'],
    },
    dateFormat: 'MDY',
    amountSign: 'expense_positive',
    skipKeywords: ['INTERNET PAYMENT', 'DIRECTPAY', 'PAYMENT - THANK YOU'],
    defaults: { currency: 'USD', source: 'bank:Discover' },
  },
  {
    name: 'Amazon 订单（补充描述）',
    builtin: true,
    mode: 'enrich',
    match: ['Order ID', 'Order Date', 'Product Name'],
    columns: {
      date: ['Order Date'],
      amount: ['Total Owed'],
      description: ['Product Name'],
      order_id: ['Order ID'],
    },
    dateFormat: 'YMD',
    amountSign: 'expense_positive',
    skipKeywords: [],
    defaults: { currency: 'USD', source: 'amazon' },
    enrichPrefix: 'Amazon: ',
  },
];

export function blankPreset(): ImportPreset {
  return {
    name: '',
    mode: 'import',
    columns: {},
    dateFormat: 'auto',
    amountSign: 'expense_positive',
    skipKeywords: [],
    defaults: { currency: 'CNY', source: 'bank', payer: '' },
  };
}

/** Pick the preset whose `match` headers all appear in the header row. Saved presets win over built-ins. */
export function detectPreset(header: string[], presets: ImportPreset[]): ImportPreset | null {
  const set = new Set(header.map((h) => h.trim()));
  const ordered = [...presets.filter((p) => !p.builtin), ...presets.filter((p) => p.builtin)];
  for (const p of ordered) {
    const keys = p.match?.length ? p.match : Object.values(p.columns).flat();
    if (keys.length && keys.every((k) => set.has(k))) return p;
  }
  return null;
}
