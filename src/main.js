import '@fontsource/poppins/400.css';
import '@fontsource/poppins/500.css';
import '@fontsource/poppins/600.css';
import '@fontsource/poppins/700.css';
import './styles.css';
import * as C from './calc.js';
import { SAMPLES } from './samples.js';
import * as AI from './ai.js';
import { remote, remoteReady, startSync, onSync, pushJob, removeJob, pullJobs, setSyncEnabled, remoteCount } from './firebase.js';

// ---------- state ----------
const params = new URLSearchParams(location.search);
const TODAY = C.isIso(params.get('today')) ? params.get('today') : new Date().toISOString().slice(0, 10);
const store = {
  load() { try { return JSON.parse(localStorage.getItem('owed.jobs') || '[]'); } catch { return []; } },
  save(jobs) { localStorage.setItem('owed.jobs', JSON.stringify(jobs)); },
};
const S = {
  text: '', sampleId: null, privateMode: localStorage.getItem('owed.private') === '1', cloudOk: false,
  busy: '', error: '', result: null, // result: { rows, currency, source, ms, model, chatDate }
  jobs: store.load(), remindId: null, remind: null, tone: 'friendly', sync: 'local', transcript: null, imageUrl: '',
};

const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const $ = (sel) => document.querySelector(sel);
const ICON = {
  device: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="12" rx="2"/><path d="M2 20h20"/></svg>',
  cloud: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M17.5 19a4.5 4.5 0 0 0 .5-8.97A6 6 0 0 0 6.34 9.5 4.75 4.75 0 0 0 7 19z"/></svg>',
};
function sourceBadge(source, ms, model) {
  if (source === 'saved') return '<span class="src-badge saved">Saved sample answer <span>· no model reachable</span></span>';
  const dev = source === AI.InferenceSource.ON_DEVICE;
  const secs = ms ? ` · ${(ms / 1000).toFixed(1)} s` : '';
  return dev
    ? `<span class="src-badge device" data-source="on_device">${ICON.device} Read on this device <span>· ${esc(model || 'Gemini Nano')}${secs} · nothing was uploaded</span></span>`
    : `<span class="src-badge cloud" data-source="in_cloud">${ICON.cloud} Read in the cloud <span>· ${esc(model || remote.cloud_model)}${secs}</span></span>`;
}

// ---------- header ----------
function devicePill() {
  const d = AI.device;
  if (d.state === 'ready') return '<span class="pill ok" id="device-pill"><i class="dot"></i>On-device AI ready</span>';
  if (d.state === 'downloading') return `<span class="pill busy" id="device-pill"><i class="dot"></i>Downloading on-device model ${Math.round((d.progress || 0) * 100)}%</span>`;
  if (d.state === 'downloadable') return '<button class="pill" id="device-pill" data-act="prepare"><i class="dot"></i>Enable on-device AI</button>';
  if (d.state === 'checking') return '<span class="pill" id="device-pill"><i class="dot"></i>Checking this device…</span>';
  return '<span class="pill cloud" id="device-pill" title="On-device AI needs Chrome on desktop with Gemini Nano. Owed falls back to the cloud model."><i class="dot"></i>No on-device AI here · cloud fallback</span>';
}
function syncPill() {
  if (S.sync === 'synced') return '<span class="pill ok" data-sync="synced" title="Only the verified terms are synced with Firestore. The conversation text is never stored there. Private mode turns sync off."><i class="dot"></i>Ledger synced</span>';
  if (S.sync === 'private') return '<span class="pill off" data-sync="private" title="Private mode: the ledger is not synced, and the copy that was synced before has been deleted from Firestore."><i class="dot"></i>On this device only · sync off</span>';
  if (S.sync === 'removing') return '<span class="pill busy" data-sync="removing" title="Private mode: deleting the copy of the ledger that was synced before."><i class="dot"></i>Removing synced copy…</span>';
  return '<span class="pill off" data-sync="local" title="The ledger is kept in this browser."><i class="dot"></i>Ledger on this device</span>';
}

// ---------- step 1: source ----------
function routeLine() {
  const chars = S.text.trim().length;
  if (!chars) return '<span class="route">Paste a chat or email, drop a screenshot, or try a sample.</span>';
  const plan = AI.planRoute({ chars, privateMode: S.privateMode, allowCloud: S.cloudOk });
  const n = `${chars.toLocaleString('en-US')} characters`;
  if (plan.route === 'device') return `<span class="route">${ICON.device.replace('<svg', '<svg width="16" height="16"')}<span><b>Will be read on this device.</b> ${n} · the conversation stays in your browser</span></span>`;
  if (plan.route === 'cloud') return `<span class="route">${ICON.cloud.replace('<svg', '<svg width="16" height="16"')}<span><b>Will be read by the cloud model.</b> ${n}</span></span>`;
  return `<span class="route"><span><b>${plan.needsConsent ? 'Needs your choice.' : 'Not read.'}</b> ${n}</span></span>`;
}
function consentNotice() {
  const chars = S.text.trim().length;
  if (!chars) return '';
  const plan = AI.planRoute({ chars, privateMode: S.privateMode, allowCloud: S.cloudOk });
  if (plan.route !== 'blocked') return '';
  if (plan.needsConsent) {
    return `<div class="notice info" id="consent"><div class="grow">${esc(plan.reason)}</div><button class="btn small" data-act="allow-cloud">Send this one to the cloud</button></div>`;
  }
  return `<div class="notice warn" id="consent"><div class="grow">${esc(plan.reason)}${AI.device.state === 'downloadable' ? ' Enable on-device AI to read it here.' : ''}</div>${AI.device.state === 'downloadable' ? '<button class="btn small" data-act="prepare">Enable on-device AI</button>' : ''}</div>`;
}
function sourceCard() {
  const chars = S.text.trim().length;
  const plan = chars ? AI.planRoute({ chars, privateMode: S.privateMode, allowCloud: S.cloudOk }) : null;
  const canRun = chars > 0 && plan.route !== 'blocked' && !S.busy;
  return `
  <section class="card" id="card-source">
    <span class="step">Step 1</span>
    <h2>Paste the conversation</h2>
    <p class="sub">A chat export, an email thread, or a screenshot of either. Terms agreed in a chat are still terms.</p>
    <div class="chips">${SAMPLES.map((s) => `<button class="chip ${S.sampleId === s.id ? 'on' : ''}" data-act="sample" data-id="${s.id}">${esc(s.title)}<small>${esc(s.kind)}</small></button>`).join('')}
      <button class="chip" data-act="long" title="A months-long thread, too long for the on-device model">Long thread<small>~${Math.round(remote.on_device_char_limit / 1000) + 3}k chars</small></button>
      <button class="chip" data-act="shot" title="A phone screenshot of a chat, read by the on-device model">Sample screenshot<small>PNG</small></button>
      <button class="chip" data-act="pick">Your screenshot…</button>
      <input type="file" id="file" accept="image/png,image/jpeg" hidden>
    </div>
    <div class="srcrow">${S.imageUrl ? `<img class="shot" src="${S.imageUrl}" alt="The screenshot being read">` : ''}<textarea class="src" id="src" spellcheck="false" placeholder="[10/06/2026, 2:34 PM] Sam: Ok, I can do $1,500 for that.&#10;[10/06/2026, 2:50 PM] Dana: We will pay on the 10th of next month…">${esc(S.text)}</textarea></div>
    ${S.transcript ? `<div class="row">${sourceBadge(S.transcript.source, S.transcript.ms, S.transcript.source === AI.InferenceSource.ON_DEVICE ? 'Gemini Nano' : remote.cloud_model).replace('Read on', 'Screenshot read on').replace('Read in', 'Screenshot read in')}<span class="route">Check the text above, then read the terms.</span></div>` : ''}
    <div id="consent-slot">${consentNotice()}</div>
    ${S.error ? `<div class="notice bad" id="error"><div class="grow">${esc(S.error)}</div></div>` : ''}
    <div class="row">
      <div class="grow" id="route-slot">${routeLine()}</div>
      <button class="btn" id="go" data-act="extract" ${canRun ? '' : 'disabled'}>${S.busy === 'extract' ? '<i class="spin"></i>Reading…' : S.busy === 'image' ? '<i class="spin"></i>Reading screenshot…' : 'Read the terms'}</button>
    </div>
  </section>`;
}

// ---------- step 2: verified terms ----------
function showValue(r, currency) {
  if (r.value === null || r.value === undefined || r.value === '') return '<span style="color:var(--sub);font-weight:400">—</span>';
  if (r.kind === 'money') return esc(C.money(r.value, currency));
  if (r.kind === 'date') return esc(C.longDate(r.value));
  if (r.kind === 'rate') return `${esc(r.value)}% / month`;
  return esc(r.value);
}
function showAi(r, currency) {
  if (r.status !== 'mismatch' || r.aiValue == null) return '';
  const v = r.kind === 'money' ? C.money(r.aiValue, currency) : r.kind === 'date' ? C.longDate(r.aiValue) : r.aiValue;
  return `<s title="What the model said">${esc(v)}</s>`;
}
const ST_LABEL = { ok: 'Verified', check: 'Please confirm', mismatch: 'Corrected by code', noquote: 'Dropped', missing: 'Not agreed' };
function resultCard() {
  const R = S.result;
  if (!R) {
    return `<section class="card" id="card-how"><span class="step">How it works</span>
      <div class="how">
        <div><b>1 · Read privately</b>Gemini Nano reads the conversation inside your browser. The cloud model is only a fallback — a long thread goes there only with your say-so, and Private mode turns it off.</div>
        <div><b>2 · Trust nothing</b>The model must quote the exact words behind every value. Code re-reads each amount and date from that quote.</div>
        <div><b>3 · Get paid</b>Verified terms go on your ledger. When a payment is late, Owed writes the reminder — the numbers come from code, never from the model.</div>
      </div></section>`;
  }
  const job = C.rowsToJob(R.rows, R.currency);
  const conf = C.confirmationText(job);
  const usable = job.amount > 0;
  return `
  <section class="card" id="card-result">
    <span class="step">Step 2</span>
    <h2>What you agreed</h2>
    <p class="sub">Each value is shown with the words it came from. Nothing reaches the ledger without evidence in your text.</p>
    <div id="result-source">${sourceBadge(R.source, R.ms, R.model)}</div>
    <table class="terms"><thead><tr><th>Term</th><th>Value</th><th>Evidence in your text</th><th></th></tr></thead><tbody>
      ${R.rows.map((r) => `<tr data-key="${r.key}" data-status="${r.status}">
        <td class="label">${esc(r.label)}</td>
        <td class="value">${showAi(r, R.currency)}${showValue(r, R.currency)}</td>
        <td>${r.quote && r.status !== 'missing' ? `<q>${esc(r.quote)}</q>` : ''}<div class="note">${esc(r.note)}</div></td>
        <td><span class="st ${r.status}">${ST_LABEL[r.status]}</span></td></tr>`).join('')}
    </tbody></table>
    ${conf.questions.length ? `<div class="open-q"><h3>Not agreed yet — ask before you start</h3><ul>${conf.questions.map((q) => `<li>${esc(q)}</li>`).join('')}</ul></div>` : ''}
    <div class="row">
      <button class="btn ghost" data-act="copy-confirm">Copy confirmation message</button>
      <div class="grow"></div>
      <button class="btn" id="add" data-act="add" ${usable ? '' : 'disabled'}>Add to ledger</button>
    </div>
    ${usable ? '' : '<div class="notice warn"><div class="grow">No verified price was found, so there is nothing to put on the ledger yet.</div></div>'}
  </section>`;
}

// ---------- ledger ----------
function stateChip(st) {
  if (st.state === 'overdue') return `<span class="state overdue">${st.days} day${st.days === 1 ? '' : 's'} overdue</span>`;
  if (st.state === 'paid') return '<span class="state paid">Paid</span>';
  if (st.state === 'nodue') return '<span class="state nodue">No due date agreed</span>';
  return `<span class="state waiting">${st.untilDue === 0 ? 'Due today' : `Due in ${st.untilDue} day${st.untilDue === 1 ? '' : 's'}`}</span>`;
}
function remindPanel(job) {
  if (S.remindId !== job.id) return '';
  const R = S.remind;
  const text = C.reminderText(job, TODAY, S.tone, R && R.sentences);
  return `<div class="remind" id="remind">
    <div class="tones">${Object.entries(C.TONES).map(([k, t]) => `<button class="chip ${S.tone === k ? 'on' : ''}" data-act="tone" data-tone="${k}">${t.label}</button>`).join('')}</div>
    <pre id="remind-text">${esc(text)}</pre>
    <div class="row">
      ${S.busy === 'remind' ? '<span class="route"><i class="spin" style="border-color:rgb(139 92 246 / 30%);border-top-color:var(--acc)"></i>Writing…</span>' : R ? sourceBadge(R.source, R.ms, R.source === AI.InferenceSource.ON_DEVICE ? 'Gemini Nano' : remote.cloud_model).replace('Read on this device', 'Wording written on this device').replace('Read in the cloud', 'Wording written in the cloud') : '<span class="route">Standard wording</span>'}
      <div class="grow"></div>
      <button class="btn small" data-act="copy-remind">Copy message</button>
    </div>
    <p class="note" style="font-size:.76rem;color:var(--sub);margin:10px 0 0">The model only writes the first and last sentence. Amounts, dates and the late fee are computed by code.</p>
  </div>`;
}
function ledger() {
  const totals = C.ledgerTotals(S.jobs, TODAY);
  const cur = (S.jobs[0] && S.jobs[0].currency) || 'USD';
  const mixed = new Set(S.jobs.map((j) => j.currency)).size > 1;
  const jobs = [...S.jobs].sort((a, b) => {
    const order = { overdue: 0, nodue: 1, waiting: 2, paid: 3 };
    return order[C.jobStatus(a, TODAY).state] - order[C.jobStatus(b, TODAY).state];
  });
  return `
  <aside id="ledger">
    <div class="hero">
      <div class="k">You are owed</div>
      <div class="v" id="total-owed">${mixed ? `${S.jobs.filter((j) => C.jobStatus(j, TODAY).outstanding > 0).length} open jobs` : esc(C.money(totals.outstanding, cur))}</div>
      <div class="tags">
        ${totals.overdueCount ? `<span class="tag hot">${totals.overdueCount} overdue${mixed ? '' : ` · ${esc(C.money(totals.overdue, cur))}`}</span>` : ''}
        <span class="tag">${totals.waitingCount} upcoming</span>
        <span class="tag">As of ${esc(C.longDate(TODAY))}</span>
      </div>
    </div>
    <div class="ledger-head"><h2>Ledger</h2>${syncPill()}</div>
    ${jobs.length ? jobs.map((j) => {
      const st = C.jobStatus(j, TODAY);
      return `<div class="job" data-job="${j.id}" data-state="${st.state}">
        <div class="head"><span class="who">${esc(j.client || 'Client')}</span><span class="amt">${esc(C.money(st.state === 'overdue' ? st.sum : st.total, j.currency))}</span></div>
        <div class="what">${esc(j.work || '')}</div>
        <div class="meta">${stateChip(st)}${j.due_date ? `<span>Due ${esc(C.longDate(j.due_date))}</span>` : ''}${st.fee > 0 ? `<span>incl. ${esc(C.money(st.fee, j.currency))} late fee</span>` : ''}</div>
        <div class="acts">
          ${st.state === 'overdue' ? '<button class="btn small" data-act="remind">Write reminder</button>' : ''}
          ${st.state !== 'paid' ? '<button class="btn ghost small" data-act="paid">Mark paid</button>' : ''}
          <button class="btn ghost small" data-act="remove" aria-label="Remove">Remove</button>
        </div>
        ${remindPanel(j)}
      </div>`;
    }).join('') : '<div class="empty">Nothing here yet.<br>Read a conversation and add it — Owed will tell you the day it becomes late.</div>'}
  </aside>`;
}

function render() {
  const keep = document.activeElement && document.activeElement.id === 'src' ? [$('#src').selectionStart, $('#src').selectionEnd] : null;
  $('#app').innerHTML = `
  <div class="wrap">
    <header class="top">
      <div class="brand"><img src="/favicon.svg" alt="">Owed</div>
      <div class="grow"></div>
      <span id="device-slot">${devicePill()}</span>
      <label class="switch" title="When on, nothing is sent to the cloud model and the ledger is not synced — it stays on this device."><input type="checkbox" id="private" ${S.privateMode ? 'checked' : ''}>Private mode</label>
    </header>
    <div class="lead">
      <h1>You agreed on it in a chat.<br><em>Owed makes sure you get paid.</em></h1>
      <p>Paste the conversation. The terms are read on your device, every number is checked against the original words, and your ledger tells you the day a payment is late.</p>
    </div>
    <div class="grid">
      <main>${sourceCard()}${resultCard()}</main>
      ${ledger()}
    </div>
    <footer class="foot">
      <span>Owed uses generative AI (Gemini Nano on device, Gemini in the cloud via Firebase AI Logic) to read conversations and to word reminders. Amounts and dates are computed by code. Not legal advice.</span>
      <a href="https://github.com/StopOrder/owed" target="_blank" rel="noopener">Source</a>
    </footer>
  </div>`;
  if (keep) { const t = $('#src'); t.focus(); t.setSelectionRange(keep[0], keep[1]); }
}
/** Light refresh while typing, so the textarea keeps focus. */
function refreshRoute() {
  $('#route-slot').innerHTML = routeLine();
  $('#consent-slot').innerHTML = consentNotice();
  const chars = S.text.trim().length;
  const plan = chars ? AI.planRoute({ chars, privateMode: S.privateMode, allowCloud: S.cloudOk }) : null;
  $('#go').disabled = !(chars > 0 && plan.route !== 'blocked' && !S.busy);
}

// ---------- actions ----------
function longThread() {
  // A realistic long thread: the logo conversation followed by months of unrelated follow-up messages.
  const base = SAMPLES[0].text;
  const filler = [];
  const lines = ['Could you resend the PNG at 2x?', 'Sent! Let me know if the transparent version works.', 'The printer asks for CMYK, is that possible?', 'Yes — attached the CMYK PDF.', 'Thanks. We might do stickers in spring.', 'Sounds good, happy to quote when you are ready.', 'Do you also do packaging mockups?', 'I do, usually as a separate project.'];
  let d = 1;
  while (base.length + filler.join('\n').length < remote.on_device_char_limit + 2500) {
    const day = String(((d % 27) + 1)).padStart(2, '0');
    filler.push(`[11/${day}/2026, ${9 + (d % 8)}:${String((d * 7) % 60).padStart(2, '0')} AM] ${d % 2 ? 'Dana (Harbor Leather)' : 'Sam'}: ${lines[d % lines.length]}`);
    d += 1;
  }
  return `${base}\n${filler.join('\n')}`;
}

async function doExtract() {
  const text = S.text.trim();
  if (!text || S.busy) return;
  const plan = AI.planRoute({ chars: text.length, privateMode: S.privateMode, allowCloud: S.cloudOk });
  if (plan.route === 'blocked') return;
  S.busy = 'extract'; S.error = ''; S.result = null; render();
  try {
    const r = await AI.extractTerms(text, plan.mode);
    let v = C.verifyExtraction(r.extraction, text, TODAY);
    // Second pass: a field the first answer left without evidence is asked for again, on its own.
    for (const row of v.rows) {
      if (!AI.canRefine(row.key) || !['missing', 'noquote'].includes(row.status)) continue;
      try {
        const f = await AI.refineField(text, row.key, plan.mode);
        r.ms += f.ms;
        if (f.field.value !== null) { r.extraction[row.key] = f.field; v = C.verifyExtraction(r.extraction, text, TODAY); }
      } catch (e) { console.warn('[owed] refine failed', row.key, e); }
    }
    S.result = { ...v, source: r.source, ms: r.ms, model: r.model };
  } catch (e) {
    console.warn('[owed] extract failed', e);
    const sample = SAMPLES.find((s) => s.id === S.sampleId && s.text === text);
    if (sample) {
      S.result = { ...C.verifyExtraction(sample.extraction, text), source: 'saved', ms: 0, model: '' };
    } else {
      S.error = `The terms could not be read (${e && e.message ? e.message : 'model unavailable'}). Nothing was saved.`;
    }
  }
  S.busy = ''; S.cloudOk = false; render();
  const el = $('#card-result'); if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

async function doImage(file) {
  if (!file || S.busy) return;
  if (!/^image\/(png|jpeg)$/.test(file.type)) { S.error = 'Screenshots must be PNG or JPEG.'; return render(); }
  const mode = S.privateMode ? 'only_on_device' : 'prefer_on_device';
  if (S.imageUrl) URL.revokeObjectURL(S.imageUrl);
  S.imageUrl = URL.createObjectURL(file); S.text = ''; S.sampleId = null;
  S.busy = 'image'; S.error = ''; S.result = null; S.transcript = null; render();
  try {
    const r = await AI.transcribeImage(file, mode);
    S.text = r.text; S.sampleId = null; S.transcript = { source: r.source, ms: r.ms };
  } catch (e) {
    console.warn('[owed] image failed', e);
    S.error = S.privateMode ? 'This screenshot could not be read on this device, and Private mode keeps it out of the cloud.' : `The screenshot could not be read (${e && e.message ? e.message : 'model unavailable'}).`;
  }
  S.busy = ''; render();
}

function addJob() {
  const R = S.result; if (!R) return;
  const job = C.rowsToJob(R.rows, R.currency);
  if (!(job.amount > 0)) return;
  job.id = (crypto.randomUUID && crypto.randomUUID()) || String(Date.now());
  job.created = new Date().toISOString();
  job.source = R.source;
  S.jobs.unshift(job); store.save(S.jobs); pushJob(job);
  S.result = null; S.text = ''; S.sampleId = null; S.transcript = null; S.imageUrl = '';
  render();
  const el = document.querySelector(`[data-job="${job.id}"]`); if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
}

async function doRemind(id, tone) {
  const job = S.jobs.find((j) => j.id === id); if (!job) return;
  S.remindId = id; S.tone = tone || S.tone; S.remind = null; S.busy = 'remind'; render();
  try {
    const mode = S.privateMode ? 'only_on_device' : 'prefer_on_device';
    const r = await AI.reminderSentences(job, C.TONES[S.tone].label, mode);
    if (S.remindId === id) S.remind = r;
  } catch (e) { console.warn('[owed] reminder wording failed, using standard wording', e); }
  S.busy = ''; render();
}

async function copy(text, btn) {
  try { await navigator.clipboard.writeText(text); } catch { /* clipboard blocked: leave the text on screen */ }
  if (btn) { const old = btn.textContent; btn.textContent = 'Copied'; setTimeout(() => { btn.textContent = old; }, 1400); }
}

document.addEventListener('click', (ev) => {
  const b = ev.target.closest('[data-act]'); if (!b) return;
  const act = b.dataset.act;
  const jobEl = b.closest('[data-job]');
  const id = jobEl && jobEl.dataset.job;
  if (act === 'sample') { const s = SAMPLES.find((x) => x.id === b.dataset.id); S.text = s.text; S.sampleId = s.id; S.result = null; S.error = ''; S.cloudOk = false; S.transcript = null; S.imageUrl = ''; render(); }
  else if (act === 'long') { S.text = longThread(); S.sampleId = null; S.result = null; S.error = ''; S.cloudOk = false; S.transcript = null; S.imageUrl = ''; render(); }
  else if (act === 'pick') $('#file').click();
  else if (act === 'shot') fetch('/sample-screenshot.png').then((r) => r.blob()).then((b) => doImage(new File([b], 'sample-screenshot.png', { type: 'image/png' })));
  else if (act === 'prepare') AI.prepareDevice();
  else if (act === 'allow-cloud') { S.cloudOk = true; render(); doExtract(); }
  else if (act === 'extract') { if (AI.device.state === 'downloadable') AI.prepareDevice(); doExtract(); }
  else if (act === 'add') addJob();
  else if (act === 'copy-confirm') copy(C.confirmationText(C.rowsToJob(S.result.rows, S.result.currency)).text, b);
  else if (act === 'paid') { const j = S.jobs.find((x) => x.id === id); j.paid = j.amount; store.save(S.jobs); pushJob(j); if (S.remindId === id) S.remindId = null; render(); }
  else if (act === 'remove') { S.jobs = S.jobs.filter((x) => x.id !== id); store.save(S.jobs); removeJob(id); render(); }
  else if (act === 'remind') { if (S.remindId === id) { S.remindId = null; render(); } else doRemind(id); }
  else if (act === 'tone') doRemind(id, b.dataset.tone);
  else if (act === 'copy-remind') copy($('#remind-text').textContent, b);
});
document.addEventListener('input', (ev) => {
  if (ev.target.id === 'src') { S.text = ev.target.value; S.sampleId = null; S.cloudOk = false; refreshRoute(); }
});
document.addEventListener('change', (ev) => {
  if (ev.target.id === 'private') { S.privateMode = ev.target.checked; localStorage.setItem('owed.private', S.privateMode ? '1' : '0'); S.cloudOk = false; render(); setSyncEnabled(!S.privateMode); if (!S.privateMode) S.jobs.forEach((j) => pushJob(j)); }
  if (ev.target.id === 'file') doImage(ev.target.files[0]);
});
document.addEventListener('dragover', (ev) => { if (ev.target.id === 'src') { ev.preventDefault(); ev.target.classList.add('drag'); } });
document.addEventListener('dragleave', (ev) => { if (ev.target.id === 'src') ev.target.classList.remove('drag'); });
document.addEventListener('drop', (ev) => {
  if (ev.target.id !== 'src') return;
  const f = ev.dataTransfer && ev.dataTransfer.files && ev.dataTransfer.files[0];
  if (f) { ev.preventDefault(); doImage(f); }
});
document.addEventListener('paste', (ev) => {
  const f = [...((ev.clipboardData && ev.clipboardData.files) || [])].find((x) => x.type.startsWith('image/'));
  if (f) { ev.preventDefault(); doImage(f); }
});

// ---------- boot ----------
render();
AI.onDevice(() => { const slot = $('#device-slot'); if (slot) slot.innerHTML = devicePill(); if ($('#route-slot')) refreshRoute(); });
AI.checkDevice();
remoteReady.then(() => { if (!S.busy && document.activeElement.id !== 'src') render(); });
onSync((s) => { S.sync = s.state; const h = document.querySelector('.ledger-head'); if (h) h.innerHTML = `<h2>Ledger</h2>${syncPill()}`; });
setSyncEnabled(!S.privateMode);
startSync().then(async () => {
  if (S.privateMode) return; // Private mode: nothing is pulled or pushed; the synced copy is deleted in firebase.js
  const remoteJobs = await pullJobs();
  if (!remoteJobs) return;
  const have = new Set(S.jobs.map((j) => j.id));
  let changed = false;
  remoteJobs.forEach((j) => { if (!have.has(j.id)) { S.jobs.push(j); changed = true; } });
  S.jobs.forEach((j) => { if (!remoteJobs.find((r) => r.id === j.id)) pushJob(j); });
  if (changed) { store.save(S.jobs); if (!S.busy && document.activeElement.id !== 'src') render(); }
});
window.__owed = { S, AI, C, remote, remoteCount };
