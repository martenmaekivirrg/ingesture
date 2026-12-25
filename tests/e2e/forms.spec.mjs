// The forms, the row of buttons and the questions under a block.
import { test, expect } from '@playwright/test';
import { pretendService } from './service.mjs';
import { row, openBlock, openDay, openWeek, status } from './ui.mjs';

const TODAY = '2026-12-23';
const NEXT = '2026-12-24';
const at = (day, start, end) => ({ start: `${day}T${start}`, end: `${day}T${end}` });
const fileOf = (day, lines) => ['---', `date: ${day}`, 'revision: 1', '---', ...lines, ''].join('\n');
const FILES = { [`schedule/2026/12-Dec/${TODAY}.md`]: fileOf(TODAY, ['- [ ] 17:00–18:00 Climbing %%id:e2 routine:climbing%%']) };
const EVENTS = [
  { id: 'climb', title: 'Climbing', ...at(TODAY, '18:30', '19:30'), block: `${TODAY}/e2` },
  { id: 'dentist', title: 'Dentist', ...at(TODAY, '15:00', '15:30') },
  { id: 'choir_20261223', title: 'Choir', ...at(TODAY, '13:00', '14:00'), repeats: true },
  { id: 'film', title: 'Film', ...at(NEXT, '20:00', '22:00') },
];
const CHOIR = 'cal-choir_20261223';

async function open(page, { events = EVENTS, files = FILES } = {}) {
  const service = await pretendService(page, { events, files });
  await page.goto('/');
  await expect(timeOf(page, 'e2')).toHaveText('18:30');
  return service;
}
const timeOf = (page, id) => row(page, id).locator('.time');
const choices = (page) => page.locator('#choices button');
const field = (page, name) => page.locator(`#event-${name}`);
async function openEdit(page, title) {
  await openBlock(page, title);
  await page.click('#block-edit');
  await expect(field(page, 'form')).toBeVisible();
}
async function openMove(page, title) {
  await openBlock(page, title);
  await page.selectOption('#quick-time', 'other');
  await expect(page.locator('#move-form')).toBeVisible();
}

test.beforeEach(async ({ page, context }) => {
  await context.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.abort());
  await page.clock.install({ time: new Date(`${TODAY}T10:00:00Z`) }); // 12:00 in Tallinn
});

test.describe('questions about a repeating event', () => {
  test('to another day there is one answer, so it goes at once', async ({ page }) => {
    const service = await open(page);
    await openBlock(page, 'Choir');
    await page.click('#quick-tomorrow');
    await expect(status(page)).toHaveText('Choir moved to tomorrow, only this one');
    await expect(choices(page)).toHaveCount(0);
    await expect.poll(() => service.sent.length).toBe(1);
    expect(service.sent[0]).toMatchObject({ kind: 'move', scope: 'one', ...at(NEXT, '13:00', '14:00') });
    await page.click('#undo');
    await expect(timeOf(page, CHOIR)).toHaveText('13:00');
  });

  test('each says what it is about, and has Cancel', async ({ page }) => {
    const service = await open(page);
    await openBlock(page, 'Choir');
    await page.click('#block-skip');
    await expect(status(page)).toHaveText('Remove Choir: only this one, or all?');
    await expect(choices(page)).toHaveText(['Only this one', 'All', 'Cancel']);
    await choices(page).last().click();
    await expect(status(page)).toHaveText(''); // he said so himself
    await expect(row(page, CHOIR).locator('.row')).toBeFocused();
    await page.selectOption('#quick-time', '16:00');
    await page.click('#quick-move');
    await expect(status(page)).toHaveText('Move Choir: only this one, or all?');
    await choices(page).last().click();
    await expect(timeOf(page, CHOIR)).toHaveText('13:00');
    await page.click('#block-edit');
    await field(page, 'place').fill('Church');
    await page.click('#event-send');
    await expect(status(page)).toHaveText('Change Choir: only this one, or all?');
    await choices(page).last().click();
    await expect(field(page, 'place')).toHaveValue('Church');
    expect(service.sent).toEqual([]);
  });

  test('left without an answer, it says that nothing was done', async ({ page }) => {
    const service = await open(page);
    await openBlock(page, 'Choir');
    await page.selectOption('#quick-time', '16:00');
    await page.click('#quick-move');
    await expect(timeOf(page, CHOIR)).toHaveText('16:00');
    await openBlock(page, 'Dentist');
    await expect(status(page)).toHaveText('Choir was not moved.');
    await expect(timeOf(page, CHOIR)).toHaveText('13:00');
    await openBlock(page, 'Choir');
    await page.click('#block-skip');
    await page.keyboard.press('Escape');
    await expect(status(page)).toHaveText('Choir was not removed.');
    await openEdit(page, 'Choir');
    await field(page, 'place').fill('Church');
    await page.click('#event-send');
    await page.keyboard.press('Escape');
    await expect(status(page)).toHaveText('Choir was not changed.');
    expect(service.sent).toEqual([]);
  });

  test('what comes next has a message of its own, and that one stands', async ({ page }) => {
    const service = await open(page);
    await openBlock(page, 'Choir');
    await page.click('#block-skip');
    await page.click('#quick-tomorrow');
    await expect(status(page)).toHaveText('Choir moved to tomorrow, only this one');
    await expect.poll(() => service.sent.length).toBe(1);
  });
});

test.describe('his words stay on the phone', () => {
  test('of a new event, per day, also after a reload, until it is added', async ({ page }) => {
    const service = await open(page);
    await page.click('#new-event');
    await field(page, 'title').fill('Dentist with Dr Tamm');
    await field(page, 'start').fill('16:10');
    await openBlock(page, 'Dentist'); // his thumb slipped
    await page.keyboard.press('Escape');
    await page.click('#new-event');
    await expect(field(page, 'title')).toHaveValue('Dentist with Dr Tamm');
    await page.reload();
    await expect(timeOf(page, 'e2')).toHaveText('18:30');
    await openDay(page, NEXT);
    await page.click('#new-event');
    await expect(field(page, 'title')).toHaveValue(''); // another day
    await page.click('#nav-out');
    await page.click('#nav-out');
    await page.click('#new-event');
    await expect(field(page, 'title')).toHaveValue('Dentist with Dr Tamm');
    await expect(field(page, 'start')).toHaveValue('16:10');
    await expect(field(page, 'end')).toHaveValue('17:10');
    await field(page, 'start').fill('16:20'); // the end still goes along
    await expect(field(page, 'end')).toHaveValue('17:20');
    await page.click('#event-send');
    await expect.poll(() => service.sent.length).toBe(1);
    expect(service.sent[0]).toMatchObject({ title: 'Dentist with Dr Tamm', ...at(TODAY, '16:20', '17:20') });
    await page.click('#new-event');
    await expect(field(page, 'title')).toHaveValue('');
  });

  test('of an edit, per event, on top of what the event says now', async ({ page }) => {
    const service = await open(page);
    await openEdit(page, 'Dentist');
    await field(page, 'place').fill('Long Street 14');
    await openEdit(page, 'Choir');
    await expect(field(page, 'place')).toHaveValue('');
    await service.outside('dentist', { title: 'Dentist B' });
    await page.reload();
    await openEdit(page, 'Dentist B');
    await expect(field(page, 'title')).toHaveValue('Dentist B');
    await expect(field(page, 'place')).toHaveValue('Long Street 14');
    await page.click('#event-cancel');
    await page.click('#block-edit');
    await expect(field(page, 'place')).toHaveValue('');
  });

  test('what was changed in Google since he wrote is said before he saves over it', async ({ page }) => {
    const service = await open(page, { events: [...EVENTS.filter((e) => e.id !== 'dentist'), { ...EVENTS[1], description: 'Bring the card', place: 'Clinic' }] });
    const note = page.locator('#event-error');
    await openEdit(page, 'Dentist');
    await field(page, 'text').fill('Bring the card and the x-ray');
    await openBlock(page, 'Choir');
    await openEdit(page, 'Dentist');
    await expect(note).toHaveText(''); // nothing has changed there
    await service.outside('dentist', { description: 'Bring the card. NEW ADDRESS: Long Street 14', place: 'Long Street 14' });
    await openBlock(page, 'Choir');
    await page.reload();
    await openEdit(page, 'Dentist');
    await expect(field(page, 'place')).toHaveValue('Long Street 14'); // he did not write there
    await expect(field(page, 'text')).toHaveValue('Bring the card and the x-ray');
    const DESCRIPTION = 'The description was changed in Google after you wrote this. Saving replaces it.';
    await expect(note).toHaveText(DESCRIPTION);
    await field(page, 'text').fill('Bring the card and both x-rays');
    await field(page, 'title').fill('Dentist B');
    await expect(note).toHaveText(DESCRIPTION);
    await openBlock(page, 'Choir');
    await service.outside('dentist', { title: 'Dentist, Dr Tamm' });
    await page.reload();
    await openEdit(page, 'Dentist, Dr Tamm');
    await expect(field(page, 'title')).toHaveValue('Dentist B');
    await expect(note).toHaveText('The name and the description were changed in Google after you wrote this. Saving replaces them.');
    await field(page, 'title').fill('Dentist, Dr Tamm'); // that one he takes over
    await expect(note).toHaveText(DESCRIPTION);
    await page.click('#event-send');
    await expect.poll(() => service.sent.length).toBe(1);
    expect(service.sent[0]).toMatchObject({ kind: 'edit', description: 'Bring the card and both x-rays' });
    await openEdit(page, 'Dentist, Dr Tamm');
    await expect(note).toHaveText('');
  });

  test('of a new event with its end, also when that is as it was first', async ({ page }) => {
    await open(page);
    await page.click('#new-event');
    await field(page, 'title').fill('Haircut');
    const end = await field(page, 'end').inputValue();
    await field(page, 'end').fill('23:00');
    await field(page, 'end').fill(end);
    await field(page, 'start').fill('12:20');
    await openBlock(page, 'Dentist');
    await page.keyboard.press('Escape');
    await page.click('#new-event');
    await expect(field(page, 'start')).toHaveValue('12:20');
    await expect(field(page, 'end')).toHaveValue(end);
  });

  test('what he adds in the form of a refused change too, until he cancels it', async ({ page }) => {
    const service = await open(page);
    await openEdit(page, 'Dentist');
    await field(page, 'place').fill('Refused Street');
    service.fail('bad');
    await page.click('#event-send');
    await expect(status(page)).toHaveText('That text is too long for the calendar.');
    service.fail(null);
    await field(page, 'text').fill('Second floor');
    await openBlock(page, 'Choir');
    await page.reload();
    const line = page.locator('#refusals button');
    await line.click();
    await expect(field(page, 'place')).toHaveValue('Refused Street');
    await expect(field(page, 'text')).toHaveValue('Second floor');
    await expect(page.locator('#event-error')).toHaveText('');
    await field(page, 'place').fill(''); // not that one after all
    await page.keyboard.press('Escape');
    await line.click();
    await expect(field(page, 'place')).toHaveValue('');
    await expect(field(page, 'text')).toHaveValue('Second floor');
    await page.click('#event-cancel');
    await expect(line).toHaveCount(0);
    expect(await page.evaluate(() => localStorage.getItem('ingesture.event-words'))).toBe(null);
    await openEdit(page, 'Dentist');
    await expect(field(page, 'text')).toHaveValue('');
  });

  test('nothing typed, nothing kept; signing out empties them', async ({ page }) => {
    await open(page);
    await page.click('#new-event');
    await page.keyboard.press('Escape');
    const kept = () => page.evaluate(() => localStorage.getItem('ingesture.event-words'));
    expect(await kept()).toBe(null);
    await page.click('#new-event');
    await field(page, 'title').fill('Haircut');
    expect(await kept()).toContain('Haircut');
    await field(page, 'title').fill('');
    expect(await kept()).toBe(null);
    await field(page, 'title').fill('Haircut');
    await page.keyboard.press('Escape');
    await page.click('#open-look');
    await page.click('#open-settings');
    await page.getByRole('button', { name: /sign out/i }).click();
    await expect.poll(kept).toBe(null);
  });

  test('the words of a refused edit win over kept ones, and saving them ends both', async ({ page }) => {
    const service = await open(page);
    await openEdit(page, 'Dentist');
    await field(page, 'place').fill('Refused Street');
    service.fail('bad');
    await page.click('#event-send');
    await expect(status(page)).toHaveText('That text is too long for the calendar.');
    await page.keyboard.press('Escape'); // the line has them
    await openEdit(page, 'Dentist');
    await field(page, 'place').fill('Kept Street');
    await page.keyboard.press('Escape');
    service.fail(null);
    await page.locator('#refusals button').click();
    await expect(field(page, 'place')).toHaveValue('Refused Street');
    await page.click('#event-send');
    await expect.poll(() => service.events.get('dentist').place).toBe('Refused Street');
    await openEdit(page, 'Dentist');
    await expect(field(page, 'place')).toHaveValue('Refused Street');
  });
});

test.describe('the Move form', () => {
  test('takes any day ahead for what is in Google', async ({ page }) => {
    const service = await open(page);
    await openMove(page, 'Dentist');
    const date = page.locator('#move-date');
    await expect(date).toBeFocused();
    await expect(date).toHaveValue(TODAY);
    await expect(page.locator('#move-day')).toBeHidden();
    await date.fill('2027-03-24');
    await expect(page.getByLabel('Day: Wed 24.3.2027')).toBeVisible();
    await page.click('#move-send');
    await expect.poll(() => service.sent.length).toBe(1);
    expect(service.sent[0]).toMatchObject(at('2027-03-24', '15:00', '15:30'));
    await expect(status(page)).toHaveText('Dentist moved to Wed 24.3.2027 15:00');
  });

  test('an earlier day is for his own events, not for a plan', async ({ page }) => {
    const service = await open(page);
    await openMove(page, 'Climbing');
    const date = page.locator('#move-date');
    await expect(date).toHaveAttribute('min', TODAY);
    await date.fill('2026-12-22');
    await page.click('#move-send');
    await expect(page.locator('#move-error')).toHaveText('That day has passed.');
    await expect(date).toBeFocused();
    await expect(date).toHaveAttribute('aria-invalid', 'true');
    await date.fill(NEXT);
    await expect(page.locator('#move-error')).toHaveText('');
    await openMove(page, 'Dentist');
    await expect(date).toHaveAttribute('min', '');
    await date.fill('2026-12-21');
    await page.click('#move-send');
    await expect.poll(() => service.sent.length).toBe(1);
    expect(service.sent[0]).toMatchObject(at('2026-12-21', '15:00', '15:30'));
  });

  test('a short year says so', async ({ page }) => {
    const service = await open(page);
    await openMove(page, 'Dentist');
    const date = page.locator('#move-date');
    await date.fill('0027-01-15'); // as Chrome has it when he types 27
    await page.click('#move-send');
    await expect(page.locator('#move-error')).toHaveText('Check the year.');
    await expect(date).toBeFocused();
    expect(service.sent).toEqual([]);
  });

  test('without a day it says so', async ({ page }) => {
    const service = await open(page);
    await openMove(page, 'Dentist');
    await page.locator('#move-date').fill('');
    await page.click('#move-send');
    await expect(page.locator('#move-error')).toHaveText('Choose a day, a start and an end.');
    await expect(page.locator('#move-date')).toBeFocused();
    expect(service.sent).toEqual([]);
  });

  test('Cancel goes back to the quick row', async ({ page }) => {
    const service = await open(page);
    await openMove(page, 'Dentist');
    await page.locator('#move-date').fill('2027-03-24');
    await page.click('#move-cancel');
    await expect(page.locator('#move-form')).toBeHidden();
    await expect(page.locator('#quick-time')).toBeFocused();
    await expect(page.locator('#quick-time')).not.toHaveValue('other');
    await expect(page.locator('#block-skip')).toBeVisible();
    await openMove(page, 'Dentist'); // it opens again
    await expect(page.locator('#move-date')).toHaveValue(TODAY);
    expect(service.sent).toEqual([]);
  });

  test('what is wrong is not under the footer', async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 560 });
    await open(page);
    await openMove(page, 'Dentist');
    await page.fill('#move-end', '14:00');
    await page.locator('#move-end').evaluate((e) => { const roll = e.closest('.roll'); roll.scrollTop += e.getBoundingClientRect().bottom - roll.getBoundingClientRect().bottom + 2; }); // the last thing in sight
    await page.keyboard.press('Enter');
    await expect(page.locator('#move-error')).toHaveText('It ends before it starts.');
    const room = await page.locator('#move-error').evaluate((e) => {
      const [error, roll] = [e.getBoundingClientRect(), e.closest('.roll').getBoundingClientRect()];
      return Math.min(error.top - roll.top, roll.bottom - error.bottom);
    });
    expect(room).toBeGreaterThanOrEqual(0);
  });
});

test('Tomorrow is only for today and what has passed', async ({ page }) => {
  await open(page, { events: [...EVENTS, { id: 'trip', title: 'Trip', ...at('2026-12-27', '10:00', '12:00') }] });
  await openBlock(page, 'Dentist');
  await expect(page.locator('#quick-tomorrow')).toBeVisible();
  await page.keyboard.press('Escape');
  await openDay(page, '2026-12-27');
  await openBlock(page, 'Trip');
  await expect(page.locator('#quick-move')).toBeVisible();
  await expect(page.locator('#quick-tomorrow')).toBeHidden();
});

test('the buttons under a block: one row, and Remove a little apart', async ({ page }) => {
  await open(page);
  for (const width of [360, 412]) {
    await page.setViewportSize({ width, height: 760 });
    for (const title of ['Dentist', 'Climbing']) {
      await openBlock(page, title);
      const boxes = await page.locator('#block-do').evaluate((row) => [...row.children].filter((b) => b.checkVisibility())
        .map((b) => ({ id: b.id, ...b.getBoundingClientRect().toJSON() })));
      expect(boxes).toHaveLength(5);
      expect(new Set(boxes.map((b) => Math.round(b.top))).size, `${title} at ${width}`).toBe(1);
      expect(boxes.slice(0, 3).map((b) => b.id)).toEqual(['quick-time', 'quick-move', 'quick-tomorrow']);
      const i = boxes.findIndex((b) => b.id === 'block-skip');
      expect(boxes[i].left - boxes[i - 1].right).toBeGreaterThanOrEqual(8);
      expect(boxes[i + 1].left - boxes[i].right).toBeGreaterThanOrEqual(8);
      expect(boxes.at(-1).right).toBeLessThanOrEqual(width);
      for (const b of boxes) expect(Math.min(b.width, b.height)).toBeGreaterThanOrEqual(44);
    }
  }
});

test('with the keyboard open the form has the room, and its button works', async ({ page }) => {
  const service = await open(page);
  const inSight = (id) => page.locator(id).evaluate((e) => {
    const [box, roll] = [e.getBoundingClientRect(), e.closest('.roll').getBoundingClientRect()];
    return box.top >= roll.top - 1 && box.bottom <= roll.bottom + 1;
  });
  await page.click('#new-event');
  for (const height of [440, 520]) {
    await page.setViewportSize({ width: 360, height });
    await expect(page.locator('#nav-chat')).toBeHidden();
    expect((await page.locator('#top').boundingBox()).height).toBeLessThan(75);
    await expect.poll(() => inSight('#event-title')).toBe(true);
    await expect.poll(() => inSight('#event-send')).toBe(true);
  }
  await page.setViewportSize({ width: 360, height: 440 });
  await field(page, 'title').fill('Haircut');
  await page.click('#event-send');
  await expect.poll(() => service.sent.length).toBe(1);
  await expect(page.locator('#nav-chat')).toBeVisible();

  await openEdit(page, 'Dentist');
  await field(page, 'text').focus();
  await expect(page.locator('#nav-chat')).toBeHidden(); // a large field is one too
  await expect.poll(() => inSight('#event-text')).toBe(true);
});

test('the line says when the guests get an email', async ({ page }) => {
  await open(page, { events: [...EVENTS, { id: 'dinner', title: 'Dinner', ...at(TODAY, '16:00', '17:00'), guests: 2 }] });
  await openBlock(page, 'Dinner');
  await page.getByLabel('Email the guests').check();
  await page.click('#quick-tomorrow');
  await expect(status(page)).toHaveText('Dinner moved to tomorrow 16:00, guests get an email');
  await page.click('#undo');
  await openBlock(page, 'Dinner');
  await page.click('#block-skip');
  await expect(status(page)).toHaveText('Dinner removed');
});

test('New event names its day on the button when that is not today', async ({ page }) => {
  await open(page);
  await page.click('#new-event');
  await expect(field(page, 'send')).toHaveText('Add');
  await page.keyboard.press('Escape');
  await openWeek(page);
  await openDay(page, NEXT);
  await page.click('#new-event');
  await expect(field(page, 'send')).toHaveText('Add on Thu 24');
});

test.describe('with the keyboard, after a change', () => {
  const press = async (page, id) => { await page.locator(id).focus(); await page.keyboard.press('Enter'); };
  const rowButton = (page, id) => row(page, id).locator('.row');
  const DENTIST = 'cal-dentist';

  test('the focus is on the row of the block', async ({ page }) => {
    await open(page);
    await openMove(page, 'Dentist');
    await page.fill('#move-start', '16:00');
    await press(page, '#move-send');
    await expect(timeOf(page, DENTIST)).toHaveText('16:00');
    await expect(rowButton(page, DENTIST)).toBeFocused();
    await press(page, '#undo');
    await expect(timeOf(page, DENTIST)).toHaveText('15:00');
    await expect(rowButton(page, DENTIST)).toBeFocused();
  });

  test('when that has gone, on the next one; Undo brings it back', async ({ page }) => {
    await open(page);
    for (const button of ['#quick-tomorrow', '#block-skip']) {
      await openBlock(page, 'Dentist');
      await press(page, button);
      await expect(row(page, DENTIST)).toHaveCount(0);
      await expect(rowButton(page, 'e2')).toBeFocused();
      await press(page, '#undo');
      await expect(rowButton(page, DENTIST)).toBeFocused();
    }
    await openBlock(page, 'Choir');
    await press(page, '#block-skip');
    await expect(choices(page).first()).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(row(page, CHOIR)).toHaveCount(0);
    await expect(rowButton(page, DENTIST)).toBeFocused();
  });

  test('in a day with nothing left, on New event', async ({ page }) => {
    await open(page);
    await openDay(page, NEXT);
    await openBlock(page, 'Film');
    await press(page, '#block-skip');
    await expect(row(page, 'cal-film')).toHaveCount(0);
    await expect(page.locator('#new-event')).toBeFocused();
  });

  test('a new event taken back leaves it on New event', async ({ page }) => {
    await open(page);
    await page.click('#new-event');
    await field(page, 'title').fill('Haircut');
    await press(page, '#event-send');
    await expect(status(page)).toContainText('Haircut added');
    await press(page, '#undo');
    await expect(status(page)).toContainText('Haircut is gone again');
    await expect(page.locator('#new-event')).toBeFocused();
  });
});

test.describe('refusals', () => {
  test('one that comes at once is said once', async ({ page }) => {
    const service = await open(page);
    await page.evaluate(() => {
      window.said = [];
      for (const id of ['refusals', 'status']) {
        const e = document.getElementById(id);
        new MutationObserver(() => { if (e.textContent) window.said.push(id + ': ' + e.textContent); }).observe(e, { childList: true, characterData: true, subtree: true });
      }
    });
    service.fail('refused');
    await openBlock(page, 'Dentist');
    await page.click('#block-skip');
    await expect(status(page)).toHaveText('Dentist is not yours to change.');
    await page.clock.runFor(1000);
    expect((await page.evaluate(() => window.said)).filter((t) => t.includes('not yours'))).toEqual(['status: Dentist is not yours to change.']);
    await expect(page.locator('#refusals button')).toHaveCount(0);
  });

  test('many leave room for the day, and OK leaves the focus on the next', async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 640 });
    const names = ['Alpha', 'Bravo', 'Cello', 'Delta', 'Eagle', 'Fever', 'Gamma'];
    const service = await open(page, { events: [...EVENTS, ...names.map((title, i) => ({ id: title, title, ...at(TODAY, `${14 + i}:00`, `${14 + i}:30`) }))] });
    service.offline(true);
    for (const title of names) {
      await openBlock(page, title);
      await page.click('#block-skip');
      await expect(status(page)).toContainText(title + ' removed');
    }
    await page.reload();
    service.offline(false);
    service.fail('refused');
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await page.clock.runFor(61000);
    const lines = page.locator('#refusals button');
    await expect(lines).toHaveCount(names.length);
    expect((await page.locator('#refusals').boundingBox()).height).toBeLessThanOrEqual(256);
    await lines.first().focus();
    await page.keyboard.press('Enter');
    await expect(lines).toHaveCount(names.length - 1);
    await expect(lines.first()).toBeFocused();
    for (let left = names.length - 1; left; left--) { await page.keyboard.press('Enter'); await expect(lines).toHaveCount(left - 1); }
    await expect(page.locator('#new-event')).toBeFocused();
  });
});
