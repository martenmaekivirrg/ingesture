// The ways through the app that every browser test shares.
import { expect } from '@playwright/test';

/** The row of a block, or of a goal's step. */
export const row = (page, id) => page.locator(`.place .roll li[data-id="${id}"]`);
export const status = (page) => page.locator('#status');
export const panel = (page) => page.locator('#block');

const rowNamed = (page, title) => page.locator('.place .roll li[data-id] .row').filter({ has: page.locator('.title').getByText(title, { exact: true }) });

/** Puts a block in focus by the name on its row; a gym or cardio block then has the screen. */
export async function openBlock(page, title) {
  const button = rowNamed(page, title);
  if (await button.getAttribute('aria-expanded') !== 'true') await button.click();
  await expect(page.locator('.place #block')).toHaveCount(1); // a draft's has nothing in it to see
}

/** Moves the block in focus with the full form: any day, any time. */
export async function moveTo(page, day, time) {
  if (await page.locator('#move-form').isHidden()) {
    if (await page.locator('#quick-time').isVisible()) await page.selectOption('#quick-time', 'other');
    else await page.click('#quick-move');
  }
  if (await page.locator('#move-date').isVisible()) await page.fill('#move-date', day);
  else await page.selectOption('#move-day', day);
  if (time !== undefined) await page.fill('#move-start', time);
  await page.click('#move-send');
}

export async function openWeek(page) {
  await page.click('#nav-out');
  await expect(page.locator('#week-view')).toBeVisible();
}

/** Opens a day in the week, from the day or from the week. */
export async function openDay(page, day) {
  if (await page.locator('#week-view').isHidden()) await openWeek(page);
  await page.locator(`.week-day[data-day="${day}"] > .line`).click();
  await expect(page.locator(`.week-day[data-day="${day}"] #day`)).toBeVisible();
}

export async function openGoals(page) {
  if (await page.locator('#week-view').isHidden()) await openWeek(page);
  await page.click('#agenda-toggle');
  await page.click('#open-goals');
  await expect(page.locator('#goals-view')).toBeVisible();
}

export async function openChat(page) {
  if (await page.locator('#chat').isHidden()) await page.click('#nav-chat');
  await expect(page.locator('#chat')).toBeVisible();
}

export async function say(page, text) {
  await openChat(page);
  await page.fill('#text', text);
  await page.click('#send');
}

/** A message in the conversation. */
export const message = (page, text) => page.locator('#talk > li', { hasText: text });

/** The month, from the day or from the week. */
export async function openMonth(page) {
  if (await page.locator('#week-view').isHidden()) await openWeek(page);
  await page.click('#subline button');
  await expect(page.locator('#month-view')).toBeVisible();
}

/** The year, from the day, the week or the month. */
export async function openYear(page) {
  if (await page.locator('#month-view').isHidden()) await openMonth(page);
  await page.click('#headline button');
  await expect(page.locator('#year-view')).toBeVisible();
}

/** Signs in to the calendar in Settings, whatever view is open, and closes Settings. */
export async function signIn(page) {
  await page.locator('#open-settings').dispatchEvent('click'); // its button is on the day only; a rejected token opens it anywhere
  await page.fill('#calendar-email', 'me@example.test');
  await page.fill('#calendar-password', 'right');
  await page.click('#calendar-sign-in');
  await expect(page.locator('#calendar-sign-out')).toBeVisible();
  await page.click('#close-settings');
}

/** The phone's own text size, in per cent; call it before the page opens. */
export const textSize = (page, percent) => page.addInitScript((p) => {
  addEventListener('DOMContentLoaded', () => { document.documentElement.style.fontSize = `${p}%`; });
}, percent);
