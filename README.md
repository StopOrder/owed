# Owed

**You agreed on it in a chat. Owed makes sure you get paid.**

Paste a client conversation. Owed reads the agreed terms **on your device** with Gemini Nano, checks every number against the original words, and keeps a ledger that tells you the day a payment is late — then writes the reminder for you.

- Live app: https://owed-ledger.vercel.app (Chrome on desktop for on-device AI; any browser gets the cloud fallback)
- Demo video (under 3 minutes): https://youtu.be/JefAnCBPTDI
- Built for [#BuildHybridAI 2026](https://firebasehybridaihackathon.devpost.com/) — platform: **Web (Chrome)**

## The problem

Freelancers and small contractors agree on price, deadline and payment date in chat threads and emails, not contracts. Weeks later nobody remembers what "the 10th of next month" referred to, the payment is late, and the freelancer has to scroll through months of messages to write an awkward reminder.

Those conversations are also private: client names, prices, sometimes bank details. Uploading every thread to a cloud model just to pull out five facts is the wrong default.

## Why this is a hybrid app (and not "cloud with a fallback")

| Situation | Where it runs | Why |
|---|---|---|
| A normal chat or email (up to ~9,000 characters) | **On device** — Gemini Nano via Firebase AI Logic `PREFER_ON_DEVICE` | Private and free |
| A screenshot of a chat | **On device** (multimodal Prompt API) | With Gemini Nano the image never leaves the browser |
| A months-long thread that exceeds the on-device context | **Cloud** — `ONLY_IN_CLOUD`, only after the user clicks "Send this one to the cloud" | The user decides, per document |
| Browser without Gemini Nano | **Cloud** fallback, clearly labelled (a pasted text still needs the consent click) | Same feature on every device |
| **Private mode** switched on | `ONLY_ON_DEVICE` — the cloud model is never called, and the ledger is not synced either | A hard guarantee, not a preference |

Every result shows a badge — *Read on this device* or *Read in the cloud* — taken from the SDK's `response.inferenceSource`, so users always know where their words went.

The routing decision is made **before** the request (`planRoute` in [`src/ai.js`](src/ai.js)) so the app can ask for consent instead of silently falling back.

## The model is never trusted with numbers

Small on-device models make mistakes. Owed is designed around that:

1. The model must return, for every value, the **exact quote** from the conversation that proves it (structured output: `responseSchema` in the cloud, `responseConstraint` on device).
2. Code checks that the quote really exists in the text, on word boundaries (a quote cut off as `$1,50` out of `$1,500` is rejected).
3. Code **re-reads the amount or date from the quote**. If the model said `15000` but its own quote says `$1,500`, the code's reading wins and the row is marked *Corrected by code*.
4. Relative dates ("the 10th of next month") are resolved by code from the date of the conversation.
5. Days overdue, late fees and totals are plain arithmetic in [`src/calc.js`](src/calc.js) — unit-tested, no AI.
6. In reminders the model only writes the opening and closing sentence. Any sentence containing a digit or currency symbol is discarded and replaced by standard wording.

## How Firebase is used

| Product | Use |
|---|---|
| **Firebase AI Logic** (`firebase/ai`) | All inference. `getGenerativeModel(ai, { mode, inCloudParams, onDeviceParams })`, `initializeDeviceModel()`, `generateContent()`, `inferenceSource`. See [`src/ai.js`](src/ai.js). |
| **App Check** | Protects the Gemini API (enforced for AI Logic). reCAPTCHA Enterprise in production, debug provider locally. |
| **Remote Config** | `cloud_model` (which Gemini model the cloud path uses) and `on_device_char_limit` (the routing threshold) can be changed without redeploying. |
| **Authentication** (anonymous) + **Cloud Firestore** | Syncs the ledger. Only the verified terms (client, work, amount, dates, revisions, late fee) are stored — **the conversation text is never written to Firestore**. Private mode turns sync off and deletes the synced copy, so the ledger lives in this browser only. Rules in [`firestore.rules`](firestore.rules). |

## Run it locally

Requirements: Node 20+, Chrome 139+ on desktop.

```bash
npm install
cp .env.example .env.local   # paste an App Check debug token (see below)
npm run dev                  # http://localhost:5273
npm test                     # unit tests for the deterministic core
```

**On-device model.** In Chrome open `chrome://flags`, enable *Prompt API for Gemini Nano* and *Prompt API for Gemini Nano with Multimodal Input*, restart, then click **Enable on-device AI** in the app (the first download takes a few minutes). On Linux we also had to enable *Gemma 4 for Built-in AI* for the model download to start.

**Your own Firebase project.** Create a project, add a web app, open *AI Logic → Get started* and choose the Gemini Developer API (free tier). Put your web config in [`src/firebase-config.js`](src/firebase-config.js). Enable Anonymous sign-in, create a Firestore database and publish `firestore.rules`. For local development register a debug token under *App Check → Apps → Manage debug tokens* and put it in `.env.local` as `VITE_APPCHECK_DEBUG_TOKEN`.

**Try it.** Click the *Logo design* sample → **Read the terms** → **Add to ledger** → **Write reminder**. Click *Long thread* to see the consent step before the cloud is used. Turn on *Private mode* and try *Long thread* again: it is refused instead of uploaded, and the ledger pill changes from *Ledger synced* to *On this device only · sync off* (the synced copy is deleted from Firestore). Append `?today=2026-12-20` to the URL to move the clock.

## Project layout

```
src/ai.js              Firebase AI Logic hybrid inference: routing, prompts, schemas
src/calc.js            Deterministic core: quote verification, money/date parsing, late fees, messages
src/firebase.js        App Check, Remote Config, anonymous Auth, Firestore sync
src/main.js            UI
src/samples.js         Invented sample conversations
tests/calc.test.mjs    Unit tests
firestore.rules        Security rules
```

## What was built during the hackathon

Everything in this repository was written during the submission period (Nov 11 – Nov 30, 2026).

The idea started as a Korean-language proof of concept, "받을 돈 장부" (a receivables ledger), that I built on Nov 13–22, 2026 for a different contest. That version called a cloud LLM through a server function and has no public users. For #BuildHybridAI the app was rebuilt from scratch in English around Firebase AI Logic hybrid inference: on-device extraction, the routing/consent policy, screenshot input, quote verification for English amounts and dates, the reminder writer, App Check, Remote Config, anonymous Auth and Firestore sync are all new. The earlier version contributed the core idea — *make the model quote its evidence and let code re-read the numbers*.

Built with Claude Code as a coding assistant. Font: Poppins (OFL), bundled via `@fontsource/poppins`.

## Limits

- Not legal advice. Owed does not judge whether a term is enforceable.
- English conversations; USD, EUR and GBP amounts.
- On-device inference needs Chrome on desktop with Gemini Nano available.

## License

[Apache-2.0](LICENSE)
