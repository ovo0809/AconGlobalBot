import { expect, test } from '@playwright/test';
import { writeFile } from 'node:fs/promises';
import { INTERVIEW_QUESTIONS } from '../../lib/interview';
import type { Bootstrap } from '../../lib/domain';

test('长期护理合成访谈保留同轮答案，未知安排不变成已有保障，报告与 PDF 可取回', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 1024 });
  await page.goto('/');
  await page.getByLabel('工作邮箱').fill('advisor1@aeconn.example');
  await page.getByLabel('密码').fill('AeconnDemo!2026');
  await page.getByRole('button', { name: '登录工作台' }).click();
  await expect(page.getByRole('button', { name: '新建客户' })).toBeVisible();

  const clientName = '长期护理访谈验证（合成）';
  const caseId = await page.evaluate(async name => {
    const { csrf } = await fetch('/api/bootstrap').then(r => r.json());
    const response = await fetch('/api/action', {
      method: 'POST', headers: { 'x-csrf-token': csrf, 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'createClient', name, birthday: '1980-01-01', gender: '男性',
        phone: '+1 555 123 4567', email: 'qa-ltc@example.invalid', maritalStatus: '已婚', state: 'CA', language: '中文' }),
    });
    if (!response.ok) throw new Error('Synthetic case setup failed');
    return (await response.json()).caseId as string;
  }, clientName);
  await page.reload();
  await expect(page.getByRole('heading', { name: clientName })).toBeVisible();
  await page.getByRole('button', { name: '开始客户访谈' }).click();
  await page.getByRole('button', { name: /长期护理/ }).click();
  const replies = page.locator('.chat-stream .bubble-row.assistant p');
  await expect(replies.first()).toHaveText(INTERVIEW_QUESTIONS.goal);
  await expect(page.locator('.report-view, .case-sidebar')).toHaveCount(0);
  const answers = [
    '我想准备长期护理保障。明年开始。预算500美元每月。如果以后需要照护，我希望回国养老。',
    '照护安排还不知道。',
    '预算不方便透露。',
  ];
  for (const [index, answer] of answers.entries()) {
    await page.getByLabel('文字回答').fill(answer);
    await page.getByRole('button', { name: '发送', exact: true }).click();
    await expect(replies).toHaveCount(index + 2);
    const reply = await replies.last().innerText();
    expect(reply).not.toContain(INTERVIEW_QUESTIONS.budget);
    expect(reply).not.toContain(INTERVIEW_QUESTIONS.goal);
    if (index > 0) expect(reply).not.toContain(INTERVIEW_QUESTIONS.existing_ltc);
    expect((reply.match(/[?？]/g) ?? []).length).toBeLessThanOrEqual(1);
  }
  // Use a tall viewport for the transcript so the fixed input panel cannot cover replies.
  await page.setViewportSize({ width: 600, height: 2100 });
  await expect(page.locator('.chat-stream')).toBeInViewport({ ratio: 0.99 });
  await page.locator('.chat-stream').screenshot({ path: testInfo.outputPath('conversation.png') });
  await page.setViewportSize({ width: 1440, height: 1024 });
  await page.getByRole('button', { name: '结束对话' }).click();
  await expect(page.getByRole('heading', { name: clientName })).toBeVisible({ timeout: 30_000 });
  const reportTab = page.getByRole('button', { name: /内部报告 v1/ });
  await expect(reportTab).toBeVisible({ timeout: 30_000 });
  await reportTab.click();
  const data: Bootstrap = await (await page.request.get('/api/bootstrap')).json();
  expect(data.activeCase?.id).toBe(caseId);
  const fact = (key: string) => data.facts.find(f => f.key === key);
  expect(fact('existing_ltc')).toMatchObject({ factStatus: 'unknown', value: null });
  expect(fact('budget')).toMatchObject({ value: 500, currency: 'USD', period: 'month' });
  for (const key of ['budget', 'care', 'horizon', 'existing_ltc']) {
    const source = data.messages.find(m => m.role === 'user' && m.text === answers[key === 'existing_ltc' ? 1 : 0]);
    expect(source).toBeDefined();
    expect(fact(key)?.sourceMessageIds).toContain(source!.id);
  }
  const saved = await page.request.get(`/api/report?caseId=${caseId}&version=1`);
  expect(saved.ok()).toBeTruthy();
  const report = await saved.json();
  for (const term of ['明年', '回国养老', '500']) {
    expect(report.fullText).toContain(term);
    await expect(page.locator('.report-view')).toContainText(term);
  }
  expect(report.fullText).not.toContain('已陈述存在照护安排');
  const pdf = await page.request.get(report.pdfUrl);
  expect(pdf.ok()).toBeTruthy();
  expect(pdf.headers()['content-type']).toContain('application/pdf');
  const bytes = await pdf.body();
  expect(bytes.subarray(0, 5).toString()).toBe('%PDF-');
  await writeFile(testInfo.outputPath('ltc-synthetic.pdf'), bytes);
  await page.getByRole('button', { name: '关闭提示', exact: true }).click();
  await page.locator('.report-sections details').first().screenshot({ path: testInfo.outputPath('report.png') });
});
