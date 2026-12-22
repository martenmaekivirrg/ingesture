// The Google Calendar part of Settings: signing in to the calendar service, signing out, and the
// trial that measures it.

import { createLogin } from './lib/calendar-login.mjs';
import { createCalendar } from './lib/calendar-api.mjs';
import { runTrial, trialText } from './lib/calendar-trial.mjs';

const COPY = {
  wrong: 'That email and password do not match.',
  network: 'No connection. Try again.',
  other: 'Signing in did not work. Try again in a few minutes.',
  signedOut: 'You were signed out. Sign in again.',
  failed: 'The test stopped because of an error in the app.',
};

const $ = (id) => document.getElementById(id);

export function createCalendarSettings() {
  const el = {
    form: $('calendar-form'), out: $('calendar-out'), in: $('calendar-in'), who: $('calendar-who'),
    email: $('calendar-email'), password: $('calendar-password'), signIn: $('calendar-sign-in'),
    signOut: $('calendar-sign-out'), test: $('calendar-try'), status: $('calendar-status'),
  };
  const login = createLogin({ storage: localStorage });
  const calendar = createCalendar({ login });
  const say = (text, bad = false) => { el.status.textContent = text; el.status.classList.toggle('error', bad); };

  function show() {
    const who = login.who();
    el.out.hidden = !!who;
    el.in.hidden = !who;
    el.who.textContent = who ?? '';
  }

  el.form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (el.signIn.disabled) return;
    el.signIn.disabled = true;
    say('Signing in…');
    const r = await login.signIn(el.email.value, el.password.value);
    el.signIn.disabled = false;
    say(r.ok ? '' : COPY[r.kind], !r.ok);
    if (!r.ok) { el.password.select(); return; }
    el.password.value = '';
    show();
    el.test.focus();
  });

  el.signOut.addEventListener('click', async () => {
    const ended = login.signOut(); // the phone forgets it at once
    show();
    say('Signed out.');
    el.email.focus();
    await ended;
  });

  el.test.addEventListener('click', async () => {
    el.test.disabled = true;
    el.signOut.disabled = true;
    say('Making the test event…');
    try {
      const r = await runTrial({ calendar, now: new Date(), onStep: (n, of) => say(`Move and undo ${n} of ${of}…`) });
      const text = trialText(r);
      say(r.stopped === 'signedOut' ? `${COPY.signedOut} ${text}` : text, !!r.stopped || r.left);
    } catch {
      say(COPY.failed, true);
    }
    el.test.disabled = false;
    el.signOut.disabled = false;
    show();
  });

  return { show };
}
