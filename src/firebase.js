// Firebase wiring: App Check (required by AI Logic), AI Logic, Remote Config, anonymous Auth, Firestore.
import { initializeApp } from 'firebase/app';
import { initializeAppCheck, ReCaptchaEnterpriseProvider, CustomProvider } from 'firebase/app-check';
import { getAI, GoogleAIBackend } from 'firebase/ai';
import { getRemoteConfig, fetchAndActivate, getValue } from 'firebase/remote-config';
import { getAuth, signInAnonymously, onAuthStateChanged } from 'firebase/auth';
import { getFirestore, collection, doc, setDoc, deleteDoc, getDocs } from 'firebase/firestore';
import { firebaseConfig, RECAPTCHA_SITE_KEY, REMOTE_DEFAULTS } from './firebase-config.js';

export const app = initializeApp(firebaseConfig);

// App Check. In local development the debug provider is used: the token comes from .env.local
// (never committed) and is registered in the Firebase console.
const debugToken = import.meta.env.DEV ? import.meta.env.VITE_APPCHECK_DEBUG_TOKEN : '';
if (debugToken) self.FIREBASE_APPCHECK_DEBUG_TOKEN = debugToken;
export let appCheckReady = false;
try {
  if (RECAPTCHA_SITE_KEY || debugToken) {
    initializeAppCheck(app, {
      provider: RECAPTCHA_SITE_KEY
        ? new ReCaptchaEnterpriseProvider(RECAPTCHA_SITE_KEY)
        : new CustomProvider({ getToken: () => Promise.reject(new Error('no provider')) }),
      isTokenAutoRefreshEnabled: true,
    });
    appCheckReady = true;
  }
} catch (e) { console.warn('[owed] App Check not initialized', e); }

export const ai = getAI(app, { backend: new GoogleAIBackend() });

// Remote Config: which cloud model to fall back to, and how long a text the on-device model is given.
const rc = getRemoteConfig(app);
rc.defaultConfig = REMOTE_DEFAULTS;
rc.settings.minimumFetchIntervalMillis = 60 * 60 * 1000;
export const remote = { ...REMOTE_DEFAULTS, source: 'default' };
export const remoteReady = fetchAndActivate(rc).then(() => {
  remote.cloud_model = getValue(rc, 'cloud_model').asString() || REMOTE_DEFAULTS.cloud_model;
  remote.on_device_char_limit = getValue(rc, 'on_device_char_limit').asNumber() || REMOTE_DEFAULTS.on_device_char_limit;
  remote.source = getValue(rc, 'cloud_model').getSource();
}).catch(() => { /* offline or not configured: defaults stay */ });

// Ledger sync. Only the verified terms are stored — the conversation itself never leaves the browser.
const auth = getAuth(app);
const db = getFirestore(app);
let uid = null;
export const sync = { state: 'local', error: '' };
const listeners = new Set();
export const onSync = (fn) => { listeners.add(fn); fn(sync); };
const setSync = (state, error = '') => { sync.state = state; sync.error = error; listeners.forEach((fn) => fn(sync)); };

export function startSync() {
  onAuthStateChanged(auth, (u) => { uid = u ? u.uid : null; if (u) setSync('synced'); });
  return signInAnonymously(auth).catch((e) => setSync('local', e.code || String(e)));
}
const jobsCol = () => collection(db, 'users', uid, 'jobs');
const STORED = ['id', 'client', 'work', 'amount', 'currency', 'delivery_date', 'due_date', 'revisions', 'late_fee', 'paid', 'source', 'created'];
export async function pushJob(job) {
  if (!uid) return;
  const data = {};
  STORED.forEach((k) => { data[k] = job[k] === undefined ? null : job[k]; });
  try { await setDoc(doc(jobsCol(), job.id), data); setSync('synced'); } catch (e) { setSync('local', e.code || String(e)); }
}
export async function removeJob(id) {
  if (!uid) return;
  try { await deleteDoc(doc(jobsCol(), id)); } catch (e) { setSync('local', e.code || String(e)); }
}
export async function pullJobs() {
  if (!uid) return null;
  try { const snap = await getDocs(jobsCol()); return snap.docs.map((d) => d.data()); } catch (e) { setSync('local', e.code || String(e)); return null; }
}
