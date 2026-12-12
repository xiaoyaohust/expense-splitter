'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import Papa from 'papaparse';
import {
  Account,
  Category,
  ColumnRole,
  CURRENCIES,
  Currency,
  Expense,
  ImportPreset,
  MerchantRule,
  PAYERS,
  Payer,
  ROLE_LABELS,
  SOURCES,
} from '@/lib/types';
import { fmtMoney } from '@/lib/money';
import { blankPreset, BUILTIN_PRESETS } from '@/lib/presets';
import {
  buildEnrichGroups,
  buildRows,
  detectLayout,
  headerNames,
  ParsedRow,
  roleOfColumn,
  setColumnRole,
} from '@/lib/importParse';
import { parseOrderText } from '@/lib/orderTextParse';
import { parseTransferText } from '@/lib/transferTextParse';
import { monthBounds } from '@/lib/dates';
import { matchMerchantRule } from '@/lib/categorize';
import Modal from './Modal';
import AccountReconcile from './AccountReconcile';
import OrderReview from './OrderReview';
import type { OrderRequest } from '@/lib/orders';

interface Props {
  month: string;
  categories: Category[];
  rules?: MerchantRule[];
  initialTransferText?: string;
  onImported: (message: string) => void;
  onClose: () => void;
}

interface PreviewRow extends ParsedRow {
  include: boolean;
  dup: 'exact' | 'similar' | null;
  dupInfo: string;
  candidates: Expense[];
  resolution: 'new' | 'skip' | 'link' | 'both' | 'unresolved';
  link_id?: number;
  refund_of?: number;
  refund_of_key?: string;
}

const ROLES: (ColumnRole | '')[] = [
  '',
  'date',
  'description',
  'amount',
  'debit',
  'credit',
  'direction',
  'payer',
  'currency',
  'category',
  'coefficient',
  'month',
  'external_id',
  'order_id',
];
const inputCls =
  'border border-gray-300 rounded-lg px-2 py-1.5 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-blue-400';

async function readGrid(file: File): Promise<string[][]> {
  const buf = await file.arrayBuffer();
  if (/\.(xlsx|xls)$/i.test(file.name)) {
    const XLSX = await import('xlsx');
    const wb = XLSX.read(buf, { type: 'array' });
    const ws = wb.Sheets[wb.SheetNames[0]];
    const rows = XLSX.utils.sheet_to_json<unknown[]>(ws, { header: 1, raw: false, defval: '' });
    return rows.map((r) => r.map((c) => String(c ?? '').trim()));
  }
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(buf);
  } catch {
    text = new TextDecoder('gbk').decode(buf); // 国内银行 / 支付宝 常用 GBK
  }
  text = text.replace(/^﻿/, '');
  const res = Papa.parse<string[]>(text, { skipEmptyLines: 'greedy' });
  return res.data.map((r) => r.map((c) => (c ?? '').trim()));
}

function textSimilarity(a: string, b: string): number {
  const clean = (s: string) =>
    s
      .toLowerCase()
      .replace(/退款|退货|refund|return|amzn|amazon|doordash|dd\s*\*/gi, ' ')
      .replace(/[^\p{L}\p{N}]+/gu, ' ')
      .trim();
  const ta = clean(a);
  const tb = clean(b);
  if (!ta || !tb) return 0;
  if (ta.includes(tb) || tb.includes(ta)) return 1;
  const setA = new Set(ta.split(' ').filter((w) => w.length >= 2));
  const setB = new Set(tb.split(' ').filter((w) => w.length >= 2));
  if (!setA.size || !setB.size) return 0;
  let common = 0;
  for (const w of setA) if (setB.has(w)) common++;
  return common / Math.max(setA.size, setB.size);
}

export default function CsvImporter({
  month,
  categories,
  rules: propRules,
  initialTransferText,
  onImported,
  onClose,
}: Props) {
  const [step, setStep] = useState<'upload' | 'map' | 'preview' | 'enrich' | 'reconcile'>('upload');
  const [uploadTab, setUploadTab] = useState<'file' | 'paste' | 'transfer'>(initialTransferText ? 'transfer' : 'file');
  const [pastePlatform, setPastePlatform] = useState<'doordash' | 'amazon'>('doordash');
  const [pasteAccountId, setPasteAccountId] = useState<number | null>(null);
  const [pasteText, setPasteText] = useState('');
  const [transferText, setTransferText] = useState(initialTransferText ?? '');
  const [transferAccountId, setTransferAccountId] = useState<number | null>(null);
  const [pasteBackToUpload, setPasteBackToUpload] = useState(false);
  const [previewBack, setPreviewBack] = useState<'map' | 'upload'>('map');
  const [reconcile, setReconcile] = useState<{ accountId: number; from: string; to: string } | null>(null);
  const [grid, setGrid] = useState<string[][]>([]);
  const [fileName, setFileName] = useState('');
  const [presets, setPresets] = useState<ImportPreset[]>(BUILTIN_PRESETS);
  const [preset, setPreset] = useState<ImportPreset>(blankPreset());
  const [detected, setDetected] = useState<string | null>(null);
  const [headerRow, setHeaderRow] = useState(0);
  const [rows, setRows] = useState<PreviewRow[]>([]);
  const [saveName, setSaveName] = useState('');
  const [dragOver, setDragOver] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [rules, setRules] = useState<MerchantRule[]>(propRules ?? []);
  const [originals, setOriginals] = useState<Expense[]>([]);
  const [orderRequest, setOrderRequest] = useState<OrderRequest | null>(null);
  const [bulkPayer, setBulkPayer] = useState<Payer | ''>('');
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    fetch('/api/accounts')
      .then((r) => r.json())
      .then(setAccounts);
    fetch('/api/presets')
      .then((r) => r.json())
      .then(setPresets);
    if (!propRules) {
      fetch('/api/rules')
        .then((r) => r.json())
        .then((d) => Array.isArray(d) && setRules(d))
        .catch(() => {});
    }
  }, [propRules]);

  const headers = useMemo(() => headerNames(grid[headerRow] ?? []), [grid, headerRow]);
  const samples = useMemo(() => grid.slice(headerRow + 1, headerRow + 4), [grid, headerRow]);

  async function handleFile(file: File) {
    setError('');
    try {
      const [g, presetResponse] = await Promise.all([readGrid(file), fetch('/api/presets')]);
      if (!presetResponse.ok) throw new Error('读取导入模板失败，请重试');
      const loadedPresets = (await presetResponse.json()) as ImportPreset[];
      setPresets(loadedPresets);
      if (g.length === 0) throw new Error('文件是空的');
      setGrid(g);
      setFileName(file.name);
      const { headerRow: hr, preset: p } = detectLayout(g, loadedPresets);
      setHeaderRow(hr);
      if (p) {
        setPreset(structuredClone(p));
        setDetected(p.name);
        setSaveName(p.builtin ? '' : p.name);
      } else {
        setPreset(blankPreset());
        setDetected(null);
        setSaveName('');
      }
      setStep('map');
    } catch (e) {
      setError(`读取失败: ${(e as Error).message}`);
    }
  }

  function choosePreset(name: string) {
    const p = presets.find((x) => x.name === name);
    setPreset(p ? structuredClone(p) : blankPreset());
    setSaveName(p && !p.builtin ? p.name : '');
  }

  function setDefaults(patch: Partial<ImportPreset['defaults']>) {
    setPreset((p) => ({ ...p, defaults: { ...p.defaults, ...patch } }));
  }

  async function savePreset() {
    const name = saveName.trim();
    if (!name) return;
    const res = await fetch('/api/presets', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...preset, name, match: headers.filter((h) => !/^列\d+$/.test(h)) }),
    });
    if (!res.ok) {
      setError((await res.json()).error);
      return;
    }
    const list = await (await fetch('/api/presets')).json();
    setPresets(list);
    setPreset((p) => ({ ...p, name, builtin: false }));
    setDetected(name);
  }

  function validateMapping(): string | null {
    const c = preset.columns;
    if (!preset.defaults.account_id) return '请选择付款账户（可以先在设置中添加）';
    if (preset.mode === 'enrich' && !['amazon', 'doordash'].includes(preset.defaults.source))
      return '请选择 Amazon 或 DoorDash 平台';
    if (!c.amount && !c.debit && !c.credit) return '请指定金额列（或支出/收入列）';
    if (!c.description) return '请指定至少一个款项列';
    if (preset.mode === 'import' && !c.payer && !preset.defaults.payer)
      return '请选择这份文件的付款人（或指定付款人列）';
    return null;
  }

  function handlePasteOrders() {
    setError('');
    const acct = accounts.find((a) => a.id === pasteAccountId);
    if (!acct) {
      setError('请先选择付款账户');
      return;
    }
    const groups = parseOrderText(pasteText, pastePlatform, acct.currency, month);
    if (groups.length === 0) {
      setError('未能从文本中识别出有效订单金额，请确认包含总金额（如 Total $42.50）');
      return;
    }
    setPasteBackToUpload(true);
    setOrderRequest({
      account_id: acct.id,
      platform: pastePlatform,
      groups,
      prefix: pastePlatform === 'doordash' ? 'DoorDash: ' : 'Amazon: ',
    });
    setStep('enrich');
  }

  async function openPreview(parsed: ParsedRow[], accountId: number, back: 'map' | 'upload') {
    const hasRefunds = parsed.some((r) => r.kind === 'refund' || r.amount < 0);
    const acct = accounts.find((a) => a.id === accountId);
    const [res, loadedOriginals] = await Promise.all([
      fetch('/api/expenses/import/check', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          account_id: accountId,
          rows: parsed.map((r) => ({
            key: r.key,
            date: r.date,
            month: r.month,
            amount: r.amount,
            currency: r.currency,
          })),
        }),
      }),
      hasRefunds
        ? fetch(
            `/api/expenses?kind=expense&archived=1&limit=300${acct ? `&payer=${encodeURIComponent(acct.payer)}&currency=${encodeURIComponent(acct.currency)}` : ''}`
          ).then((r) => r.json())
        : Promise.resolve([]),
    ]);
    const checkData = await res.json();
    if (!res.ok) throw new Error(checkData.error);
    const origList = Array.isArray(loadedOriginals) ? (loadedOriginals as Expense[]) : [];
    setOriginals(origList);
    const checks = checkData as {
      exact: boolean;
      candidates: Expense[];
      similar: Expense | null;
      similarImported: boolean;
    }[];
    const seen = new Set<string>();
    const initialRows: PreviewRow[] = parsed.map((r, i) => {
      const c = checks[i];
      let dup: PreviewRow['dup'] = c?.exact ? 'exact' : c?.similar ? 'similar' : null;
      let dupInfo = c?.exact
        ? '之前已导入过'
        : c?.similar
          ? c.similarImported
            ? `可能与本账户已导入的「${c.similar.description}」(${c.similar.expense_date ?? c.similar.expense_month}) 是同一笔（银行描述可能变了）；同一笔请跳过，不同的两笔请保留`
            : `可能与已有「${c.similar.description}」(${c.similar.expense_date ?? c.similar.expense_month}) 重复`
          : '';
      if (!dup && seen.has(r.key)) {
        dup = 'exact';
        dupInfo = '文件内重复';
      }
      seen.add(r.key);
      return {
        ...r,
        dup,
        dupInfo,
        candidates: c?.candidates ?? [],
        resolution: dup === 'exact' ? 'skip' : dup === 'similar' ? 'unresolved' : 'new',
        include: r.kind === 'expense' && dup !== 'exact',
      };
    });
    const batchExpenses = initialRows.filter((x) => x.kind === 'expense' && x.include);
    for (const r of initialRows) {
      if (r.kind !== 'refund') continue;
      const absAmt = Math.abs(r.amount);
      const sameBatchMatch = batchExpenses
        .filter(
          (b) =>
            b.payer === r.payer &&
            b.currency === r.currency &&
            b.amount + 0.005 >= absAmt &&
            (!b.date || !r.date || b.date <= r.date)
        )
        .map((b) => ({
          row: b,
          score:
            (Math.abs(b.amount - absAmt) < 0.01 ? 2 : 0) + textSimilarity(r.rawDescription, b.rawDescription) * 3,
        }))
        .filter((x) => x.score >= 2)
        .sort((a, b) => b.score - a.score)[0];
      if (sameBatchMatch) {
        r.refund_of_key = sameBatchMatch.row.key;
        r.coefficient = sameBatchMatch.row.coefficient;
        r.category = sameBatchMatch.row.category;
        r.reason = `退款（已自动配对同批「${sameBatchMatch.row.description}」）`;
        continue;
      }
      const existingMatch = origList
        .filter(
          (o) =>
            o.payer === r.payer &&
            o.currency === r.currency &&
            o.amount + 0.005 >= absAmt &&
            (!o.expense_date || !r.date || o.expense_date <= r.date)
        )
        .map((o) => ({
          orig: o,
          score:
            (Math.abs(o.amount - absAmt) < 0.01 ? 2 : 0) +
            textSimilarity(r.rawDescription, `${o.description} ${o.original_description}`) * 3,
        }))
        .filter((x) => x.score >= 2)
        .sort((a, b) => b.score - a.score)[0];
      if (existingMatch) {
        r.refund_of = existingMatch.orig.id;
        r.coefficient = existingMatch.orig.coefficient;
        r.category = existingMatch.orig.category;
        r.reason = `退款（已自动配对「${existingMatch.orig.description}」）`;
      }
    }
    setPreviewBack(back);
    setRows(initialRows);
    setStep('preview');
  }

  function handleTransferPaste() {
    setError('');
    const acct = accounts.find((a) => a.id === transferAccountId);
    if (!acct) {
      setError('请先选择微信或支付宝账户');
      return;
    }
    const parsed = parseTransferText(transferText, {
      fallbackMonth: month,
      currency: acct.currency,
      payer: acct.payer,
      source: acct.channel === 'alipay' ? 'alipay' : 'wechat',
    }).map((r) => {
      const rule = matchMerchantRule(`${r.description} ${r.rawDescription}`, rules);
      const category = rule?.category || r.category;
      const explicit = /[x×*]\s?\d/.test(r.rawDescription);
      const catCoef = categories.find((c) => c.name === category)?.default_coefficient;
      return {
        ...r,
        category,
        description: rule?.rename_to?.trim() || r.description,
        coefficient: explicit ? r.coefficient : (rule?.coefficient ?? catCoef ?? r.coefficient),
        kind: rule?.auto_skip ? ('skip' as const) : r.kind,
        reason: rule?.auto_skip ? `匹配商户规则「${rule.keyword}」自动跳过` : r.reason,
      };
    });
    if (!parsed.some((r) => r.kind !== 'invalid')) {
      setError('没识别出金额。可以一行一笔，或粘贴账单详情里的金额和日期。');
      return;
    }
    setPreset((p) => ({
      ...p,
      mode: 'import',
      defaults: {
        ...p.defaults,
        account_id: acct.id,
        payer: acct.payer,
        currency: acct.currency,
        source: acct.channel || (acct.channel === 'alipay' ? 'alipay' : 'wechat'),
      },
    }));
    setFileName('微信/支付宝粘贴');
    setLoading(true);
    openPreview(parsed, acct.id, 'upload')
      .catch((e) => setError((e as Error).message))
      .finally(() => setLoading(false));
  }

  async function goNext() {
    setError('');
    const err = validateMapping();
    if (err) {
      setError(err);
      return;
    }
    const parsed = buildRows(grid, headerRow, preset, month, categories, rules);
    if (parsed.length === 0) {
      setError('没有数据行');
      return;
    }
    setLoading(true);
    try {
      if (preset.mode === 'enrich') {
        const groups = buildEnrichGroups(parsed);
        setPasteBackToUpload(false);
        setOrderRequest({
          account_id: preset.defaults.account_id!,
          platform: preset.defaults.source,
          groups,
          prefix: preset.enrichPrefix,
        });
        setStep('enrich');
      } else {
        await openPreview(parsed, preset.defaults.account_id!, 'map');
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }

  function updateRow(i: number, patch: Partial<PreviewRow>) {
    setRows((prev) => prev.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  }

  const included = rows.filter((r) => r.include);
  const missingPayer = included.filter((r) => !r.payer).length;
  const totals = included.reduce<Record<string, number>>((acc, r) => {
    const k = `${r.payer || '?'}|${r.currency}`;
    acc[k] = (acc[k] ?? 0) + (r.kind === 'income' ? 0 : r.amount * r.coefficient);
    return acc;
  }, {});

  async function saveImport() {
    if (missingPayer) {
      setError(`有 ${missingPayer} 行没有付款人`);
      return;
    }
    if (included.some((r) => r.resolution === 'unresolved')) {
      setError('请先处理黄色提示：关联已有记录、确认两笔或跳过');
      return;
    }
    setLoading(true);
    setError('');
    try {
      const res = await fetch('/api/expenses/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          account_id: preset.defaults.account_id,
          fileName,
          rows: included.map((r) => ({
            payer: r.payer,
            amount: r.amount,
            currency: r.currency,
            description: r.description,
            coefficient: r.coefficient,
            expense_month: r.month,
            expense_date: r.date,
            category: r.category,
            source: preset.defaults.source,
            note: r.description !== r.rawDescription ? r.rawDescription : '',
            import_hash: r.key,
            external_id: r.external_id,
            original_description: r.rawDescription,
            kind: r.kind === 'refund' ? 'refund' : r.kind === 'income' ? 'income' : 'expense',
            resolution: r.resolution,
            link_id: r.link_id,
            refund_of: r.refund_of,
            refund_of_key: r.refund_of_key,
          })),
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);
      onImported(
        `已导入 ${data.count} 条，关联 ${data.linked ?? 0} 条${data.skipped ? `，跳过重复 ${data.skipped} 条` : ''}`
      );
      const dates = included.map((r) => r.date).filter((d): d is string => !!d).sort();
      const bounds = monthBounds(month);
      const accountId = preset.defaults.account_id;
      if (accountId) {
        setReconcile({
          accountId,
          from: dates[0] ?? bounds.from,
          to: dates[dates.length - 1] ?? bounds.to,
        });
        setStep('reconcile');
      } else onClose();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }

  const stepLabel = (
    <div className="flex items-center gap-3">
      <span>导入账单</span>
      {step !== 'upload' && (
        <span className="flex items-center gap-1 text-xs text-gray-400 font-normal">
          <span className={step === 'map' ? 'text-blue-600 font-medium' : ''}>① 映射列</span>→
          <span className={step !== 'map' ? 'text-blue-600 font-medium' : ''}>
            ② {step === 'enrich' ? '匹配确认' : '预览确认'}
          </span>
        </span>
      )}
    </div>
  );

  return (
    <Modal title={stepLabel} onClose={onClose} wide>
      {step === 'upload' && (
        <div className="flex flex-col items-center justify-center p-6 sm:p-10 gap-4">
          <div className="flex gap-2 text-sm">
            <button
              type="button"
              onClick={() => {
                setUploadTab('file');
                setError('');
              }}
              className={`rounded-lg px-3.5 py-1.5 border ${uploadTab === 'file' ? 'bg-blue-600 text-white border-blue-600' : 'border-gray-300 text-gray-600 hover:bg-gray-50'}`}
            >
              上传账单文件（CSV / Excel）
            </button>
            <button
              type="button"
              onClick={() => {
                setUploadTab('paste');
                setError('');
              }}
              className={`rounded-lg px-3.5 py-1.5 border ${uploadTab === 'paste' ? 'bg-blue-600 text-white border-blue-600' : 'border-gray-300 text-gray-600 hover:bg-gray-50'}`}
            >
              粘贴 DoorDash / Amazon 订单文本
            </button>
            <button
              type="button"
              onClick={() => {
                setUploadTab('transfer');
                setError('');
              }}
              className={`rounded-lg px-3.5 py-1.5 border ${uploadTab === 'transfer' ? 'bg-blue-600 text-white border-blue-600' : 'border-gray-300 text-gray-600 hover:bg-gray-50'}`}
            >
              粘贴微信 / 支付宝
            </button>
          </div>

          {uploadTab === 'file' ? (
            <>
              <div
                className={`border-2 border-dashed rounded-xl p-10 text-center cursor-pointer transition-colors w-full max-w-md ${dragOver ? 'border-blue-500 bg-blue-50' : 'border-gray-300 hover:border-blue-400'}`}
                onClick={() => fileRef.current?.click()}
                onDragOver={(e) => {
                  e.preventDefault();
                  setDragOver(true);
                }}
                onDragLeave={() => setDragOver(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setDragOver(false);
                  const f = e.dataTransfer.files?.[0];
                  if (f) handleFile(f);
                }}
              >
                <div className="text-4xl mb-3">📄</div>
                <div className="text-gray-600">点击选择或拖入文件</div>
                <div className="text-xs text-gray-400 mt-2">CSV / Excel，支持 UTF-8 和 GBK 编码</div>
              </div>
              <div className="text-xs text-gray-500 max-w-md leading-relaxed">
                自动识别：微信支付、支付宝、Chase、Amex、BoA、Citi、Apple Card、Discover 账单及 Amazon
                订单（订单记录只用于给信用卡已有扣款补充商品名，不会重复记账）。
                其他银行第一次手动映射列后，可以保存为模板，下次自动识别。
              </div>
            </>
          ) : uploadTab === 'paste' ? (
            <div className="w-full max-w-xl flex flex-col gap-3 text-sm">
              <p className="text-xs text-gray-500">
                直接从 DoorDash / Amazon 确认邮件或历史订单页全选复制粘贴进来，纯本地解析（不发送外部服务），自动匹配信用卡扣款并补充商品明细。多笔订单可用{' '}
                <code className="bg-gray-100 px-1 rounded">---</code> 分隔。
              </p>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <label className="flex flex-col gap-1">
                  <span className="text-xs text-gray-500">付款账户</span>
                  <select
                    aria-label="粘贴订单付款账户"
                    value={pasteAccountId ?? ''}
                    onChange={(e) => setPasteAccountId(e.target.value ? Number(e.target.value) : null)}
                    className={inputCls}
                  >
                    <option value="">请选择付款账户...</option>
                    {accounts
                      .filter((a) => a.active)
                      .map((a) => (
                        <option key={a.id} value={a.id}>
                          {a.name} · {a.payer} · {a.currency}
                        </option>
                      ))}
                  </select>
                </label>
                <label className="flex flex-col gap-1">
                  <span className="text-xs text-gray-500">订单平台</span>
                  <select
                    aria-label="粘贴订单平台"
                    value={pastePlatform}
                    onChange={(e) => setPastePlatform(e.target.value as 'doordash' | 'amazon')}
                    className={inputCls}
                  >
                    <option value="doordash">DoorDash</option>
                    <option value="amazon">Amazon</option>
                  </select>
                </label>
              </div>
              <textarea
                rows={8}
                value={pasteText}
                onChange={(e) => setPasteText(e.target.value)}
                placeholder={
                  pastePlatform === 'doordash'
                    ? '例如：\nOrder from Din Tai Fung\nMarch 15, 2026\n1x Pork Xiao Long Bao $16.50\n1x String Beans $14.00\nSubtotal $30.50\nTax & Fees $5.80\nDasher Tip $5.00\nTotal $41.30'
                    : '例如：\nOrder #111-1234567-1234567\nOrder Placed: March 15, 2026\nBounty Paper Towels $24.99\nDish Soap $8.50\nGrand Total: $36.42'
                }
                className={`${inputCls} font-mono text-xs w-full`}
              />
              <div className="flex justify-end">
                <button
                  type="button"
                  onClick={handlePasteOrders}
                  disabled={!pasteText.trim() || !pasteAccountId}
                  className="bg-blue-600 hover:bg-blue-700 text-white rounded-lg px-5 py-2 text-sm font-medium disabled:opacity-50"
                >
                  解析并匹配扣款 →
                </button>
              </div>
            </div>
          ) : (
            <div className="w-full max-w-xl flex flex-col gap-3 text-sm">
              <p className="text-xs text-gray-500">
                从微信或支付宝账单详情复制文字，在本机解析，不发送到外部。一行一笔，或多行一块，多笔之间用空行或{' '}
                <code className="bg-gray-100 px-1 rounded">---</code> 隔开。
              </p>
              <label className="flex flex-col gap-1">
                <span className="text-xs text-gray-500">付款账户</span>
                <select
                  aria-label="粘贴转账付款账户"
                  value={transferAccountId ?? ''}
                  onChange={(e) => setTransferAccountId(e.target.value ? Number(e.target.value) : null)}
                  className={inputCls}
                >
                  <option value="">请选择微信或支付宝账户...</option>
                  {accounts
                    .filter((a) => a.active)
                    .map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.name} · {a.payer} · {a.currency}
                      </option>
                    ))}
                </select>
              </label>
              <textarea
                rows={8}
                value={transferText}
                onChange={(e) => setTransferText(e.target.value)}
                placeholder={'例如：\n2026-03-15 微信 -128.00 买菜\n昨天 支付宝 45.5 打车\n\n转账-转给Yiqing\n-200.00\n2026年3月15日\n转账备注：房租'}
                className={`${inputCls} font-mono text-xs w-full`}
              />
              <div className="flex justify-end">
                <button
                  type="button"
                  onClick={handleTransferPaste}
                  disabled={loading || !transferText.trim() || !transferAccountId}
                  className="bg-blue-600 hover:bg-blue-700 text-white rounded-lg px-5 py-2 text-sm font-medium disabled:opacity-50"
                >
                  {loading ? '解析中...' : '解析并预览 →'}
                </button>
              </div>
            </div>
          )}

          {error && <div className="text-red-500 text-sm">{error}</div>}
          <input
            ref={fileRef}
            type="file"
            accept=".csv,.xlsx,.xls,text/csv"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) handleFile(f);
              e.target.value = '';
            }}
          />
        </div>
      )}

      {step === 'map' && (
        <div className="flex flex-col">
          <div className="px-4 sm:px-6 py-4 flex flex-col gap-4">
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <span className="text-gray-500 truncate max-w-[200px]" title={fileName}>
                {fileName}
              </span>
              {detected ? (
                <span className="text-green-700 bg-green-50 border border-green-200 rounded-full px-2 py-0.5 text-xs">
                  已识别：{detected}
                </span>
              ) : (
                <span className="text-amber-700 bg-amber-50 border border-amber-200 rounded-full px-2 py-0.5 text-xs">
                  未识别格式，请映射列
                </span>
              )}
              <span className="flex-1" />
              <label className="flex items-center gap-1">
                <span className="text-gray-500">模板</span>
                <select
                  value={preset.name}
                  onChange={(e) => choosePreset(e.target.value)}
                  className={inputCls}
                >
                  <option value="">（自定义）</option>
                  {presets.map((p) => (
                    <option key={p.name} value={p.name}>
                      {p.name}
                      {p.builtin ? '' : ' ★'}
                    </option>
                  ))}
                </select>
              </label>
              <label className="flex items-center gap-1">
                <span className="text-gray-500">表头在第</span>
                <input
                  type="number"
                  min={1}
                  max={grid.length}
                  value={headerRow + 1}
                  onChange={(e) =>
                    setHeaderRow(Math.max(0, Math.min(grid.length - 1, Number(e.target.value) - 1)))
                  }
                  className={`${inputCls} w-16`}
                />
                <span className="text-gray-500">行</span>
              </label>
            </div>

          <div className="flex gap-2 text-sm">
              {(['import', 'enrich'] as const).map((m) => (
                <button
                  key={m}
                  onClick={() =>
                    setPreset((p) => ({
                      ...p,
                      mode: m,
                      enrichPrefix: m === 'enrich' ? (p.enrichPrefix ?? '') : p.enrichPrefix,
                    }))
                  }
                  className={`rounded-lg px-3 py-1.5 border ${preset.mode === m ? 'bg-blue-600 text-white border-blue-600' : 'border-gray-300 text-gray-600'}`}
                >
                  {m === 'import' ? '导入为新账单' : '只补充已有记录的描述'}
                </button>
              ))}
            </div>
            {preset.mode === 'enrich' && (
              <div className="text-xs text-gray-500 bg-gray-50 rounded-lg p-3">
                适用于 Amazon / DoorDash 等：这些消费已经在信用卡账单里了，这里按「金额 + 日期（下单后 -3~+14
                天）」找到对应扣款，把描述换成具体商品名，原描述保存到备注。指定「订单号」列可把同一订单的多个商品合并匹配。
              </div>
            )}

            <label className="flex flex-col gap-1 text-sm">
              <span className="text-gray-600">付款账户（确定所属人、币种；模板只负责文件格式）</span>
              <select
                aria-label="导入账户"
                value={preset.defaults.account_id ?? ''}
                onChange={(e) => {
                  const a = accounts.find((a) => a.id === Number(e.target.value));
                  setDefaults({
                    account_id: a?.id ?? null,
                    payer: a?.payer ?? '',
                    currency: a?.currency ?? preset.defaults.currency,
                    ...(preset.mode === 'import' && a ? { source: a.channel } : {}),
                  });
                }}
                className={inputCls}
              >
                <option value="">请选择账户；没有账户请先到设置添加</option>
                {accounts
                  .filter((a) => a.active)
                  .map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name} · {a.payer} · {a.currency}
                    </option>
                  ))}
              </select>
            </label>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-sm">
              {preset.mode === 'import' && (
                <label className="flex flex-col gap-1">
                  <span className="text-xs text-gray-500">付款人（整份文件）</span>
                  <select
                    value={preset.defaults.payer ?? ''}
                    onChange={(e) => setDefaults({ payer: e.target.value as Payer | '' })}
                    className={`${inputCls} ${!preset.defaults.payer && !preset.columns.payer ? 'border-red-300' : ''}`}
                  >
                    <option value="">请选择...</option>
                    {PAYERS.map((p) => (
                      <option key={p}>{p}</option>
                    ))}
                  </select>
                </label>
              )}
              <label className="flex flex-col gap-1">
                <span className="text-xs text-gray-500">默认币种</span>
                <select
                  value={preset.defaults.currency}
                  onChange={(e) => setDefaults({ currency: e.target.value as Currency })}
                  className={inputCls}
                >
                  {CURRENCIES.map((c) => (
                    <option key={c}>{c}</option>
                  ))}
                </select>
              </label>
              <label className="flex flex-col gap-1">
                <span className="text-xs text-gray-500">
                  {preset.mode === 'enrich' ? '订单平台' : '支付渠道'}
                </span>
                {preset.mode === 'enrich' ? (
                  <select
                    aria-label="订单平台"
                    value={preset.defaults.source}
                    onChange={(e) => setDefaults({ source: e.target.value })}
                    className={inputCls}
                  >
                    <option value="">请选择平台</option>
                    <option value="amazon">Amazon</option>
                    <option value="doordash">DoorDash</option>
                  </select>
                ) : (
                  <input
                    list="import-sources"
                    value={preset.defaults.source}
                    onChange={(e) => setDefaults({ source: e.target.value })}
                    className={inputCls}
                    placeholder="如 bank:Amex"
                  />
                )}
                <datalist id="import-sources">
                  {SOURCES.map((s) => (
                    <option key={s.value} value={s.value}>
                      {s.label}
                    </option>
                  ))}
                </datalist>
              </label>
              <label className="flex flex-col gap-1">
                <span className="text-xs text-gray-500">日期格式</span>
                <select
                  value={preset.dateFormat}
                  onChange={(e) =>
                    setPreset({ ...preset, dateFormat: e.target.value as ImportPreset['dateFormat'] })
                  }
                  className={inputCls}
                >
                  <option value="auto">自动</option>
                  <option value="YMD">年-月-日</option>
                  <option value="MDY">月/日/年（美国）</option>
                  <option value="DMY">日/月/年</option>
                </select>
              </label>
              {!preset.columns.direction && !preset.columns.debit && !preset.columns.credit && (
                <label className="flex flex-col gap-1 col-span-2">
                  <span className="text-xs text-gray-500">金额正负</span>
                  <select
                    value={preset.amountSign}
                    onChange={(e) =>
                      setPreset({ ...preset, amountSign: e.target.value as ImportPreset['amountSign'] })
                    }
                    className={inputCls}
                  >
                    <option value="expense_positive">消费为正数（退款为负）</option>
                    <option value="expense_negative">消费为负数（如 Chase、BoA）</option>
                  </select>
                </label>
              )}
              {preset.mode === 'import' && (
                <>
                  <label className="flex flex-col gap-1">
                    <span className="text-xs text-gray-500">默认类别</span>
                    <select
                      value={preset.defaults.category ?? ''}
                      onChange={(e) => setDefaults({ category: e.target.value })}
                      className={inputCls}
                    >
                      <option value="">按描述自动猜</option>
                      {categories.map((c) => (
                        <option key={c.name}>{c.name}</option>
                      ))}
                    </select>
                  </label>
                  <label className="flex flex-col gap-1">
                    <span className="text-xs text-gray-500">默认对方承担比例</span>
                    <input
                      type="number"
                      step="0.01"
                      min="0"
                      value={preset.defaults.coefficient ?? 1}
                      onChange={(e) => setDefaults({ coefficient: parseFloat(e.target.value) })}
                      className={inputCls}
                    />
                  </label>
                </>
              )}
              {preset.mode === 'enrich' && (
                <label className="flex flex-col gap-1">
                  <span className="text-xs text-gray-500">描述前缀</span>
                  <input
                    value={preset.enrichPrefix ?? ''}
                    onChange={(e) => setPreset({ ...preset, enrichPrefix: e.target.value })}
                    className={inputCls}
                    placeholder="如 DoorDash: "
                  />
                </label>
              )}
              <label className="flex flex-col gap-1 col-span-2 sm:col-span-4">
                <span className="text-xs text-gray-500">
                  跳过关键词（逗号分隔，匹配的行默认不导入，如信用卡还款）
                </span>
                <input
                  value={preset.skipKeywords.join(', ')}
                  onChange={(e) =>
                    setPreset({ ...preset, skipKeywords: e.target.value.split(/[,，]/).map((s) => s.trim()) })
                  }
                  className={inputCls}
                />
              </label>
            </div>

            <div>
              <div className="text-xs text-gray-500 mb-2">
                为每一列指定用途（款项可以选多列，会用 · 连起来）
              </div>
              <div className="overflow-x-auto border border-gray-200 rounded-xl">
                <table className="min-w-full text-xs">
                  <thead>
                    <tr className="bg-gray-50">
                      <th className="px-2 py-2 text-left text-gray-500 font-medium">列</th>
                      <th className="px-2 py-2 text-left text-gray-500 font-medium">用途</th>
                      <th className="px-2 py-2 text-left text-gray-500 font-medium">示例</th>
                    </tr>
                  </thead>
                  <tbody>
                    {headers.map((h, ci) => {
                      const role = roleOfColumn(h, preset);
                      return (
                        <tr key={ci} className="border-t border-gray-100">
                          <td
                            className={`px-2 py-1.5 whitespace-nowrap font-medium ${role ? 'text-blue-700' : 'text-gray-500'}`}
                          >
                            {h}
                          </td>
                          <td className="px-2 py-1.5">
                            <select
                              value={role}
                              onChange={(e) =>
                                setPreset(setColumnRole(preset, h, e.target.value as ColumnRole | ''))
                              }
                              className={`${inputCls} text-xs py-1`}
                            >
                              {ROLES.map((r) => (
                                <option key={r} value={r}>
                                  {ROLE_LABELS[r]}
                                </option>
                              ))}
                            </select>
                          </td>
                          <td className="px-2 py-1.5 text-gray-500 max-w-[320px] truncate">
                            {samples
                              .map((s) => s[ci])
                              .filter(Boolean)
                              .join('  |  ')}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2 text-sm">
              <input
                value={saveName}
                onChange={(e) => setSaveName(e.target.value)}
                placeholder="模板名称，如 Amex 信用卡"
                className={`${inputCls} w-56`}
              />
              <button
                onClick={savePreset}
                disabled={!saveName.trim()}
                className="border border-gray-300 rounded-lg px-3 py-1.5 text-gray-600 hover:bg-gray-50 disabled:opacity-40"
              >
                保存为模板
              </button>
              <span className="text-xs text-gray-400">下次导入同样格式的文件会自动套用</span>
            </div>
          </div>

          {error && <div className="px-6 py-2 text-red-500 text-sm">{error}</div>}
          <div className="flex items-center justify-between px-4 sm:px-6 py-4 border-t sticky bottom-0 bg-white">
            <button
              onClick={() => {
                setStep('upload');
                setGrid([]);
                setError('');
              }}
              className="text-gray-500 hover:text-gray-700 text-sm"
            >
              重新上传
            </button>
            <button
              onClick={goNext}
              disabled={loading}
              className="bg-blue-600 hover:bg-blue-700 text-white rounded-lg px-6 py-2 text-sm font-medium disabled:opacity-50"
            >
              {loading ? '处理中...' : '下一步 →'}
            </button>
          </div>
        </div>
      )}

      {step === 'preview' && (
        <div className="flex flex-col">
          <div className="px-4 sm:px-6 py-4 flex flex-col gap-3">
            <div className="flex flex-wrap gap-2 text-xs">
              <span className="rounded-full bg-green-50 border border-green-200 text-green-700 px-2 py-0.5">
                将导入 {included.length}
              </span>
              <span className="rounded-full bg-gray-50 border border-gray-200 text-gray-600 px-2 py-0.5">
                收入/退款 {rows.filter((r) => r.kind === 'income' || r.kind === 'refund').length}
              </span>
              <span className="rounded-full bg-gray-50 border border-gray-200 text-gray-600 px-2 py-0.5">
                跳过 {rows.filter((r) => r.kind === 'skip').length}
              </span>
              <span className="rounded-full bg-red-50 border border-red-200 text-red-600 px-2 py-0.5">
                重复 {rows.filter((r) => r.dup === 'exact').length}
              </span>
              <span className="rounded-full bg-amber-50 border border-amber-200 text-amber-700 px-2 py-0.5">
                疑似重复 {rows.filter((r) => r.dup === 'similar').length}
              </span>
              <span className="rounded-full bg-gray-50 border border-gray-200 text-gray-400 px-2 py-0.5">
                无效 {rows.filter((r) => r.kind === 'invalid').length}
              </span>
            </div>
            <div className="flex flex-wrap gap-3 text-sm text-gray-700">
              {Object.entries(totals).map(([k, v]) => {
                const [p, c] = k.split('|');
                return (
                  <span key={k}>
                    {p}: <b className="font-mono">{fmtMoney(v, c as Currency)}</b>
                  </span>
                );
              })}
            </div>
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <button
                onClick={() =>
                  setRows((rs) => rs.map((r) => ({ ...r, include: r.dup === 'similar' ? false : r.include })))
                }
                className="border border-gray-300 rounded-lg px-3 py-1 text-gray-600 hover:bg-gray-50"
              >
                取消勾选疑似重复
              </button>
              <button
                onClick={() =>
                  setRows((rs) => rs.map((r) => ({ ...r, include: r.kind === 'refund' ? true : r.include })))
                }
                className="border border-gray-300 rounded-lg px-3 py-1 text-gray-600 hover:bg-gray-50"
              >
                勾选已识别退款（收入需单独选择）
              </button>
              <span className="flex items-center gap-1">
                已勾选的改为
                <select
                  value={bulkPayer}
                  onChange={(e) => setBulkPayer(e.target.value as Payer | '')}
                  className={`${inputCls} py-1`}
                >
                  <option value="">付款人...</option>
                  {PAYERS.map((p) => (
                    <option key={p}>{p}</option>
                  ))}
                </select>
                <button
                  onClick={() =>
                    bulkPayer && setRows((rs) => rs.map((r) => (r.include ? { ...r, payer: bulkPayer } : r)))
                  }
                  className="text-blue-600 hover:underline"
                >
                  应用
                </button>
              </span>
            </div>

            <div className="overflow-x-auto rounded-xl border border-gray-200">
              <table className="min-w-full text-xs">
                <thead>
                  <tr className="bg-gray-50 text-gray-500">
                    <th className="px-2 py-2">
                      <input
                        type="checkbox"
                        checked={rows.length > 0 && rows.every((r) => r.include || r.kind === 'invalid')}
                        onChange={(e) =>
                          setRows((rs) =>
                            rs.map((r) => ({
                              ...r,
                              include:
                                r.kind === 'invalid' ||
                                r.dup === 'exact' ||
                                r.kind === 'skip' ||
                                r.kind === 'income'
                                  ? false
                                  : e.target.checked,
                            }))
                          )
                        }
                        aria-label="全选"
                      />
                    </th>
                    <th className="px-2 py-2 text-left font-medium">日期</th>
                    <th className="px-2 py-2 text-left font-medium">付款人</th>
                    <th className="px-2 py-2 text-right font-medium">金额</th>
                    <th className="px-2 py-2 text-left font-medium">款项</th>
                    <th className="px-2 py-2 text-left font-medium">类别</th>
                    <th className="px-2 py-2 text-right font-medium">对方承担比例</th>
                    <th className="px-2 py-2 text-left font-medium">状态</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r, i) => (
                    <tr
                      key={i}
                      className={`border-t border-gray-100 ${!r.include ? 'opacity-50' : ''} ${r.dup === 'exact' ? 'bg-red-50' : r.dup === 'similar' ? 'bg-amber-50' : ''}`}
                    >
                      <td className="px-2 py-1 text-center">
                        <input
                          type="checkbox"
                          checked={r.include}
                          disabled={r.kind === 'invalid'}
                          onChange={(e) => updateRow(i, { include: e.target.checked })}
                          aria-label={`导入第 ${i + 1} 行`}
                        />
                      </td>
                      <td className="px-2 py-1 whitespace-nowrap text-gray-500">{r.date ?? r.month}</td>
                      <td className="px-2 py-1">
                        <select
                          value={r.payer}
                          onChange={(e) => updateRow(i, { payer: e.target.value as Payer })}
                          className={`border rounded px-1 py-0.5 bg-white ${!r.payer && r.include ? 'border-red-400' : 'border-gray-200'}`}
                        >
                          <option value="">?</option>
                          {PAYERS.map((p) => (
                            <option key={p}>{p}</option>
                          ))}
                        </select>
                      </td>
                      <td
                        className={`px-2 py-1 text-right font-mono whitespace-nowrap ${r.amount < 0 ? 'text-green-700' : ''}`}
                      >
                        {r.kind === 'invalid' ? '—' : fmtMoney(r.amount, r.currency)}
                      </td>
                      <td className="px-2 py-1 min-w-[200px]">
                        <input
                          value={r.description}
                          onChange={(e) => updateRow(i, { description: e.target.value })}
                          className="w-full border border-transparent hover:border-gray-200 focus:border-blue-400 rounded px-1 py-0.5 bg-transparent outline-none"
                        />
                        <div className="flex gap-1 mt-1">
                          <select
                            aria-label={`第 ${i + 1} 行交易类型`}
                            value={
                              r.kind === 'refund' ? 'refund' : r.kind === 'income' ? 'income' : 'expense'
                            }
                            onChange={(e) => {
                              const kind = e.target.value as 'expense' | 'refund' | 'income';
                              updateRow(i, {
                                kind,
                                amount: kind === 'expense' ? Math.abs(r.amount) : -Math.abs(r.amount),
                              });
                            }}
                            className="border rounded text-xs"
                          >
                            <option value="expense">消费</option>
                            <option value="refund">退款</option>
                            <option value="income">收入（不分摊）</option>
                          </select>
                          {r.kind === 'refund' && (
                            <select
                              aria-label="退款原消费"
                              value={
                                r.refund_of_key
                                  ? `batch:${r.refund_of_key}`
                                  : r.refund_of
                                    ? `id:${r.refund_of}`
                                    : ''
                              }
                              onChange={(e) => {
                                const v = e.target.value;
                                if (!v) {
                                  updateRow(i, { refund_of: undefined, refund_of_key: undefined });
                                } else if (v.startsWith('batch:')) {
                                  const bKey = v.slice(6);
                                  const b = rows.find((x) => x.key === bKey);
                                  updateRow(i, {
                                    refund_of: undefined,
                                    refund_of_key: bKey,
                                    coefficient: b?.coefficient ?? r.coefficient,
                                    category: b?.category ?? r.category,
                                  });
                                } else if (v.startsWith('id:')) {
                                  const o = originals.find((o) => o.id === Number(v.slice(3)));
                                  updateRow(i, {
                                    refund_of: o?.id,
                                    refund_of_key: undefined,
                                    coefficient: o?.coefficient ?? r.coefficient,
                                    category: o?.category ?? r.category,
                                  });
                                }
                              }}
                              className="border rounded text-xs max-w-52"
                            >
                              <option value="">关联原消费（自动沿用分摊）</option>
                              {rows.some(
                                (b) => b.kind === 'expense' && b.include && b.payer === r.payer && b.currency === r.currency
                              ) && (
                                <optgroup label="本次导入中的消费">
                                  {rows
                                    .filter(
                                      (b) =>
                                        b.kind === 'expense' &&
                                        b.include &&
                                        b.payer === r.payer &&
                                        b.currency === r.currency
                                    )
                                    .map((b) => (
                                      <option key={b.key} value={`batch:${b.key}`}>
                                        [本批] {b.date ?? b.month} {b.description} {b.amount}
                                      </option>
                                    ))}
                                </optgroup>
                              )}
                              {originals.some((o) => o.payer === r.payer && o.currency === r.currency) && (
                                <optgroup label="已有消费">
                                  {originals
                                    .filter((o) => o.payer === r.payer && o.currency === r.currency)
                                    .map((o) => (
                                      <option key={o.id} value={`id:${o.id}`}>
                                        {o.expense_month} {o.description} {o.amount}
                                      </option>
                                    ))}
                                </optgroup>
                              )}
                            </select>
                          )}
                        </div>
                      </td>
                      <td className="px-2 py-1">
                        <select
                          value={r.category}
                          onChange={(e) => updateRow(i, { category: e.target.value })}
                          className="border border-gray-200 rounded px-1 py-0.5 bg-white"
                        >
                          <option value="">—</option>
                          {categories.map((c) => (
                            <option key={c.name}>{c.name}</option>
                          ))}
                          {r.category && !categories.some((c) => c.name === r.category) && (
                            <option>{r.category}</option>
                          )}
                        </select>
                      </td>
                      <td className="px-2 py-1 text-right">
                        <input
                          type="number"
                          step="0.01"
                          min="0"
                          value={r.coefficient}
                          onChange={(e) => updateRow(i, { coefficient: parseFloat(e.target.value) || 0 })}
                          className="w-14 border border-gray-200 rounded px-1 py-0.5 text-right"
                        />
                      </td>
                      <td className="px-2 py-1 text-gray-500 max-w-[220px]">
                        <span title={r.dupInfo || r.reason}>{r.dupInfo || r.reason}</span>
                        {r.dup && (
                          <div className="flex flex-col gap-1 mt-1">
                            <select
                              aria-label={`第 ${i + 1} 行重复处理`}
                              value={r.resolution}
                              onChange={(e) => {
                                const resolution = e.target.value as PreviewRow['resolution'];
                                updateRow(i, {
                                  resolution,
                                  include: resolution !== 'skip',
                                  link_id: resolution === 'link' ? r.candidates[0]?.id : undefined,
                                });
                              }}
                              className="border rounded bg-white text-xs"
                            >
                              <option value="unresolved">请选择处理方式</option>
                              <option value="skip">跳过本次记录</option>
                              {r.candidates.length > 0 && <option value="link">关联已有记录</option>}
                              <option value="both">确认是不同交易，保留两笔</option>
                            </select>
                            {r.resolution === 'link' && (
                              <select
                                aria-label="选择关联记录"
                                className="border rounded bg-white max-w-48"
                                value={r.link_id ?? ''}
                                onChange={(e) => updateRow(i, { link_id: Number(e.target.value) })}
                              >
                                {r.candidates.map((c) => (
                                  <option key={c.id} value={c.id}>
                                    {c.expense_date ?? c.expense_month} {c.description}（{c.payer}）
                                  </option>
                                ))}
                              </select>
                            )}
                          </div>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          {error && <div className="px-6 py-2 text-red-500 text-sm">{error}</div>}
          <div className="flex items-center justify-between px-4 sm:px-6 py-4 border-t sticky bottom-0 bg-white">
            <button
              onClick={() => setStep(previewBack)}
              className="text-gray-500 hover:text-gray-700 text-sm"
            >
              ← 返回修改
            </button>
            <button
              onClick={saveImport}
              disabled={loading || included.length === 0}
              className="bg-green-600 hover:bg-green-700 text-white rounded-lg px-6 py-2 text-sm font-medium disabled:opacity-50"
            >
              {loading ? '保存中...' : `确认导入 ${included.length} 条`}
            </button>
          </div>
        </div>
      )}

      {step === 'reconcile' && reconcile && (
        <div className="p-4 sm:p-6 flex flex-col gap-4">
          <AccountReconcile accountId={reconcile.accountId} initialFrom={reconcile.from} initialTo={reconcile.to} />
          <div className="flex justify-end">
            <button onClick={onClose} className="bg-blue-600 text-white rounded-lg px-4 py-2 text-sm">
              完成
            </button>
          </div>
        </div>
      )}

      {step === 'enrich' && orderRequest && (
        <OrderReview
          request={orderRequest}
          categories={categories}
          onDone={(message) => {
            onImported(message);
            onClose();
          }}
          onBack={() => setStep(pasteBackToUpload ? 'upload' : 'map')}
        />
      )}
    </Modal>
  );
}
