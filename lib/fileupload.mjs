// Helpers for uploading any file (PDF, Word, slides) to the vault's inbox.

// The GitHub contents API takes the file as base64 inside a JSON body, and the
// app holds it in memory first, so a cap keeps a huge file from freezing the phone.
export const MAX_FILE_BYTES = 25 * 1024 * 1024;

export function tooLarge(bytes) {
  return bytes > MAX_FILE_BYTES;
}

// The inbox file name is built from this, so it must be a safe, plain extension.
// A name with no dot, or only a leading dot (".env"), has no extension: 'bin'.
export function fileExt(name) {
  const dot = String(name).lastIndexOf('.');
  if (dot <= 0) return 'bin';
  const ext = name.slice(dot + 1).toLowerCase();
  return /^[a-z0-9]{1,10}$/.test(ext) ? ext : 'bin';
}

// The capture note is always <stem>.md, so a Markdown original stored as
// <stem>.md would collide with it. The vault's filing skill reads .markdown as Markdown.
export function originalExt(name) {
  const ext = fileExt(name);
  return ext === 'md' ? 'markdown' : ext;
}

export function isImage(type) {
  return String(type).startsWith('image/');
}
