// The Google Calendar part of Settings: signing in to the calendar service, and signing out.

const COPY = {
  wrong: 'That email and password do not match.',
  network: 'No connection. Try again.',
  other: 'Signing in did not work. Try again in a few minutes.',
};

const $ = (id) => document.getElementById(id);

/** `login`: lib/calendar-login.mjs. The two others run when he has signed in, and when he has signed out. */
export function createCalendarSettings({ login, onSignIn, onSignOut }) {
  const el = {
    form: $('calendar-form'), out: $('calendar-out'), in: $('calendar-in'), who: $('calendar-who'),
    email: $('calendar-email'), password: $('calendar-password'), signIn: $('calendar-sign-in'),
    signOut: $('calendar-sign-out'), status: $('calendar-status'),
  };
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
    el.signOut.focus();
    onSignIn();
  });

  el.signOut.addEventListener('click', async () => {
    const ended = login.signOut(); // the phone forgets it at once
    show();
    say('Signed out.');
    el.email.focus();
    onSignOut();
    await ended;
  });

  return { show };
}
