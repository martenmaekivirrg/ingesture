// Ask the vault: the pure part. A question is sent as a capture with `source: ask`; the filing
// routine answers it in ask/YYYY/MM/<stem>.md (frontmatter type: answer, asked, answered,
// question; the answer; then `## Allikad`, the notes it used). The phone remembers the last
// questions it asked in localStorage and polls for their answers.

export const ASK_LATE_MS = 30 * 60 * 1000; // a run failed or is stuck: say so instead of waiting forever
export const ASK_KEEP = 10;
// An answer takes under a minute when the run goes well, so look often right after sending.
const ASK_FAST_MS = 3 * 60 * 1000;

/** How long to wait before looking for answers again, given the questions still waiting. */
export function askCheckMs(entries, nowMs) {
  const fresh = entries.some((e) => nowMs - Date.parse(e.sentAt ?? e.asked) < ASK_FAST_MS);
  return fresh ? 5000 : 60000;
}

/** `2026-12-07-180211-ask` → `ask/2026/12/2026-12-07-180211-ask.md`. */
export function answerPath(stem) {
  return `ask/${stem.slice(0, 4)}/${stem.slice(5, 7)}/${stem}.md`;
}

function frontValue(raw) {
  const v = raw.trim();
  if (v.startsWith('"')) {
    try { return JSON.parse(v); } catch { return v.slice(1, -1); }
  }
  return v;
}

/** The answer file, or null when the text is not one. */
export function parseAnswer(text) {
  const lines = String(text ?? '').split(/\r?\n/);
  if (lines[0] !== '---') return null;
  const end = lines.indexOf('---', 1);
  if (end < 0) return null;
  const fm = {};
  for (const l of lines.slice(1, end)) {
    const m = l.match(/^([A-Za-z_][\w-]*):\s*(.*)$/);
    if (m) fm[m[1]] = frontValue(m[2]);
  }
  if (fm.type !== 'answer') return null;
  const rest = lines.slice(end + 1);
  const at = rest.findIndex((l) => /^##\s+allikad\s*$/i.test(l));
  const body = (at < 0 ? rest : rest.slice(0, at)).join('\n').trim();
  const sources = [];
  if (at >= 0) {
    for (const l of rest.slice(at + 1)) {
      if (/^##\s/.test(l)) break;
      const m = l.match(/^\s*-\s*\[\[([^\]|#]+)/);
      if (m) sources.push(m[1].trim());
    }
  }
  return { question: fm.question ?? '', asked: fm.asked ?? '', answered: fm.answered ?? '', body, sources };
}

/** 'unsent' (still on the phone), 'waiting', 'late' (over 30 minutes) or 'answered'. */
export function askState(entry, nowMs) {
  if (entry.answer) return 'answered';
  if (!entry.sent) return 'unsent';
  // The wait for an answer starts when the question reached GitHub (sentAt), not when it was
  // typed: one queued offline for an hour is not late the moment it uploads.
  const since = Date.parse(entry.sentAt ?? entry.asked);
  return nowMs - since > ASK_LATE_MS ? 'late' : 'waiting';
}

// One line of text → runs: **bold** and [[links]]; everything else stays literal text.
function runsOf(text) {
  const runs = [];
  const re = /\*\*(.+?)\*\*|\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|([^\]]*))?\]\]/g;
  let last = 0;
  for (const m of text.matchAll(re)) {
    if (m.index > last) runs.push({ text: text.slice(last, m.index) });
    if (m[1] !== undefined) runs.push({ text: m[1], bold: true });
    else runs.push({ text: (m[3] || m[2]).trim(), link: true });
    last = m.index + m[0].length;
  }
  if (last < text.length) runs.push({ text: text.slice(last) });
  return runs;
}

/** The answer body as blocks the UI turns into elements (with textContent only). */
export function renderAnswer(body) {
  const blocks = [];
  let para = null;
  for (const raw of String(body ?? '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) { para = null; continue; }
    const li = line.match(/^[-*]\s+(.*)$/);
    if (li) { blocks.push({ type: 'li', text: li[1] }); para = null; continue; }
    if (para) para.text += ` ${line}`;
    else { para = { type: 'p', text: line }; blocks.push(para); }
  }
  return blocks.map(({ type, text }) => ({ type, runs: runsOf(text) }));
}

/** Newest first, at most 10; an entry with the same id is replaced where it is. */
export function rememberQuestion(list, entry) {
  const i = list.findIndex((e) => e.id === entry.id);
  if (i >= 0) return list.map((e, j) => (j === i ? entry : e));
  return [entry, ...list].slice(0, ASK_KEEP);
}
