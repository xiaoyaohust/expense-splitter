import { test, expect } from '@playwright/test';
import type { APIRequestContext } from '@playwright/test';
async function account(request: APIRequestContext, name: string, currency = 'CNY') {
  const r = await request.post('/api/accounts', { data: { name, payer: 'Yao', currency, channel: 'bank' } });
  expect(r.ok()).toBeTruthy();
  return (await r.json()).id as number;
}
async function expense(
  request: APIRequestContext,
  account_id: number,
  month: string,
  patch: Record<string, unknown> = {}
) {
  const r = await request.post('/api/expenses', {
    data: {
      payer: 'Yao',
      account_id,
      amount: 100,
      currency: 'CNY',
      description: '浏览器测试消费',
      coefficient: 0.5,
      expense_month: month,
      expense_date: `${month}-10`,
      ...patch,
    },
  });
  expect(r.ok(), await r.text()).toBeTruthy();
  return r.json();
}
test('create an account, quickly enter a purchase, split it and show the original', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: '⚙ 设置' }).click();
  const settings = page.getByRole('dialog', { name: '设置', exact: true });
  await settings.getByLabel('账户名称').fill('UI 微信账户');
  await settings.getByLabel('支付渠道').selectOption('wechat');
  await settings.getByRole('button', { name: '添加账户', exact: true }).click();
  await expect(settings.getByText('UI 微信账户 · Yao · CNY · wechat')).toBeVisible();
  await settings.getByRole('button', { name: '关闭', exact: true }).click();
  await page.locator('input[type=month]').first().fill('2025-08');
  await page.getByRole('button', { name: '+ 手动添加' }).click();
  await page.getByLabel('付款账户', { exact: true }).selectOption({ label: 'UI 微信账户 · Yao · CNY' });
  await page
    .getByPlaceholder('快速录入：Yiqing 128 买菜 微信 / $23.5 doordash 昨天 / yao 45 打车 x0.5')
    .fill('Yao 128 买菜 微信 x0.5');
  await page.getByRole('button', { name: '解析', exact: true }).click();
  await page.getByRole('button', { name: '+ 添加', exact: true }).click();
  await expect(page.getByRole('row').filter({ hasText: '买菜' })).toHaveCount(1);
  await expect(page.getByRole('button', { name: '解析', exact: true })).toBeVisible();
  await expect(page.getByText('Yao 实际付款（扣除退款）')).toBeVisible();
  await page.getByRole('button', { name: '拆分', exact: true }).click();
  const split = page.getByRole('dialog', { name: '拆分账单', exact: true });
  await expect(split.getByLabel('实际付款人').first()).toBeDisabled();
  await split.getByRole('button', { name: '拆成 2 笔' }).click();
  await expect(page.getByRole('button', { name: /拆分原单/ })).toHaveCount(2);
  await page
    .getByRole('button', { name: /拆分原单/ })
    .first()
    .click();
  const original = page.getByRole('dialog', { name: '拆分原单与明细' });
  await expect(original.getByText(/原单 #/)).toContainText('¥128.00');
  await expect(original.getByRole('button', { name: '撤销拆分，恢复原单' })).toBeVisible();
  page.on('dialog', (d) => d.accept());
  await original.getByRole('button', { name: '撤销拆分，恢复原单' }).click();
  await expect(page.getByRole('button', { name: /拆分原单/ })).toHaveCount(0);
  await page.getByRole('button', { name: '⚙ 设置' }).click();
  await page.getByRole('button', { name: '操作与撤销' }).click();
  await expect(
    page.getByRole('dialog', { name: '设置', exact: true }).getByText('拆分账单 · 已撤销', { exact: true })
  ).toBeVisible();
});
test('CSV upload offers actionable duplicate linking and preserves hand-entered sharing', async ({
  page,
  request,
}) => {
  const a = await account(request, 'UI Chase', 'USD');
  const manual = await expense(request, a, '2025-09', {
    currency: 'USD',
    amount: 35,
    description: '手工写的晚餐',
    coefficient: 0.3,
  });
  await page.goto('/');
  await page.locator('input[type=month]').first().fill('2025-09');
  await page.getByRole('button', { name: '导入账单', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.locator('input[type=file]').setInputFiles({
    name: 'chase.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(
      'Transaction Date,Post Date,Description,Amount\n09/10/2025,09/11/2025,DOORDASH DINNER,-35\n'
    ),
  });
  await dialog.getByLabel('导入账户').selectOption(String(a));
  await dialog.getByRole('button', { name: '下一步 →' }).click();
  await expect(dialog.getByText('疑似重复 1', { exact: true })).toBeVisible();
  await dialog.getByLabel('第 1 行重复处理').selectOption('link');
  await dialog.getByRole('button', { name: '确认导入 1 条' }).click();
  // Import now ends on the statement-period reconciliation step.
  await expect(dialog.getByText('账单消费笔数')).toBeVisible();
  await dialog.getByRole('button', { name: '完成', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  const r = await request.get('/api/expenses?month=2025-09');
  const rows = await r.json();
  expect(rows).toHaveLength(1);
  expect(rows[0].id).toBe(manual.id);
  expect(rows[0].description).toBe('手工写的晚餐');
  expect(rows[0].coefficient).toBe(0.3);
});
test('closing disables edits, reopening previews balances, backup restoration has a preview', async ({
  page,
  request,
}) => {
  const a = await account(request, 'UI 关账账户');
  await expense(request, a, '2025-10');
  await page.goto('/');
  await page.locator('input[type=month]').first().fill('2025-10');
  page.on('dialog', (dialog) => dialog.accept());
  await page.getByRole('button', { name: '确认本月账单并关账' }).click();
  await expect(page.getByText(/2025-10 已关账/)).toBeVisible();
  await expect(page.getByRole('button', { name: '编辑', exact: true })).toBeDisabled();
  await expect(page.getByRole('button', { name: '+ 手动添加' })).toBeDisabled();
  await page.getByRole('button', { name: '预览变化并重新打开' }).click();
  await expect(page.getByRole('button', { name: '确认本月账单并关账' })).toBeVisible();
  await page.getByRole('button', { name: '⚙ 设置' }).click();
  await page.getByRole('button', { name: '备份恢复', exact: true }).click();
  const backup = await request.get('/api/backup');
  await page
    .getByLabel('选择账本备份')
    .setInputFiles({ name: 'test.db', mimeType: 'application/vnd.sqlite3', buffer: await backup.body() });
  await expect(page.getByRole('button', { name: '确认恢复', exact: true })).toBeVisible();
  await expect(page.getByText(/将恢复 \d+ 笔账单/)).toBeVisible();
  await page.getByRole('button', { name: '确认恢复', exact: true }).click();
  await expect(page.getByRole('button', { name: '确认恢复', exact: true })).toHaveCount(0);
  await expect(page.getByRole('link', { name: /before-restore-/ })).toBeVisible();
});
test('pending orders can be retried and matched without replacing their bank source', async ({
  page,
  request,
}) => {
  const a = await account(request, 'UI 订单账户', 'USD');
  const group = {
    key: 'ui-order',
    date: '2025-11-10',
    month: '2025-11',
    amount: 22,
    itemAmounts: [22],
    currency: 'USD',
    description: 'UI 商品',
  };
  const staged = await request.post('/api/expenses/enrich', {
    data: { action: 'apply', account_id: a, platform: 'amazon', groups: [group], updates: [] },
  });
  expect(staged.ok()).toBeTruthy();
  await expense(request, a, '2025-11', {
    currency: 'USD',
    amount: 22,
    description: 'AMZN MKTP UI',
    source: 'bank',
  });
  await page.goto('/');
  await page.getByRole('button', { name: '⚙ 设置' }).click();
  await page.getByRole('button', { name: /待匹配订单/ }).click();
  await page.getByRole('button', { name: '重试匹配', exact: true }).click();
  const review = page.getByRole('dialog', { name: '重试匹配订单' });
  await expect(review.getByRole('checkbox')).toBeChecked();
  await review.getByRole('button', { name: '确认补充并保存待匹配订单' }).click();
  await expect(page.getByRole('button', { name: '重试匹配', exact: true })).toHaveCount(0);
  const rows = await (await request.get('/api/expenses?month=2025-11')).json();
  expect(rows[0].source).toBe('bank');
  expect(rows[0].platform).toBe('amazon');
  expect(rows[0].original_description).toBe('AMZN MKTP UI');
});
test('phone layout keeps controls inside the viewport', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await page.getByRole('button', { name: '+ 手动添加' }).click();
  await expect(page.getByRole('button', { name: '解析', exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBeTruthy();
  await page.getByRole('button', { name: '⚙ 设置' }).click();
  await expect(page.getByRole('dialog', { name: '设置', exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBeTruthy();
});
