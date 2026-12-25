# Ingesture

A small installable web app for capturing a thought (typed, or dictated with the keyboard or Wispr Flow), a photo, or something shared from another Android app, and dropping it into the `inbox/` folder of a GitHub repository. In my setup that repository is an Obsidian vault, and a scheduled Claude run files each capture into notes.

- No framework, no build step: open `index.html` through any static server.
- Every capture is saved on the device first (IndexedDB) and uploaded with the GitHub *Create or update file contents* API, so nothing is lost offline.
- The GitHub token is a fine-grained token for one repository, typed in by the user and stored only in that browser.

The app opens on **your day**: what is on now or next, then the plan. Tap a block to move it to a free time or to tomorrow, skip it, or say you did it; hold it to drag it to another time. A workout opens with its log. Every block counts as done once it has ended, and only a skipped one is crossed out. What the plan moved to another day or could not place sits behind one line under the day. Changes save by themselves, with an Undo.

When you move a block, add an event or tap "… done", the rest of the day is worked out again at once: the other blocks make room or move up, and one Undo takes all of it back. Calendar events and evening routines keep their times. A block without room is never skipped by itself: the app asks what to do with it. This needs the Google sign-in below.

The box at the bottom opens the **chat**. Write what is on your mind, and a scheduled Claude run in the vault repository turns it into calendar events and tasks; ask a question, and the answer comes from your notes. Turn on **Ingest** to put the text, a photo or a file into the vault instead. Planning needs that routine and your own Google OAuth client; it does nothing without them.

The half-filled circle beside the date has five colour themes and the settings.

## Opening the app with text (link contract)

Another app, such as a Home-screen widget, can hand over finished text (a dictated transcript) by opening:

```
https://martenmaekivirrg.github.io/ingesture/?tab=<ingest|schedule|ask>&focus=1#text=<URL-encoded text>
```

- The text goes into the chat's box, below any draft, and `tab` says where Send takes it: `ingest` to the vault (the Ingest switch is on), `schedule` to the planner, `ask` to your notes. With no valid `tab` the app works that out from the text. It is **never sent**: you check it and tap Send.
- Without text, `?tab=ingest` and `?tab=ask` open the chat, and `?tab=schedule` opens the day (the chat with `&focus=1`).
- Put the text in the fragment, `#text=`: a browser never sends the fragment to the server, so the words stay out of its logs. `?text=` also works, but is not preferred.
- The text is trimmed and cut at 2,000 characters (the status line says when). Empty text is ignored. A share from another app (`?shared=1`) wins over it.
- The address is cleared at once, so a reload does not add the text again.

## Changing the calendar

The app can sign in (Settings → Google Calendar) to a small server function that changes Google Calendar in about a second: create, move, edit, delete and undo, for single events, whole blocks and repeating events. It changes only the version of an event you saw, does a repeated request once, and sends guests no email unless asked. Changes made offline wait on the phone.

Signed in, the app is a calendar:

- **Day.** Your events stand among the planned blocks. Hold one to drag it, or pull the bar under an open one to change its length; the buttons do the same, and so do the arrow keys. While you hold it, the header shows its new time. A repeating event asks whether you mean only this one or all; to another day, only that one moves. "New event" is at the end of the day.
- **Week.** Hold a block in the open day and drop it on another day.
- **Month.** Tap the dates in the week's header. Events that do not repeat are listed under the days, and a block can be dropped on another day here too.
- **Year.** Tap the year in the month's header: one bone for each week, the wider the busier.

A change shows at once and goes to Google by itself, without a Claude run. Undo takes it back in Google too. Events are kept on the phone, so the days you have seen open without a connection; signing out removes them. Without the sign-in the day works as before, and a move goes to the planner as a request.

## Sending from the widget

The My Day widget on the phone sends without opening the app. Tap Ingest, Schedule or Ask, say or type the text, tap Send:

1. The widget creates an event in the hidden "Ingesture inbox" Google calendar, through Claude's Google Calendar connector. The event's title is where it goes (`ingest`, `schedule` or `ask`), its description the text. No token is kept in the widget.
2. Google pings the relay (a Supabase Edge Function, see `relay/README.md`). The relay writes the capture into the vault, `inbox/` or `schedule/inbox/`, with the same file names and commit messages as the app, then deletes the event. This takes about a second.
3. The vault's workflows file or plan it as for any capture. An answer shows up in the app's chat the next time you open it, with the questions you sent elsewhere.

The widget shows "Sent to <tab>" for 15 minutes; tapping that row opens the app there. If Android asks before the first send, the button says "Tap again" (or "Send") for 20 seconds.

**Where it can get stuck.** Anything that could not be filed stays as an event in the inbox calendar, so nothing is lost, and the widget shows "N captures not filed yet" once one has waited over 3 minutes. Likely causes and fixes:

- **The ping channel ran out** (it lives 2 days; a daily timer renews it at 03:17 UTC, which is 05:17 in Tallinn in winter and 06:17 in summer). Renew it by hand: see "Renew the ping channel by hand" in `relay/README.md`. The renewal also files whatever was waiting.
- **The GitHub token expired.** Make a new fine-grained token (write access to `m6nsa-vault` contents only) and replace `GITHUB_TOKEN` under Edge Functions → Secrets. GitHub lists the expiry date under Settings → Developer settings → Fine-grained tokens. Then run `/drain`.
- **The Google refresh token stopped working** (it was revoked, or the OAuth app is still in testing mode, where tokens expire after 7 days). Run `node scripts/google-auth.mjs` again and replace `GOOGLE_REFRESH_TOKEN`.
- **The Supabase project paused.** A free project pauses after a week with no use; a daily keep-alive call prevents that. If it paused anyway, restore it in the Supabase dashboard.

```
npm test               # unit tests (Node 24)
npx playwright test    # browser tests
```

Personal project, shared as is.
