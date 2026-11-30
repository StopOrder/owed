// Owed — the only file that talks to a model. Everything goes through Firebase AI Logic hybrid inference.
//
// Routing policy (why this app is hybrid, not "cloud with a fallback"):
//   • A client conversation is private. It is read ON DEVICE by Gemini Nano whenever the browser has it.
//   • The cloud model is used only when the device has no model, or the text is too long for it.
//     A conversation text is never sent silently: the UI asks first. A screenshot or a reminder's wording
//     falls back to the cloud only in a browser without the on-device model, and the result is labelled.
//     "Private mode" turns the cloud off entirely (and ledger sync with it).
//   • Every result carries `inferenceSource`, so the user always sees where their words went.
import { getGenerativeModel, InferenceMode, InferenceSource, Schema } from 'firebase/ai';
import { ai, remote } from './firebase.js';

export { InferenceSource };

const EXTRACT_SYSTEM = `You extract the terms a freelancer and a client agreed on, from their chat or email.
Rules:
1. Only use what is written. If something was not agreed, leave its value empty ("" or 0) and its quote "".
2. For every value, copy into the matching *_quote field the exact words from the text that prove it, character for character, one short phrase (under 90 characters). Never paraphrase or invent a quote. work_quote must be the words that describe the job, not the price.
3. If the price was negotiated, take the final price both sides accepted. "amount" is a plain number.
4. Dates are YYYY-MM-DD. Resolve relative dates ("the 10th of next month") from the date of the message that says it.
5. chat_date is the date of the message where the terms were agreed (the first day of the conversation if unsure).
6. Do not calculate totals, fees or interest. Do not give legal advice.
7. late_fee_percent_per_month is a number like 1.5 only if a late fee was explicitly agreed, else 0.`;

const FIELD_DESC = {
  chat_date: 'Date the terms were agreed, YYYY-MM-DD, or ""',
  client: 'First name of the client (the one who pays), or ""',
  client_quote: 'Exact words from the text showing the client name',
  work: 'Scope of work in one short line, or ""',
  work_quote: 'Exact words from the text describing the work',
  amount: 'Final agreed price as a number, or 0',
  amount_quote: 'Exact words from the text containing the final price',
  delivery_date: 'Delivery date YYYY-MM-DD, or ""',
  delivery_date_quote: 'Exact words from the text stating the delivery date',
  due_date: 'Payment due date YYYY-MM-DD, or ""',
  due_date_quote: 'Exact words from the text stating when payment is made',
  revisions: 'Revisions included, e.g. "Two rounds", or ""',
  revisions_quote: 'Exact words from the text about revisions',
  late_fee_percent_per_month: 'Agreed late fee in percent per month, or 0',
  late_fee_quote: 'Exact words from the text stating the late fee',
};
const NUMERIC = ['amount', 'late_fee_percent_per_month'];
const KEYS = Object.keys(FIELD_DESC);

// The same shape twice: a Firebase Schema for the cloud model, a JSON Schema for the on-device Prompt API.
const cloudSchema = Schema.object({
  properties: Object.fromEntries(KEYS.map((k) => [k, NUMERIC.includes(k) ? Schema.number({ description: FIELD_DESC[k] }) : Schema.string({ description: FIELD_DESC[k] })])),
});
const deviceSchema = {
  type: 'object',
  properties: Object.fromEntries(KEYS.map((k) => [k, { type: NUMERIC.includes(k) ? 'number' : 'string', description: FIELD_DESC[k] }])),
  required: KEYS,
  additionalProperties: false,
};

const SENTENCE_SYSTEM = `A freelancer finished a job and delivered it, but the client has not paid and the payment is overdue.
You write two sentences for the payment reminder the freelancer sends: "open" is the first sentence, "close" is the last.
The message already starts with "Hi <name>," and lists the amounts in the middle — do not greet, do not repeat the name.
"open" says, in the requested tone, that this is about the unpaid, overdue payment for the work. "close" asks for the payment or a payment date, in the requested tone.
Tones: Friendly = warm and light. Firm = polite but direct. Final notice = serious, last reminder.
Never include any number, amount, date or count. Plain text, one sentence each, written as the freelancer ("I").`;
const sentenceCloudSchema = Schema.object({ properties: { open: Schema.string(), close: Schema.string() } });
const sentenceDeviceSchema = { type: 'object', properties: { open: { type: 'string' }, close: { type: 'string' } }, required: ['open', 'close'], additionalProperties: false };

function hybridModel(mode, system, cloudResponseSchema, deviceResponseSchema, withImage) {
  return getGenerativeModel(ai, {
    mode,
    inCloudParams: {
      model: remote.cloud_model,
      systemInstruction: system,
      generationConfig: { temperature: 0, responseMimeType: 'application/json', responseSchema: cloudResponseSchema },
    },
    onDeviceParams: {
      createOptions: {
        initialPrompts: [{ role: 'system', content: system }],
        expectedInputs: withImage ? [{ type: 'text', languages: ['en'] }, { type: 'image' }] : [{ type: 'text', languages: ['en'] }],
        expectedOutputs: [{ type: 'text', languages: ['en'] }],
      },
      promptOptions: { responseConstraint: deviceResponseSchema },
    },
  });
}
function textModel(mode, system, withImage) {
  return getGenerativeModel(ai, {
    mode,
    inCloudParams: { model: remote.cloud_model, systemInstruction: system, generationConfig: { temperature: 0 } },
    onDeviceParams: {
      createOptions: {
        initialPrompts: [{ role: 'system', content: system }],
        expectedInputs: withImage ? [{ type: 'text', languages: ['en'] }, { type: 'image' }] : [{ type: 'text', languages: ['en'] }],
        expectedOutputs: [{ type: 'text', languages: ['en'] }],
      },
    },
  });
}

// ---------- device model state ----------
export const device = { state: 'checking', progress: 0 }; // checking | unsupported | downloadable | downloading | ready
const deviceListeners = new Set();
export const onDevice = (fn) => { deviceListeners.add(fn); fn(device); };
const setDevice = (patch) => { Object.assign(device, patch); deviceListeners.forEach((fn) => fn(device)); };

export async function checkDevice() {
  if (typeof LanguageModel === 'undefined') return setDevice({ state: 'unsupported' });
  try {
    const a = await LanguageModel.availability({ expectedInputs: [{ type: 'text', languages: ['en'] }], expectedOutputs: [{ type: 'text', languages: ['en'] }] });
    setDevice({ state: a === 'available' ? 'ready' : a === 'unavailable' ? 'unsupported' : a });
  } catch { setDevice({ state: 'unsupported' }); }
}

/** Must be called from a user gesture (Chrome requires activation to start the model download). */
export async function prepareDevice() {
  if (device.state === 'unsupported' || device.state === 'ready') return device.state;
  setDevice({ state: 'downloading', progress: device.progress || 0 });
  try {
    const m = hybridModel(InferenceMode.ONLY_ON_DEVICE, EXTRACT_SYSTEM, cloudSchema, deviceSchema, false);
    await m.initializeDeviceModel((p) => setDevice({ state: 'downloading', progress: p }));
    await checkDevice();
  } catch (e) {
    console.warn('[owed] device model not ready', e);
    await checkDevice();
  }
  return device.state;
}

// ---------- routing ----------
/**
 * Decide where a request may run, before running it.
 * @returns {{mode:string, route:'device'|'cloud'|'blocked', reason:string}}
 */
export function planRoute({ chars, privateMode, allowCloud }) {
  const limit = remote.on_device_char_limit;
  const deviceOk = device.state === 'ready';
  if (deviceOk && chars <= limit) return { mode: privateMode ? InferenceMode.ONLY_ON_DEVICE : InferenceMode.PREFER_ON_DEVICE, route: 'device', reason: 'Fits the on-device model.' };
  const why = deviceOk ? `This text is ${chars.toLocaleString('en-US')} characters — more than the on-device model can read at once (${limit.toLocaleString('en-US')}).` : 'This browser has no on-device model ready.';
  if (privateMode) return { mode: InferenceMode.ONLY_ON_DEVICE, route: 'blocked', reason: `${why} Private mode is on, so nothing is sent to the cloud.` };
  if (!allowCloud) return { mode: InferenceMode.ONLY_IN_CLOUD, route: 'blocked', reason: `${why} It can be read by the cloud model if you allow it.`, needsConsent: true };
  return { mode: InferenceMode.ONLY_IN_CLOUD, route: 'cloud', reason: why };
}

function parseJson(text) {
  const m = String(text || '').match(/\{[\s\S]*\}/);
  if (!m) throw new Error('The model did not answer in the expected shape.');
  return JSON.parse(m[0]);
}

const ISO = /^\d{4}-\d{2}-\d{2}$/;
const str = (v, max) => (typeof v === 'string' && v.trim() && !/^(null|none|n\/a)$/i.test(v.trim()) ? v.trim().slice(0, max) : null);
/** Force the model's answer into the fixed shape. Anything off-shape becomes null. */
export function sanitize(raw) {
  const o = raw && typeof raw === 'object' ? raw : {};
  const date = (v) => (typeof v === 'string' && ISO.test(v.trim()) ? v.trim() : null);
  const num = (v, max) => { const n = Number(v); return Number.isFinite(n) && n > 0 && n <= max ? n : null; };
  const pair = (value, quote) => ({ value, quote: value === null ? '' : (str(quote, 240) || '') });
  return {
    chat_date: date(o.chat_date),
    client: pair(str(o.client, 60), o.client_quote),
    work: pair(str(o.work, 140), o.work_quote),
    amount: pair(num(o.amount, 1e9), o.amount_quote),
    delivery_date: pair(date(o.delivery_date), o.delivery_date_quote),
    due_date: pair(date(o.due_date), o.due_date_quote),
    revisions: pair(str(o.revisions, 60), o.revisions_quote),
    late_fee: pair(num(o.late_fee_percent_per_month, 100), o.late_fee_quote),
  };
}

async function run(model, request) {
  const t0 = performance.now();
  let result;
  for (let attempt = 0; ; attempt += 1) {
    try { result = await model.generateContent(request); break; } catch (e) {
      // Chrome occasionally refuses a new on-device session while the previous one is still being released.
      if (attempt >= 3 || !/InvalidStateError|UnknownError|unable to create a session/i.test(`${e && e.name} ${e && e.message}`)) throw e;
      await new Promise((r) => setTimeout(r, 900 * (attempt + 1)));
    }
  }
  return { text: result.response.text(), source: result.response.inferenceSource || InferenceSource.IN_CLOUD, ms: Math.round(performance.now() - t0) };
}

/** Read the agreed terms out of a conversation. */
export async function extractTerms(text, mode) {
  const model = hybridModel(mode, EXTRACT_SYSTEM, cloudSchema, deviceSchema, false);
  const r = await run(model, `Conversation:\n"""\n${text}\n"""\nReturn the JSON.`);
  return { extraction: sanitize(parseJson(r.text)), source: r.source, ms: r.ms, model: r.source === InferenceSource.ON_DEVICE ? 'Gemini Nano' : remote.cloud_model };
}

// Small models sometimes skip a field in a long answer. A second, single-question pass recovers it.
const FOCUS = {
  amount: 'the final price that both sides agreed on, as a plain number (if it was negotiated, the last accepted price)',
  due_date: 'the date on which the client will pay, as YYYY-MM-DD',
  delivery_date: 'the date on which the work is delivered, as YYYY-MM-DD',
};
const focusCloudSchema = Schema.object({ properties: { value: Schema.string(), quote: Schema.string() } });
const focusDeviceSchema = { type: 'object', properties: { value: { type: 'string' }, quote: { type: 'string' } }, required: ['value', 'quote'], additionalProperties: false };
export const canRefine = (key) => key in FOCUS;

/** Ask for one field only. Returns { value, quote } in the same shape as sanitize(). */
export async function refineField(text, key, mode) {
  const system = `You answer one question about a conversation between a freelancer and a client.
Find ${FOCUS[key]}.
"quote" must be the exact words from the conversation that state it, copied character for character (one short phrase).
Resolve relative dates from the date of the message that says them. If it was never stated, return "" for both.`;
  const model = hybridModel(mode, system, focusCloudSchema, focusDeviceSchema, false);
  const r = await run(model, `Conversation:\n"""\n${text}\n"""\nReturn JSON with "value" and "quote".`);
  const o = parseJson(r.text);
  const raw = typeof o.value === 'string' ? o.value.trim() : String(o.value == null ? '' : o.value);
  let value = null;
  if (key === 'amount') { const n = Number(raw.replace(/[^0-9.]/g, '')); value = Number.isFinite(n) && n > 0 ? n : null; }
  else value = ISO.test(raw) ? raw : null;
  const quote = str(o.quote, 240) || '';
  // A date the model could not format is still useful if it quoted the right words: code reads the date from the quote.
  if (value === null && quote && key !== 'amount') value = 'unreadable';
  return { field: { value, quote: value === null ? '' : quote }, source: r.source, ms: r.ms };
}

/** Turn a screenshot of a chat into text, so the quotes can be verified against it. */
export async function transcribeImage(file, mode) {
  const data = await new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onloadend = () => resolve(String(fr.result).split(',')[1]);
    fr.onerror = reject;
    fr.readAsDataURL(file);
  });
  const system = 'You transcribe screenshots of chats and emails. Output only the text you can read, one message per line as "Sender: message", keeping every number, amount and date exactly as written. If a date header is visible, put it on its own line. No commentary.';
  const model = textModel(mode, system, true);
  const r = await run(model, ['Transcribe this screenshot.', { inlineData: { data, mimeType: file.type } }]);
  return { text: r.text.trim(), source: r.source, ms: r.ms };
}

/** Opening and closing sentence for a reminder. Numbers are never taken from the model (see calc.safeSentence). */
export async function reminderSentences(job, tone, mode) {
  const model = hybridModel(mode, SENTENCE_SYSTEM, sentenceCloudSchema, sentenceDeviceSchema, false);
  const r = await run(model, `Tone: ${tone}. The delivered work: ${job.work || 'a freelance job'}. Return JSON with "open" and "close".`);
  const o = parseJson(r.text);
  return { sentences: { open: str(o.open, 320) || '', close: str(o.close, 320) || '' }, source: r.source, ms: r.ms };
}
