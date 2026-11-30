// Firebase web configuration. These values identify the project; they are not secrets.
// Access to the Gemini API is protected by Firebase App Check, Firestore by security rules.
export const firebaseConfig = {
  apiKey: 'AIzaSyAuMNqXAOyFqKE7nB3rZvNqDBgeG-4t3bg',
  authDomain: 'owed-ledger.firebaseapp.com',
  projectId: 'owed-ledger',
  storageBucket: 'owed-ledger.firebasestorage.app',
  messagingSenderId: '28468841819',
  appId: '1:28468841819:web:fb470d463569371f2f1e7e',
};

// reCAPTCHA v3 site key used by App Check in production (public by design).
export const RECAPTCHA_SITE_KEY = '6LeXiDkuAAAAAOSJuREmU-p3rAeEfouCYpzNLAtT';

// Remote Config defaults. Change them in the Firebase console without redeploying.
export const REMOTE_DEFAULTS = {
  cloud_model: 'gemini-3.5-flash-lite',
  on_device_char_limit: 9000,
};
