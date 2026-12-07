// Small edits to a vault note's sections. Pure functions, browser and Node.
// Vault notes may have CRLF line endings (they are written on Windows): the file's own ending is kept.

/** `\r\n` when the text uses it, else `\n`. */
export function lineEnding(text) {
  return text.includes('\r\n') ? '\r\n' : '\n';
}

/**
 * The note with `line` under its `## Log` heading: replaces the first log line for which
 * `same(existing)` is true, else adds it after the section's last line. A note without
 * `## Log` gets the section at its end.
 */
export function upsertLogLine(text, line, same) {
  const nl = lineEnding(text);
  const lines = text.split(/\r?\n/);
  const start = lines.findIndex((l) => /^##\s+log\s*$/i.test(l));
  if (start < 0) {
    while (lines.length && lines.at(-1).trim() === '') lines.pop();
    return [...lines, '', '## Log', line, ''].join(nl);
  }
  let end = lines.findIndex((l, i) => i > start && /^##\s/.test(l));
  if (end < 0) end = lines.length;
  let last = start;
  for (let i = start + 1; i < end; i++) {
    if (lines[i].startsWith('- ') && same(lines[i])) {
      lines[i] = line;
      return lines.join(nl);
    }
    if (lines[i].trim() !== '') last = i;
  }
  lines.splice(last + 1, 0, line);
  return lines.join(nl);
}
