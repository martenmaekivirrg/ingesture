// Text handed over in a link, e.g. by the "My Day" Android widget:
//   ?tab=<ingest|schedule|ask>&focus=1#text=<URL-encoded transcript>
// The fragment is preferred because a browser never sends it to the server, so the words stay out
// of GitHub Pages' logs (RFC 3986 §3.5). ?text= is accepted as a fallback.
// The app only fills the box with this; it never sends it.

export const MAX_LINK_TEXT = 2000;

function clean(raw) {
  const text = (raw ?? '').trim();
  if (!text) return null;
  // Count code points, not UTF-16 units, so the cut never splits an emoji in half.
  const chars = Array.from(text);
  if (chars.length <= MAX_LINK_TEXT) return { text, cut: false };
  return { text: chars.slice(0, MAX_LINK_TEXT).join('').trimEnd(), cut: true };
}

// search and hash as in location.search and location.hash. Null when there is no usable text.
export function linkText(search, hash) {
  const fromHash = new URLSearchParams((hash ?? '').replace(/^#/, '')).get('text');
  return clean(fromHash) ?? clean(new URLSearchParams(search ?? '').get('text'));
}

// The new text goes on its own line below a draft; the draft itself is never changed.
export function appendText(draft, text) {
  if (!draft.trim()) return text;
  return draft.endsWith('\n') ? draft + text : `${draft}\n${text}`;
}
