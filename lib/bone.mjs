// One activity as an x-ray bone: its height follows its length, its density says its state.
// Returns an SVG string made of fixed text and numbers only, so it is safe to put in the page.

const minutes = (t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3));

/** 14 to 96 px for the length of a block; one without times is as tall as a short one. */
export function boneHeight({ start, end }) {
  const min = start && end ? minutes(end) - minutes(start) : 30;
  return Math.round(Math.max(14, Math.min(96, min * 0.8)));
}

/** `kind`: 'event' for his calendar's own; `state`: open, done, skipped, moved or unplaced. */
export function bone({ state = 'open', kind = '' }, h) {
  const y = (f) => (h * f).toFixed(1);
  const lip = Math.min(h * 0.24, 11).toFixed(1);
  const low = (h - Math.min(h * 0.24, 11)).toFixed(1);
  const body = `M9 1.5Q34 4 59 1.5Q67 1.5 66.5 6Q66 ${lip} 60 ${y(0.36)}Q57 ${y(0.5)} 60 ${y(0.64)}Q66 ${low} 66.5 ${h - 6}Q67 ${h - 1.5} 59 ${h - 1.5}Q34 ${h - 4} 9 ${h - 1.5}Q1 ${h - 1.5} 1.5 ${h - 6}Q2 ${low} 8 ${y(0.64)}Q11 ${y(0.5)} 8 ${y(0.36)}Q2 ${lip} 1.5 6Q1 1.5 9 1.5Z`;
  const svg = (inner) => `<svg class="bone" viewBox="0 0 68 ${h}" height="${h}" aria-hidden="true">${inner}</svg>`;
  const outline = (more) => `<path d="${body}" fill="none" stroke="var(--bone)" ${more}/>`;
  if (state === 'moved') return svg(outline('stroke-width="1.5" opacity=".45" transform="translate(-3 0)"') + outline('stroke-width="1.5" opacity=".8" transform="translate(3 0)"'));
  if (state === 'unplaced') return svg(outline('stroke-width="2" stroke-dasharray="5 4"'));
  if (kind === 'event') return svg(`<rect x="11" y="1" width="46" height="${h - 2}" rx="2" fill="var(--bone)"${state === 'done' ? ' fill-opacity=".3"' : ''}/><circle cx="34" cy="${Math.min(9, h / 4)}" r="${h < 24 ? 2 : 3.5}" fill="var(--film)"/><circle cx="34" cy="${h - Math.min(9, h / 4)}" r="${h < 24 ? 2 : 3.5}" fill="var(--film)"/>`);
  if (state === 'done') return svg(`<path d="${body}" fill="var(--bone)" fill-opacity=".3"/>`);
  const rim = `<path d="M5 4.2Q34 7 63 4.2M5 ${h - 4.2}Q34 ${h - 7} 63 ${h - 4.2}" fill="none" stroke="var(--bone)" stroke-linecap="round"`;
  const clear = `<path d="${body}" fill="url(#thin)"/>${rim} stroke-width="7" stroke-opacity=".3"/>${rim} stroke-width="3"/>${outline('stroke-width="1" stroke-opacity=".55"')}`;
  if (state !== 'skipped') return svg(clear);
  const c = h / 2; // a break right through
  return svg(`<mask id="break${h}"><rect width="68" height="${h}" fill="#fff"/><path d="M-2 ${c + 5}L16 ${c - 5}L29 ${c + 5}L43 ${c - 5}L70 ${c + 4}" fill="none" stroke="#000" stroke-width="7"/></mask><g mask="url(#break${h})">${clear}</g>`);
}
