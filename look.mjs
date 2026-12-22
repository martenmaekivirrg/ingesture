// Five colour themes (app.css). They change colours only; every state also has its shape and words.

export const LOOKS = [['xray', 'X-ray'], ['evening', 'Evening'], ['fluoro', 'Fluoro'], ['magenta', 'Magenta'], ['daylight', 'Daylight']];
const KEEP = 'ingesture-look';
const root = document.documentElement;
const PICTURE = '<svg viewBox="0 0 48 64" aria-hidden="true"><path d="M7 11Q24 13 41 11Q38 20 41 29Q24 27 7 29Q10 20 7 11Z" fill="var(--bone)" fill-opacity=".35" stroke="var(--bone)" stroke-width="2.5" stroke-linejoin="round"/><path d="M3 38H45" stroke="var(--now)" stroke-width="2.5"/><rect x="11" y="46" width="26" height="10" rx="1.5" fill="var(--bone)"/></svg>';
// The grain of the film: noise drawn once by the browser, so there is no image to load.
const GRAIN = '<svg xmlns="http://www.w3.org/2000/svg" width="220" height="220"><filter id="g"><feTurbulence type="fractalNoise" baseFrequency=".9" numOctaves="2" seed="4"/><feColorMatrix values="0 0 0 0 .5  0 0 0 0 .55  0 0 0 0 .6  0 0 0 .5 -.12"/></filter><rect width="220" height="220" filter="url(#g)"/></svg>';

export function createLook(box) {
  root.style.setProperty('--grain', `url("data:image/svg+xml,${encodeURIComponent(GRAIN)}")`);
  const buttons = LOOKS.map(([id, name]) => {
    const b = document.createElement('button');
    b.type = 'button';
    const film = document.createElement('span');
    film.dataset.look = id;
    film.innerHTML = PICTURE;
    b.append(film, name);
    b.addEventListener('click', () => {
      wear(id);
      try { localStorage.setItem(KEEP, id); } catch { /* it lasts until the app is closed */ }
    });
    return b;
  });
  function wear(id) {
    const look = LOOKS.some(([x]) => x === id) ? id : LOOKS[0][0];
    root.dataset.look = look;
    LOOKS.forEach(([x], i) => buttons[i].setAttribute('aria-pressed', String(x === look)));
    // The phone's own bar at the top takes the colour of the film.
    document.querySelector('meta[name="theme-color"]').content = getComputedStyle(root).getPropertyValue('--film').trim();
  }
  box.replaceChildren(...buttons);
  wear(root.dataset.look);
}
