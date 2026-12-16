# Ingesture

A small installable web app for capturing a thought (typed, or dictated with the keyboard or Wispr Flow), a photo, or something shared from another Android app, and dropping it into the `inbox/` folder of a GitHub repository. In my setup that repository is an Obsidian vault, and a scheduled Claude run files each capture into notes.

- No framework, no build step: open `index.html` through any static server.
- Every capture is saved on the device first (IndexedDB) and uploaded with the GitHub *Create or update file contents* API, so nothing is lost offline.
- The GitHub token is a fine-grained token for one repository, typed in by the user and stored only in that browser.

The **Schedule** tab plans your day: type what is on your mind, and a scheduled Claude run in the vault repository turns it into calendar events and tasks. Every block counts as done once it has ended, unless you untick it as skipped; changes save by themselves. It needs that routine and your own Google OAuth client; it does nothing without them.

## Opening the app with text (link contract)

Another app, such as a Home-screen widget, can hand over finished text (a dictated transcript) by opening:

```
https://martenmaekivirrg.github.io/ingesture/?tab=<ingest|schedule|ask>&focus=1#text=<URL-encoded text>
```

- The text goes into that tab's box (with no valid `tab`, the tab that opens anyway), below any draft. It is **never sent**: you check it and tap Send.
- Put the text in the fragment, `#text=`: a browser never sends the fragment to the server, so the words stay out of its logs. `?text=` also works, but is not preferred.
- The text is trimmed and cut at 2,000 characters (the status line says when). Empty text is ignored. A share from another app (`?shared=1`) wins over it.
- The address is cleared at once, so a reload does not add the text again.

```
npm test               # unit tests (Node 24)
npx playwright test    # browser tests
```

Personal project, shared as is.
