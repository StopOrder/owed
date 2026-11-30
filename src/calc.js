// Owed — deterministic core. No AI in this file.
// Every amount, date, day count and total that reaches the ledger is decided here.
// Whatever the model extracts is checked against the source text before it is used:
// the model must quote the exact words it relied on, and this code re-reads the number
// or date from that quote. If the two disagree, the code's reading wins.

export function norm(s) {
  return String(s == null ? '' : s).replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/\s+/g, ' ').trim();
}

/**
 * Is the quote the model gave literally present in the source (whitespace/case-insensitive)?
 * It must sit on word boundaries: a quote cut off mid-number ("$1,50" out of "$1,500") is not evidence.
 */
export function quoteInSource(quote, source) {
  const q = norm(quote).toLowerCase();
  const src = norm(source).toLowerCase();
  if (q.length < 2) return false;
  const word = /[a-z0-9]/;
  for (let i = src.indexOf(q); i !== -1; i = src.indexOf(q, i + 1)) {
    const before = src[i - 1] || ' ';
    const after = src[i + q.length] || ' ';
    const cutStart = word.test(q[0]) && (word.test(before) || (/\d/.test(q[0]) && /[.,$€£]/.test(before)));
    const cutEnd = word.test(q[q.length - 1]) && (word.test(after) || (/\d/.test(q[q.length - 1]) && /[.,]\d/.test(src.slice(i + q.length, i + q.length + 2))));
    if (!cutStart && !cutEnd) return true;
  }
  return false;
}

// ---------- money ----------
const CUR = { '$': 'USD', '€': 'EUR', '£': 'GBP' };
const SYM = { USD: '$', EUR: '€', GBP: '£' };
const MONEY_RE = /([$€£])\s?(\d[\d,]*(?:\.\d+)?)\s?(k\b)?|(\d[\d,]*(?:\.\d+)?)\s?(k)?\s?(usd|dollars?|bucks|eur|euros?|gbp|pounds?)\b/gi;
const WORD_CUR = { usd: 'USD', dollar: 'USD', dollars: 'USD', bucks: 'USD', eur: 'EUR', euro: 'EUR', euros: 'EUR', gbp: 'GBP', pound: 'GBP', pounds: 'GBP' };

/** "$1,500" "1.5k USD" "€900" → [{ amount, currency }]. Bare numbers are never money. */
export function parseMoneyAll(text) {
  const out = [];
  MONEY_RE.lastIndex = 0;
  let m;
  while ((m = MONEY_RE.exec(String(text || ''))) !== null) {
    const raw = m[2] || m[4];
    const k = m[3] || m[5];
    let n = parseFloat(raw.replace(/,/g, ''));
    if (!Number.isFinite(n) || n <= 0) continue;
    if (k) n *= 1000;
    const currency = m[1] ? CUR[m[1]] : WORD_CUR[m[6].toLowerCase()];
    out.push({ amount: Math.round(n * 100) / 100, currency });
  }
  return out;
}

export function money(n, currency = 'USD') {
  if (n == null || Number.isNaN(Number(n))) return '–';
  const v = Number(n);
  const digits = Math.abs(v % 1) > 0.004 ? 2 : 0;
  return (SYM[currency] || '$') + v.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: 2 });
}

// ---------- dates (all UTC midnight, so time zones cannot shift a due date) ----------
export function iso(y, m, d) {
  const t = new Date(Date.UTC(y, m - 1, d));
  if (t.getUTCFullYear() !== y || t.getUTCMonth() !== m - 1 || t.getUTCDate() !== d) return null; // e.g. Feb 30
  return t.toISOString().slice(0, 10);
}
function parts(isoStr) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(isoStr || ''));
  return m ? { y: +m[1], m: +m[2], d: +m[3] } : null;
}
const toMs = (s) => { const p = parts(s); return p ? Date.UTC(p.y, p.m - 1, p.d) : NaN; };
export const isIso = (s) => !!parts(s) && !Number.isNaN(toMs(s));
export function daysBetween(fromIso, toIso) { return Math.round((toMs(toIso) - toMs(fromIso)) / 86400000); }
export function addDays(isoStr, n) { return new Date(toMs(isoStr) + n * 86400000).toISOString().slice(0, 10); }
const lastDay = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate();
const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
const MON = '(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';
const monthNo = (name) => MONTHS.findIndex((x) => x.startsWith(name.toLowerCase().slice(0, 3))) + 1;
export function longDate(isoStr) {
  const p = parts(isoStr);
  if (!p) return '–';
  const name = MONTHS[p.m - 1];
  return `${name[0].toUpperCase()}${name.slice(1, 3)} ${p.d}, ${p.y}`;
}

/** A month/day with no year: the occurrence closest after the chat date ("Jan 10" said in December is next year). */
function nearYear(mo, d, baseIso) {
  const b = parts(baseIso);
  const c = iso(b.y, mo, d);
  if (!c) return null;
  if (daysBetween(baseIso, c) < -31) return iso(b.y + 1, mo, d);
  return c;
}

/**
 * Re-read a date from the quoted words. baseIso = the day those words were said.
 * Only unambiguous shapes are read. Anything else returns null and a human confirms it.
 */
export function parseDate(text, baseIso) {
  const s = String(text || '').toLowerCase();
  const b = parts(baseIso);
  let m;
  if ((m = /(\d{4})-(\d{1,2})-(\d{1,2})/.exec(s))) return iso(+m[1], +m[2], +m[3]);
  if ((m = new RegExp(`${MON}\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?,?\\s+(\\d{4})`).exec(s))) return iso(+m[3], monthNo(m[1]), +m[2]);
  if ((m = new RegExp(`(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:of\\s+)?${MON}\\.?,?\\s+(\\d{4})`).exec(s))) return iso(+m[3], monthNo(m[2]), +m[1]);
  if ((m = /\b(\d{1,2})\/(\d{1,2})\/(\d{4})\b/.exec(s))) return iso(+m[3], +m[1], +m[2]);
  if (!b) return null;
  const shift = (k) => { let y = b.y, mo = b.m + k; while (mo > 12) { mo -= 12; y += 1; } return { y, m: mo }; };
  if ((m = /(\d{1,2})(?:st|nd|rd|th)?\s+of\s+next\s+month/.exec(s)) || (m = /next\s+month\s+(?:on\s+)?(?:the\s+)?(\d{1,2})(?:st|nd|rd|th)?/.exec(s))) {
    const n = shift(1); return iso(n.y, n.m, +m[1]);
  }
  if (/end\s+of\s+next\s+month/.test(s)) { const n = shift(1); return iso(n.y, n.m, lastDay(n.y, n.m)); }
  if (/end\s+of\s+(?:this\s+|the\s+)?month/.test(s)) return iso(b.y, b.m, lastDay(b.y, b.m));
  if ((m = new RegExp(`end\\s+of\\s+${MON}`).exec(s))) {
    const mo = monthNo(m[1]); let y = b.y; if (mo < b.m - 1) y += 1;
    return iso(y, mo, lastDay(y, mo));
  }
  if ((m = new RegExp(`${MON}\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?\\b`).exec(s))) return nearYear(monthNo(m[1]), +m[2], baseIso);
  if ((m = new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:of\\s+)?${MON}\\b`).exec(s))) return nearYear(monthNo(m[2]), +m[1], baseIso);
  if ((m = /\b(\d{1,2})\/(\d{1,2})\b/.exec(s))) return nearYear(+m[1], +m[2], baseIso);
  return null;
}

/**
 * The day the quoted words were said: the last full date (with a year) that appears in the source before the quote.
 * Chat exports stamp every line, emails carry a Date header — so this does not depend on the model.
 */
export function dateBefore(source, quote) {
  const src = norm(source).toLowerCase();
  const at = src.indexOf(norm(quote).toLowerCase());
  if (at < 0) return null;
  const head = src.slice(0, at);
  const res = [
    /(\d{4})-(\d{1,2})-(\d{1,2})/g,
    /\b(\d{1,2})\/(\d{1,2})\/(\d{4})\b/g,
    new RegExp(`${MON}\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?,?\\s+(\\d{4})`, 'g'),
  ];
  let best = null;
  res.forEach((re, k) => {
    let m;
    while ((m = re.exec(head)) !== null) {
      const d = k === 0 ? iso(+m[1], +m[2], +m[3]) : k === 1 ? iso(+m[3], +m[1], +m[2]) : iso(+m[3], monthNo(m[1]), +m[2]);
      if (d && (!best || m.index > best.index)) best = { index: m.index, d };
    }
  });
  return best ? best.d : null;
}

// ---------- verifying what the model extracted ----------
// ok        the code re-read the same value from the quote
// check     the quote is in the source, but the code cannot re-read the value (a human confirms)
// mismatch  the quote says something else — the code's reading replaces the model's
// noquote   the quote is not in the source — the value is dropped
// missing   not agreed in this conversation
const PAY_WORDS = /\b(pay|pays|paid|payment|payments|invoice|invoices|invoiced|due|net|transfer|wire|remit|settle|deposit)\b/i;
export const FIELDS = [
  { key: 'client', label: 'Client', kind: 'name' },
  { key: 'work', label: 'Scope of work', kind: 'text' },
  { key: 'amount', label: 'Agreed price', kind: 'money' },
  { key: 'delivery_date', label: 'Delivery date', kind: 'date' },
  { key: 'due_date', label: 'Payment due', kind: 'date' },
  { key: 'revisions', label: 'Revisions included', kind: 'text' },
  { key: 'late_fee', label: 'Late fee', kind: 'rate' },
];

export function verifyField(def, f, source, chatDate) {
  f = f || {};
  const v = f.value;
  const q = f.quote;
  if (v === null || v === undefined || v === '') return { status: 'missing', note: 'Not agreed in this conversation.' };
  if (def.kind === 'name') { // a name is its own evidence: it must literally appear in the text
    if (!quoteInSource(v, source)) return { status: 'noquote', note: 'This name is not in your text, so it was dropped.' };
    // Models often cut "Dana (Harbor Leather)" off before the closing bracket. Restore it only if the text has it.
    let name = String(v).trim();
    const opens = (name.match(/\(/g) || []).length;
    const closes = (name.match(/\)/g) || []).length;
    if (opens === closes + 1 && String(source).includes(name + ')')) name += ')';
    return { status: 'ok', note: 'This name appears in your text.', quote: name, codeValue: name };
  }
  if (!quoteInSource(q, source)) return { status: 'noquote', note: 'The quote the model gave is not in your text, so this value was dropped.' };
  if (def.kind === 'money') {
    const found = parseMoneyAll(q);
    const hit = found.find((x) => x.amount === Number(v));
    if (hit) return { status: 'ok', note: 'Code re-read the same amount from the quote.', currency: hit.currency };
    if (found.length) {
      const last = found[found.length - 1];
      return { status: 'mismatch', note: `The quote says ${money(last.amount, last.currency)}. Using that.`, codeValue: last.amount, currency: last.currency };
    }
    return { status: 'check', note: 'Could not re-read an amount from the quote. Please confirm it.' };
  }
  if (def.kind === 'date') {
    const base = dateBefore(source, q) || chatDate;
    // A payment date must come from words about paying — not from the delivery deadline.
    if (def.key === 'due_date' && !PAY_WORDS.test(q)) return { status: 'noquote', note: 'The quote does not talk about payment, so this date was dropped.' };
    const d = parseDate(q, base);
    if (d && d === v) return { status: 'ok', note: 'Code re-read the same date from the quote.' };
    if (d && !isIso(v)) return { status: 'ok', note: 'Code read this date from the quote.', codeValue: d };
    if (d) return { status: 'mismatch', note: `Read by code, the quote means ${longDate(d)}. Using that.`, codeValue: d };
    // Code cannot read a date from the quote. Keep the model's date only if it is at least plausible.
    if (!isIso(v) || (base && Math.abs(daysBetween(base, v)) > 730)) return { status: 'noquote', note: 'No readable date in the quote, so this value was dropped.' };
    return { status: 'check', note: 'The quote sets the date by a condition. Please confirm the computed date.' };
  }
  if (def.kind === 'rate') {
    const nums = (norm(q).match(/\d+(?:\.\d+)?/g) || []).map(Number);
    if (nums.includes(Number(v))) return { status: 'ok', note: 'The same number is in the quote.' };
    return { status: 'mismatch', note: 'That number is not in the quote, so no late fee is applied.', codeValue: null };
  }
  return { status: 'ok', note: 'The quote is in your text.' };
}

/** Verify a whole extraction. Values without evidence in the source are emptied. */
export function verifyExtraction(ext, source, today) {
  // The model's idea of "when was this chat" is only trusted if that year is written in the text.
  // A conversation with no year in it (a screenshot, a short note) is read as happening today.
  let chatDate = ext && ext.chat_date;
  const year = isIso(chatDate) ? chatDate.slice(0, 4) : '';
  const yearInText = year && (String(source).includes(year) || new RegExp(`\\b\\d{1,2}/\\d{1,2}/${year.slice(2)}\\b`).test(String(source)));
  if (!yearInText) chatDate = isIso(today) ? today : (isIso(chatDate) ? chatDate : null);
  let currency = 'USD';
  const rows = FIELDS.map((def) => {
    const f = (ext && ext[def.key]) || { value: null, quote: '' };
    const r = verifyField(def, f, source, chatDate);
    let value = f.value;
    if (r.status === 'noquote' || r.status === 'missing') value = null;
    if (r.codeValue !== undefined && (r.status === 'mismatch' || r.status === 'ok')) value = r.codeValue;
    if (def.kind === 'date' && value !== null && !isIso(value)) value = null; // never let an unreadable date through
    if (def.kind === 'money' && r.currency) currency = r.currency;
    return { key: def.key, label: def.label, kind: def.kind, aiValue: f.value, value, quote: r.quote || f.quote || '', status: r.status, note: r.note };
  });
  return { rows, currency };
}

export function rowsToJob(rows, currency) {
  const job = { currency: currency || 'USD', paid: 0 };
  rows.forEach((r) => { job[r.key] = r.value; });
  return job;
}

// ---------- the money you are owed ----------
/** Days past the due date. The due date itself is not late. */
export function overdueDays(dueIso, todayIso) {
  if (!isIso(dueIso) || !isIso(todayIso)) return 0;
  return Math.max(0, daysBetween(dueIso, todayIso));
}
/** Late fee = outstanding × monthly % × days late ÷ 30, rounded down to the cent. Only if a fee was agreed. */
export function lateFee(outstanding, pctPerMonth, days) {
  if (!outstanding || !pctPerMonth || !days) return 0;
  return Math.floor(outstanding * pctPerMonth * days / 30) / 100;
}
export function jobStatus(job, todayIso) {
  const total = Number(job.amount) || 0;
  const paid = Number(job.paid) || 0;
  const outstanding = Math.max(0, Math.round((total - paid) * 100) / 100);
  const days = job.due_date ? overdueDays(job.due_date, todayIso) : 0;
  let state;
  if (total > 0 && outstanding === 0) state = 'paid';
  else if (!job.due_date) state = 'nodue';
  else if (days > 0) state = 'overdue';
  else state = 'waiting';
  const fee = state === 'overdue' ? lateFee(outstanding, Number(job.late_fee) || 0, days) : 0;
  return {
    total, paid, outstanding, days, state, fee,
    sum: Math.round((outstanding + fee) * 100) / 100,
    untilDue: job.due_date ? daysBetween(todayIso, job.due_date) : null,
  };
}
export function ledgerTotals(jobs, todayIso) {
  const t = { outstanding: 0, overdue: 0, overdueCount: 0, waitingCount: 0 };
  jobs.forEach((j) => {
    const s = jobStatus(j, todayIso);
    t.outstanding += s.outstanding;
    if (s.state === 'overdue') { t.overdue += s.sum; t.overdueCount += 1; }
    if (s.state === 'waiting' || s.state === 'nodue') t.waitingCount += 1;
  });
  t.outstanding = Math.round(t.outstanding * 100) / 100;
  t.overdue = Math.round(t.overdue * 100) / 100;
  return t;
}

// ---------- documents (numbers and dates are inserted by code) ----------
/** A model-written sentence that contains any digit or amount is discarded: numbers only ever come from code. */
export function safeSentence(aiText, fallback) {
  const t = norm(aiText).replace(/^["']|["']$/g, '');
  if (!t || t.length > 320 || /\d/.test(t) || /[$€£]/.test(t) || /\b(one|two|three|four|five|six|seven|eight|nine|ten|hundred|thousand)\s+(dollars?|days?|weeks?|months?|percent)\b/i.test(t)) return fallback;
  return t;
}

export const TONES = {
  friendly: { label: 'Friendly', open: 'Hope you are doing well! Just a quick note about the invoice below.', close: 'Thanks so much — let me know if anything is unclear.' },
  firm: { label: 'Firm', open: 'I am following up on the payment below, which is now past the date we agreed.', close: 'Please let me know today when I can expect the payment.' },
  final: { label: 'Final notice', open: 'This is a final reminder about the overdue payment below.', close: 'Please settle this by the end of the week so we can close it out.' },
};

/** The message the freelancer sends. The model may only contribute the opening and closing sentence. */
export function reminderText(job, todayIso, tone, sentences) {
  const st = jobStatus(job, todayIso);
  const t = TONES[tone] || TONES.friendly;
  const s = sentences || {};
  const L = [];
  L.push(`Hi${job.client ? ' ' + job.client : ''},`);
  L.push('');
  L.push(safeSentence(s.open, t.open));
  L.push('');
  if (job.work) L.push(`• Work: ${job.work}`);
  L.push(`• Agreed price: ${money(st.total, job.currency)}`);
  if (st.paid > 0) L.push(`• Received so far: ${money(st.paid, job.currency)}`);
  if (job.due_date) L.push(`• Payment was due: ${longDate(job.due_date)}${st.days > 0 ? ` (${st.days} day${st.days === 1 ? '' : 's'} ago)` : ''}`);
  if (st.fee > 0) L.push(`• Late fee we agreed (${job.late_fee}% per month): ${money(st.fee, job.currency)}`);
  L.push(`• Amount due now: ${money(st.sum, job.currency)}`);
  L.push('');
  L.push(safeSentence(s.close, t.close));
  return L.join('\n');
}

/** The confirmation a freelancer sends right after agreeing, so the terms exist in writing. */
export function confirmationText(job) {
  const L = [`Hi${job.client ? ' ' + job.client : ''}, just confirming what we agreed:`, ''];
  const ask = [];
  let n = 0;
  const item = (label, text) => { n += 1; L.push(`${n}. ${label}: ${text}`); };
  if (job.work) item('Work', job.work); else ask.push('What exactly is in scope?');
  if (job.amount) item('Price', money(job.amount, job.currency)); else ask.push('What is the price?');
  if (job.delivery_date) item('Delivery', longDate(job.delivery_date)); else ask.push('When do you need it delivered?');
  if (job.due_date) item('Payment due', longDate(job.due_date)); else ask.push('On what date will the payment be sent?');
  if (job.revisions) item('Revisions', job.revisions); else ask.push('How many rounds of revisions are included?');
  if (job.late_fee) item('Late fee', `${job.late_fee}% per month on late payments`);
  if (ask.length) { L.push('', 'Still open:'); ask.forEach((a) => L.push(`- ${a}`)); }
  L.push('', 'If this matches your understanding, a quick "confirmed" is all I need. Thanks!');
  return { text: L.join('\n'), questions: ask };
}
