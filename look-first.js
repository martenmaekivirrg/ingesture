// Runs before the page is drawn, so the chosen colours are there from the first moment.
// The list of themes is in look.mjs; an unknown name falls back to the first theme in app.css.
try { document.documentElement.dataset.look = localStorage.getItem('ingesture-look') || 'xray'; } catch { /* private mode: the first theme */ }
