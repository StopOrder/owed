import test from 'node:test';
import assert from 'node:assert/strict';
import * as C from '../src/calc.js';
import { SAMPLES } from '../src/samples.js';

test('money: symbols, k, words; bare numbers are not money', () => {
  assert.deepEqual(C.parseMoneyAll('ok $1,500 then'), [{ amount: 1500, currency: 'USD' }]);
  assert.deepEqual(C.parseMoneyAll('1.5k USD'), [{ amount: 1500, currency: 'USD' }]);
  assert.deepEqual(C.parseMoneyAll('€900 flat'), [{ amount: 900, currency: 'EUR' }]);
  assert.deepEqual(C.parseMoneyAll('2 rounds, 14 days'), []);
  assert.equal(C.money(1500), '$1,500');
  assert.equal(C.money(33.75), '$33.75');
});

test('dates: absolute, relative to the chat date, invalid', () => {
  assert.equal(C.parseDate('by Dec 10', '2026-11-02'), '2026-12-10');
  assert.equal(C.parseDate('on the 10th of next month', '2026-10-06'), '2026-11-10');
  assert.equal(C.parseDate('next month on the 5th', '2026-12-20'), '2027-01-05');
  assert.equal(C.parseDate('end of November', '2026-11-03'), '2026-11-30');
  assert.equal(C.parseDate('January 10th', '2026-12-15'), '2027-01-10');
  assert.equal(C.parseDate('2026-02-30', '2026-01-01'), null);
  assert.equal(C.parseDate('within 14 days of delivery', '2026-10-06'), null);
});

test('verify: quote must exist; code reading beats the model', () => {
  const src = 'A: can you do $1,800?\nB: let us say $1,500.\nA: paid on Nov 10.';
  const amount = C.FIELDS.find((f) => f.key === 'amount');
  const due = C.FIELDS.find((f) => f.key === 'due_date');
  assert.equal(C.verifyField(amount, { value: 1500, quote: 'let us say $1,500' }, src, '2026-10-06').status, 'ok');
  const wrong = C.verifyField(amount, { value: 1800, quote: 'let us say $1,500' }, src, '2026-10-06');
  assert.equal(wrong.status, 'mismatch');
  assert.equal(wrong.codeValue, 1500);
  assert.equal(C.verifyField(amount, { value: 1500, quote: 'we agreed on $1,500 total' }, src, '2026-10-06').status, 'noquote');
  assert.equal(C.verifyField(amount, { value: 150, quote: '$1,50' }, src, '2026-10-06').status, 'noquote'); // cut mid-number
  assert.equal(C.verifyField(amount, { value: 500, quote: '500' }, src, '2026-10-06').status, 'noquote');
  assert.equal(C.verifyField(amount, { value: 1500, quote: '$1,500' }, src, '2026-10-06').status, 'ok');
  assert.equal(C.verifyField(due, { value: '2026-11-10', quote: 'paid on Nov 10' }, src, '2026-10-06').status, 'ok');
  assert.equal(C.verifyField(due, { value: '2026-11-11', quote: 'paid on Nov 10' }, src, '2026-10-06').codeValue, '2026-11-10');
  assert.equal(C.verifyField(due, { value: null, quote: '' }, src, '2026-10-06').status, 'missing');
});

test('date context comes from the source, not the model', () => {
  const src = '[10/06/2026, 2:50 PM] Dana: We will pay on the 10th of next month\n[10/24/2026, 5:58 PM] Sam: sent';
  assert.equal(C.dateBefore(src, 'We will pay on the 10th of next month'), '2026-10-06');
  const due = C.FIELDS.find((f) => f.key === 'due_date');
  // the model gave no chat date and an unreadable value: code still resolves the date from the quote
  const r = C.verifyField(due, { value: 'unreadable', quote: 'We will pay on the 10th of next month' }, src, null);
  assert.equal(r.codeValue, '2026-11-10');
  assert.equal(r.status, 'ok');
  const v = C.verifyExtraction({ chat_date: null, due_date: { value: 'unreadable', quote: 'We will pay on the 10th of next month' } }, src);
  assert.equal(v.rows.find((x) => x.key === 'due_date').value, '2026-11-10');
  assert.equal(C.dateBefore('Date: November 12, 2026\nOur finance team pays invoices on December 15.', 'pays invoices on December 15'), '2026-11-12');
});

test('a delivery deadline is not accepted as the payment date; implausible dates are dropped', () => {
  const src = '[11/18/2026, 9:27 AM] Marco: we need it by Dec 4 for the trade fair\n[11/18/2026, 9:40 AM] Marco: payment goes out when accounting approves';
  const due = C.FIELDS.find((f) => f.key === 'due_date');
  const del = C.FIELDS.find((f) => f.key === 'delivery_date');
  assert.equal(C.verifyField(due, { value: '2026-12-04', quote: 'we need it by Dec 4 for the trade fair' }, src, null).status, 'noquote');
  assert.equal(C.verifyField(del, { value: '2026-12-04', quote: 'we need it by Dec 4 for the trade fair' }, src, null).status, 'ok');
  assert.equal(C.verifyField(del, { value: '1024-06-24', quote: 'for the trade fair' }, src, null).status, 'noquote');
  assert.equal(C.verifyField(due, { value: '2026-12-20', quote: 'payment goes out when accounting approves' }, src, null).status, 'check');
});

test('status: waiting, overdue with agreed late fee, paid', () => {
  const job = { amount: 1500, due_date: '2026-11-10', late_fee: 1.5, paid: 0, currency: 'USD' };
  assert.equal(C.jobStatus(job, '2026-11-10').state, 'waiting');
  const s = C.jobStatus(job, '2026-11-30');
  assert.equal(s.state, 'overdue');
  assert.equal(s.days, 20);
  assert.equal(s.fee, 15); // 1500 × 1.5% × 20/30
  assert.equal(s.sum, 1515);
  assert.equal(C.jobStatus({ ...job, paid: 1500 }, '2026-11-30').state, 'paid');
  assert.equal(C.jobStatus({ ...job, late_fee: null }, '2026-11-30').fee, 0);
  assert.equal(C.jobStatus({ amount: 800 }, '2026-11-30').state, 'nodue');
});

test('reminder: model sentences with numbers are discarded', () => {
  assert.equal(C.safeSentence('Please pay $2,000 today.', 'fallback'), 'fallback');
  assert.equal(C.safeSentence('You owe me for 20 days.', 'fallback'), 'fallback');
  assert.equal(C.safeSentence('Hope the launch went well!', 'fallback'), 'Hope the launch went well!');
  const job = { client: 'Dana', work: 'Logo', amount: 1500, due_date: '2026-11-10', late_fee: 1.5, paid: 0, currency: 'USD' };
  const text = C.reminderText(job, '2026-11-30', 'firm', { open: 'You owe $9,999.', close: 'Thank you for your patience.' });
  assert.ok(!text.includes('9,999'));
  assert.ok(text.includes('Amount due now: $1,515'));
  assert.ok(text.includes('Thank you for your patience.'));
});

test('confirmation lists what is still open', () => {
  const c = C.confirmationText({ client: 'Dana', work: 'Logo', amount: 1500, currency: 'USD' });
  assert.equal(c.questions.length, 3);
  assert.ok(c.text.includes('Price: $1,500'));
});

test('samples: stored extractions verify against their own text', () => {
  for (const s of SAMPLES) {
    const { rows } = C.verifyExtraction(s.extraction, s.text);
    for (const r of rows) assert.ok(['ok', 'check', 'missing'].includes(r.status), `${s.id}.${r.key} → ${r.status}`);
    assert.ok(rows.find((r) => r.key === 'amount').value > 0, s.id);
  }
});

test('a client name cut off before its closing bracket is restored from the text', async () => {
  const { verifyField, FIELDS } = await import('../src/calc.js');
  const src = '[10/06/2026, 2:03 PM] Dana (Harbor Leather): Hi!';
  const def = FIELDS.find((f) => f.key === 'client');
  assert.equal(verifyField(def, { value: 'Dana (Harbor Leather' }, src).codeValue, 'Dana (Harbor Leather)');
  assert.equal(verifyField(def, { value: 'Dana' }, src).codeValue, 'Dana');
  assert.equal(verifyField(def, { value: 'Bob' }, src).status, 'noquote');
});

test('a chat year the model invented is ignored when the text has no year', () => {
  const src = 'Marco: we need it by Dec 4 for the trade fair\nSam: Dec 4 is fine. Payment within one week of delivery, on Dec 11?';
  const ext = { chat_date: '2023-11-18', delivery_date: { value: '2023-12-04', quote: 'we need it by Dec 4' }, due_date: { value: '2023-12-11', quote: 'Payment within one week of delivery, on Dec 11' } };
  const { rows } = C.verifyExtraction(ext, src, '2026-11-30');
  assert.equal(rows.find((r) => r.key === 'delivery_date').value, '2026-12-04');
  assert.equal(rows.find((r) => r.key === 'due_date').value, '2026-12-11');
  // a year that is written in the text is still trusted
  const src2 = 'November 18, 2025\n' + src;
  const v2 = C.verifyExtraction({ ...ext, chat_date: '2025-11-18' }, src2, '2026-11-30');
  assert.equal(v2.rows.find((r) => r.key === 'due_date').value, '2025-12-11');
});
