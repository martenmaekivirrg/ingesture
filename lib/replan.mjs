// Repairs a day around a change: he has moved a block, or tapped Done, and the rest has to fit again.
// A pure function that imports nothing: the planner in the vault uses an identical copy of this file.
//
// What it needs to be told:
// - `movable` is false for everything only he moves: calendar events, events he asked for, evening
//   routines, what has begun or is over. Those stay where they are, even when something lies on them.
// - A block that is not placed (`unplaced`, or without a start) is only given a place when it is `movable`.
// - A block that is done has its real `end` and in `long` the minutes it was planned for. The
//   difference says that he was early, and only then do the blocks after it start earlier.
//
// - `was` is where the block he moved (`own`) stood before; what it lies on now moves there first.
//
// Times go in and come out as HH:MM; inside they are minutes from midnight. A day runs from five in
// the morning, or from when he is up if that is earlier, to the same time the next morning: 00:10 is late
// in the evening, 1450. New places end by midnight.

export const DEFAULTS = { until: '23:00', pr: 3, pcStop: '20:45', buffer: 15, gap: 30, reading: 30, digest: 90 };

const { buffer: BUFFER, gap: GAP, reading: READING, digest: DIGEST } = DEFAULTS;
const EARLIEST = 7 * 60; // for a new place, when the day doesn't say when he is up
const DAY_STARTS = 5 * 60;
const MIDNIGHT = 24 * 60;
const MEAL_EARLIER = 30; // a meal is not pulled further forward than this

// What an arrangement costs. The cheapest one wins.
const COST = { out: 1000, order: 40, follower: 200, asked: 3, win: 60, buffer: 5, touching: 40, empty: 0.5, wait: 2, meal: 800, skipped: 300 };
const FREED_FARTHER = 120; // the place his move set free may be so many minutes farther away than the nearest one
const OTHERWISE = 2000; // and any place outside the one his move set free after those inside it
const LAST_RESORT = 5000; // when choosing a place: any other place comes before a skipped block's

const toMin = (t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3));
const PC_STOP = toMin(DEFAULTS.pcStop);
const toClock = (m) => `${String(Math.floor(m / 60) % 24).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
const up = (m, step) => Math.ceil(m / step) * step;
const overlaps = (a, b) => a.s < b.e && b.s < a.e;
const empty = (min) => (min >= GAP ? min * COST.empty : 0); // room left empty only counts from a real gap on
const priority = (b) => b.pr ?? DEFAULTS.pr;

/** `{ start, end }` in minutes of the day; `clock` reads one time. */
function span(clock, { start, end, long }) {
  const s = clock(start);
  let e = end ? clock(end) : s + long;
  if (e < s) e += MIDNIGHT;
  return { s, e };
}

function readDay({ now, until, wake, bar, home, away }, next, was) {
  const starts = Math.min(DAY_STARTS, wake ? toMin(wake) : DAY_STARTS);
  const clock = (t) => { const m = toMin(t); return m < starts ? m + MIDNIGHT : m; };
  const or = (t, other) => (t ? clock(t) : other);
  const from = next ? up(Math.max(clock(next), or(now, 0)), 5) : null; // where the first block after a Done may start
  const ends = clock(until || DEFAULTS.until);
  return {
    clock,
    from,
    now: from ?? or(now, null), // a block that stands before this has to move
    soonest: from ?? (now ? clock(now) + 5 : 0), // and nothing is put before this
    ends, // for his own move
    until: Math.min(ends, MIDNIGHT), // for every new place
    wake: or(wake, null),
    home: or(home, null),
    bar: Boolean(bar),
    away: away ? span(clock, away) : null,
    starts: new Map(), // see `startsOf`
    freed: was ? span(clock, was) : null,
  };
}

/** The rules that only ask about the block and the day; those about other blocks are in `fits`. */
function allowed(day, b, s, e) {
  if (s < day.soonest || s < (day.wake ?? 0) || s < (day.home ?? 0) || e > day.until) return false;
  if (b.pc && e > PC_STOP) return false;
  if (b.training && day.bar) return false;
  return !(b.atHome && day.away && overlaps({ s, e }, day.away));
}

const tooSoon = (run, dinner) => run.s >= dinner.s && run.s < dinner.e + DIGEST;

/** When `x` ended before the change; not a number when that is not known. */
const endedBefore = (x) => x.before ?? (x.b.s === null ? NaN : x.b.s + x.b.long);

/**
 * Whether a run stands too soon after dinner because of this change. Not when he has just put it there
 * himself, nor when it stood as close before: it only moves when its wait has become shorter.
 */
function hurried(run, dinner) {
  if (!tooSoon(run, dinner)) return false;
  if (run.own) return dinner.s !== dinner.b.s;
  if (run.s !== run.b.s) return true;
  const waited = run.s - endedBefore(dinner);
  return !(waited >= 0 && run.s - dinner.e >= waited);
}

/** Whether two blocks cannot both stand where they are. */
const clash = (a, x) => overlaps(a, x) || Boolean((a.b?.run && x.b?.dinner && hurried(a, x)) || (a.b?.dinner && x.b?.run && hurried(x, a)));

/**
 * Whether `b` can stand at `s` between `items`. At its own old place it stays even against a rule
 * that this change has nothing to do with: a repair does not throw out what he has seen all day.
 */
function fits(day, b, s, items) {
  const at = { s, e: s + b.long, b };
  if (s === b.s ? s < (day.now ?? 0) : !allowed(day, b, at.s, at.e)) return false;
  for (const x of items) if (clash(at, x)) return false; // a plain loop: this runs most
  return true;
}

const leadOf = (b, items) => (b.after ? items.find((x) => x.b?.id === b.after) : undefined);
const onSkipped = (b, s, skipped) => s !== b.s && skipped.some((x) => overlaps(x, { s, e: s + b.long }));

/** The starts the day allows `b`, whatever else stands in it. Worked out once for each block. */
function startsOf(day, b) {
  if (!day.starts.has(b)) {
    const first = Math.max(day.soonest, day.wake ?? EARLIEST, day.home ?? 0);
    const starts = new Set();
    for (let m = up(first, 15); m + b.long <= day.until; m += 15) starts.add(m);
    if (day.from !== null) starts.add(day.from);
    if (b.s !== null) starts.add(b.s);
    day.starts.set(b, [...starts].filter((s) => fits(day, b, s, [])).sort((x, y) => x - y));
  }
  return day.starts.get(b);
}

/** Every place where `b` can stand, in the order of the day. */
function placesFor(day, b, items) {
  const lead = leadOf(b, items);
  const starts = startsOf(day, b);
  const all = !lead || starts.includes(lead.e) ? starts : [...starts, lead.e].sort((x, y) => x - y);
  return all.filter((s) => fits(day, b, s, items));
}

/** Whether going to `s` would bring a meal more than 30 minutes forward after a Done. Behind a block he moved himself it may. */
const tooEarly = (day, b, s) => day.from !== null && Boolean(b.meal) && b.s !== null && s < b.s - MEAL_EARLIER;

/** Whether `b` goes along when the block it follows, `lead`, has moved or ended at another time. */
function goesAlong(day, b, lead) {
  if (b.s === null) return true;
  if (!lead.changed || tooEarly(day, b, lead.e)) return false;
  // A Done moves nothing: only what stood right behind the planned end goes along.
  if (lead.done) return lead.planned !== lead.e && b.s <= lead.planned + BUFFER;
  // What he has put somewhere else himself stays an ordinary block.
  const ended = lead.own ? day.freed?.e : lead.b.s === null ? undefined : lead.b.s + lead.b.long;
  return !b.asked || ended === undefined || (b.s >= ended && b.s <= ended + BUFFER);
}

const inWindow = (b, s) => !b.win?.length || b.win.some((w) => s >= w.s && s + b.long <= w.e);

/** The place his move set free, for a block that is in the way now. A meal is not put far forward for it. */
const inFreed = (day, b, s) => day.freed !== null && b.s !== null && s >= day.freed.s && s + b.long <= day.freed.e
  && !(b.meal && s < b.s - MEAL_EARLIER) && (inWindow(b, s) || !inWindow(b, b.s));

/** Less than the usual pause between two neighbours, where one is wanted. */
function pauseCost(day, a, b) {
  const pause = b.s - a.e;
  if (pause >= BUFFER || (b.b?.after && b.b.after === a.b?.id) || (a.done && b.s === day.from)) return 0;
  return pause < 5 ? COST.touching : COST.buffer;
}

/** After a Done he is free at once, so every minute until the next block counts. */
const waitCost = (day, lastEnd, s) => (day.from !== null && lastEnd <= day.from ? (s - day.from) * COST.wait : 0);

/** What it costs that `b` stands at `s`, apart from its neighbours. `freed`: it took the place his move set free. */
function ownCost(b, s, skipped, freed) {
  if (s === b.s) return 0;
  let cost = b.s === null || freed ? 0 : Math.abs(s - b.s) * (b.asked ? COST.asked : 1);
  if (!inWindow(b, s)) cost += COST.win;
  if (b.meal && b.s !== null && s < b.s - MEAL_EARLIER) cost += COST.meal;
  if (onSkipped(b, s, skipped)) cost += COST.skipped;
  return cost;
}

/** Whether two blocks have changed places, other than by following or by taking the place that is free now. */
const counts = (x) => !x.wall && !x.along && !x.freed && x.b.s !== null;
const swapped = (a, x) => counts(a) && counts(x) && (x.b.s < a.b.s) !== (x.s < a.s);

/** The cheapest place for `b` while the `items` stay where they are, or null: `{ s, freed }`. `behind` wants to follow it. */
function cheapest(day, b, items, skipped, behind) {
  let best = null;
  const solid = items.filter(isSolid);
  const places = placesFor(day, b, items);
  const nearest = Math.min(...places.filter((s) => !onSkipped(b, s, skipped)).map((s) => Math.abs(s - b.s)));
  for (const s of places) {
    const freed = inFreed(day, b, s) && Math.abs(s - b.s) <= nearest + FREED_FARTHER;
    const at = { s, e: s + b.long, b, freed };
    let before = null;
    let after = null;
    let cost = ownCost(b, s, skipped, freed);
    for (const x of items) {
      if (x.e <= s && (!before || x.e > before.e)) before = x;
      if (x.s >= at.e && (!after || x.s < after.s)) after = x;
      if (swapped(at, x)) cost += COST.order;
    }
    // At the start of the place that is free now no pause is missing: another block stood there.
    if (before && !(freed && s === day.freed.s)) cost += pauseCost(day, before, at);
    if (after) cost += pauseCost(day, at, after);
    for (const f of behind) if (!fits(day, f, at.e, solid)) cost += COST.follower;
    if (onSkipped(b, s, skipped)) cost += LAST_RESORT;
    else if (!freed) cost += OTHERWISE;
    if (!best || cost < best.cost) best = { s, cost, freed };
  }
  return best;
}

const isSolid = (x) => x.wall || x.pinned;

function put(items, b, s, freed = false) {
  const x = { s, e: s + b.long, b, changed: s !== b.s, freed };
  items.push(x);
  return x;
}

/** What follows `x`, and what follows that. */
const tailOf = (x, items) => items.filter((y) => y.along === x).flatMap((y) => [y, ...tailOf(y, items)]);

/** What followed `x` is an ordinary block again, until it is brought along anew. */
function release(x, items) {
  for (const y of tailOf(x, items)) items.splice(items.indexOf(y), 1, { ...y, pinned: false, along: undefined });
}

/**
 * What follows `lead` goes to its end whenever that is allowed, and what follows that too. Blocks that
 * can move make room: they are taken out of `items` and returned.
 */
function bringAlong(day, lead, items, { blocks, skipped }, chain = new Set([lead.b])) {
  let evicted = [];
  for (const b of blocks.filter((f) => f.after && f.after === lead.b?.id && goesAlong(day, f, lead))) {
    const there = items.find((x) => x.b === b);
    if (chain.has(b) || there?.along === lead) continue;
    const tail = there ? tailOf(there, items) : [];
    const others = items.filter((x) => x !== there && !tail.includes(x));
    const solid = others.filter((x) => isSolid(x) || x === lead);
    let s = fits(day, b, lead.e, solid) ? lead.e : null;
    if (s !== null && onSkipped(b, s, skipped)) {
      // His free time is a last resort: the first free place after it comes before.
      const mayStand = [...others, ...blocks.filter((f) => f !== b && f.s !== null && !items.some((x) => x.b === f)).map((f) => ({ s: f.s, e: f.s + f.long, b: f }))];
      s = placesFor(day, b, mayStand).find((m) => m >= lead.e && !onSkipped(b, m, skipped)) ?? null;
    }
    if (s === null) continue;
    if (there) {
      release(there, items);
      items.splice(items.indexOf(there), 1);
    }
    const x = put(items, b, s);
    x.pinned = true;
    x.along = lead;
    if (!lead.wall) lead.pinned = true;
    for (const y of items.filter((i) => !isSolid(i) && clash(x, i))) {
      items.splice(items.indexOf(y), 1);
      evicted.push(y.b);
    }
    evicted.push(...bringAlong(day, x, items, { blocks, skipped }, new Set([...chain, b])));
  }
  evicted = [...new Set(evicted)].filter((b) => !items.some((x) => x.b === b));
  return evicted;
}

/** What would go along with `b`, and what follows that, among the `items`. */
function companions(day, b, items, found = []) {
  for (const x of items) {
    if (x.wall || x.b === b || found.includes(x) || x.b.after !== b.id || !goesAlong(day, x.b, { b, changed: true })) continue;
    found.push(x);
    companions(day, x.b, items, found);
  }
  return found;
}

/**
 * Gives each of `waiting` its cheapest place, the most important first. Returns those without one.
 * With `last`, only room that is left: a block set aside for the others does not push what follows it.
 */
function settle(day, waiting, items, parts, last = false) {
  const out = [];
  let queue = [...waiting];
  const isThere = (b) => items.some((x) => x.b === b);
  for (;;) {
    queue = queue.filter((b) => !isThere(b)).sort(byWeight);
    if (!queue.length) return out.filter((b) => !isThere(b));
    // What follows a block that waits too is placed after it.
    let i = 0;
    for (const seen = new Set(); !seen.has(i);) {
      seen.add(i);
      const lead = queue.findIndex((x) => x.id === queue[i].after);
      if (lead >= 0) i = lead;
    }
    const [b] = queue.splice(i, 1);
    // What follows it comes along, so that is not in its way.
    const company = last ? [] : companions(day, b, items);
    const others = items.filter((x) => !company.includes(x));
    const lead = leadOf(b, others);
    const direct = lead && !tooEarly(day, b, lead.e) && fits(day, b, lead.e, others) && !onSkipped(b, lead.e, parts.skipped);
    const place = direct && !(b.asked && b.s !== null) ? { s: lead.e } : cheapest(day, b, others, parts.skipped, parts.blocks.filter((f) => f.after === b.id));
    if (!place) { out.push(b); continue; }
    items.splice(0, items.length, ...others);
    queue.push(...bringAlong(day, put(items, b, place.s, place.freed), items, parts));
    for (const x of company) {
      if (isThere(x.b)) continue;
      if (fits(day, x.b, x.s, items)) put(items, x.b, x.s, x.freed);
      else queue.push(x.b);
    }
  }
}

const byWeight = (a, b) => priority(b) - priority(a) || Boolean(b.asked) - Boolean(a.asked) || (a.s ?? 0) - (b.s ?? 0) || a.i - b.i;
const byTime = (a, b) => a.s - b.s || a.e - b.e;

/** What stands, with everything that follows a block he moved or ended right behind it. */
function standing(day, parts) {
  const items = parts.walls.map((x) => ({ ...x }));
  for (const x of [...items]) bringAlong(day, x, items, parts);
  return items;
}

/** A block whose old place is free in the end goes back to it, with what follows it. */
function goBack(day, items, { blocks, skipped }) {
  for (let again = true; again;) {
    again = false;
    for (const x of items.filter((y) => !y.wall && y.changed && y.b.s !== null && !y.along?.changed)) {
      const tail = tailOf(x, items);
      const trial = items.filter((y) => y !== x && !tail.includes(y));
      if (!fits(day, x.b, x.b.s, trial)) continue;
      put(trial, x.b, x.b.s);
      // Each of those goes back too, or right behind it, or stays where it is; onto skipped time only as in `cheapest`.
      const all = tail.every(({ b, s: now }) => {
        const legal = [b.s, leadOf(b, trial)?.e, now].filter((m) => m !== null && m !== undefined && fits(day, b, m, trial));
        const s = legal.find((m) => !onSkipped(b, m, skipped)) ?? (legal.length ? cheapest(day, b, trial, skipped, [])?.s ?? legal[0] : undefined);
        if (s !== undefined) put(trial, b, s);
        return s !== undefined;
      });
      if (!all) continue;
      items.splice(0, items.length, ...trial);
      again = true;
      break;
    }
  }
  return blocks.filter((b) => !items.some((x) => x.b === b));
}

/** The arrangement once everything that waits has a place, or has none. */
function finish(day, items, waiting, parts, aside) {
  settle(day, waiting, items, parts);
  settle(day, [...aside], items, parts, true);
  // Going back may make room for what had none, and that may let another one go back.
  let out = goBack(day, items, parts);
  for (let before = Infinity; out.length && out.length < before;) {
    before = out.length;
    settle(day, out, items, parts, true);
    out = goBack(day, items, parts);
  }
  return { items, out };
}

/** Only what is in the way moves. Blocks in `aside` get a place after all others. */
function switched(day, parts, aside) {
  const items = standing(day, parts);
  const waiting = [];
  for (const b of [...parts.blocks].sort(byWeight)) {
    if (aside.has(b) || items.some((x) => x.b === b)) continue;
    if (b.s !== null && fits(day, b, b.s, items)) put(items, b, b.s);
    else waiting.push(b);
  }
  return finish(day, items, waiting, parts, aside);
}

/** Same order, each at the first place not before its own start; `pause`: with the buffers it had. */
function pushed(day, parts, aside, pause) {
  const items = standing(day, parts);
  const waiting = parts.blocks.filter((b) => b.s === null && !aside.has(b));
  let last = null;
  const roomy = (b, s) => items.every((x) => {
    const had = x === last && x.b.s !== null ? b.s - x.b.s - x.b.long : BUFFER;
    if (x.e <= s) return s - x.e >= (had < 0 ? BUFFER : Math.min(BUFFER, had)) || (x.done && s === day.from);
    return x.s - s - b.long >= BUFFER;
  });
  for (const b of parts.blocks.filter((x) => x.s !== null).sort((a, c) => a.s - c.s || a.i - c.i)) {
    if (aside.has(b) || items.some((x) => x.b === b)) continue;
    const from = Math.max(b.s, last?.e ?? 0);
    const places = placesFor(day, b, items).filter((m) => m >= from && !onSkipped(b, m, parts.skipped));
    const s = places[0] === b.s ? b.s : (pause ? places.find((m) => roomy(b, m)) : undefined) ?? places[0];
    if (s === undefined) { waiting.push(b); continue; }
    last = put(items, b, s);
    waiting.push(...bringAlong(day, last, items, parts));
    for (let next = last; next; next = items.find((x) => x.along === next)) last = next;
  }
  return finish(day, items, waiting, parts, aside);
}

function costOf(day, { items, out }, skipped) {
  let cost = 0;
  for (const b of out) cost += COST.out * priority(b);
  const own = items.filter((x) => !x.wall);
  own.forEach((x, i) => {
    if (!x.along) cost += ownCost(x.b, x.s, skipped, x.freed);
    for (const y of own.slice(i + 1)) if (swapped(x, y)) cost += COST.order;
  });
  let last = null; // the one that ends latest so far
  let waited = false;
  const repaired = (y) => !y.wall && y.changed;
  for (const x of [...items].sort(byTime)) {
    cost += empty(x.s - Math.max(last?.e ?? (day.now === null ? x.s : 0), day.now ?? 0));
    if (day.from !== null && x.s >= day.from && !waited) { cost += waitCost(day, last?.e ?? 0, x.s); waited = true; }
    if (last && x.s >= last.e && (repaired(x) || repaired(last))) cost += pauseCost(day, last, x);
    if (!last || x.e > last.e) last = x;
  }
  return cost;
}

const lost = ({ out }) => out.reduce((sum, b) => sum + priority(b), 0);

/** The arrangement `make` gives, with less important blocks set aside while that helps a more important one. */
function best(day, parts, make) {
  const aside = new Set();
  const attempt = () => { const plan = make(aside); return { ...plan, cost: costOf(day, plan, parts.skipped) }; };
  let plan = attempt();
  while (plan.out.length) {
    const most = Math.max(...plan.out.map(priority));
    let better = null;
    for (const b of parts.blocks) {
      if (aside.has(b) || priority(b) > most) continue;
      aside.add(b);
      const other = attempt();
      if (lost(other) < lost(plan) && (!better || other.cost < better.plan.cost)) better = { plan: other, b };
      aside.delete(b);
    }
    if (!better) break;
    aside.add(better.b);
    plan = better.plan;
  }
  return plan;
}

/**
 * After an early Done the blocks that come directly after it start earlier too, each by no more than
 * the one before it: it stops at a gap that was there already and at whatever does not move.
 */
function pulled(day, plan, parts) {
  const { ended, skipped } = parts;
  const items = [...plan.items];
  let last = { was: ended.planned, e: day.from, first: true };
  const seen = new Set();
  for (;;) {
    const x = items.filter((y) => y.b !== ended.b && !seen.has(y) && y.s >= last.e).sort(byTime)[0];
    // What stands over the start of the free time, a calendar event for one, ends the line too.
    if (!x || x.wall || items.some((y) => y.wall && y.b !== ended.b && y.s < last.e && y.e > last.e)) break;
    seen.add(x);
    const { b } = x;
    if (x.along?.changed) { last = { was: b.s === null ? x.e : b.s + b.long, e: x.e }; continue; } // it is there already
    if (!last.first && x.s - last.was >= GAP) break;
    const target = last.first ? last.e : last.e + Math.min(BUFFER, Math.max(0, x.s - last.was));
    const s = placesFor(day, b, items.filter((y) => y !== x)).find((m) => m >= target && m < x.s
      && !(b.meal && m < b.s - MEAL_EARLIER) && !b.asked && (inWindow(b, m) || !inWindow(b, x.s)) && !onSkipped(b, m, skipped));
    if (s === undefined) break;
    release(x, items);
    items.splice(items.indexOf(x), 1);
    const at = put(items, b, s);
    seen.add(at);
    if (settle(day, bringAlong(day, at, items, parts), items, parts).length) return plan;
    last = { was: x.e, e: at.e };
  }
  // What had no place may have one now.
  const trial = [...items];
  const out = settle(day, plan.out, trial, parts, true);
  return lost({ out }) < lost(plan) ? { ...plan, items: trial, out } : { ...plan, items };
}

/** The gaps that may be filled: between two blocks, not beside a calendar event, not in a skipped span. */
function openGaps(day, items, skipped) {
  const all = [...items, ...skipped.map((x) => ({ ...x, skipped: true }))].sort(byTime);
  const lastStart = Math.max(...items.map((x) => x.s));
  const out = [];
  let end = null;
  for (const x of all) {
    if (end !== null && x.s > end && x.s <= lastStart && end >= (day.wake ?? 0)) {
      const beside = all.filter((y) => y.e === end || y.s === x.s);
      const s = Math.max(end, day.soonest, day.home ?? 0);
      if (x.s - s >= GAP && !beside.some((y) => y.busy)) out.push({ s, e: x.s, reading: beside.some((y) => y.b?.reading) });
    }
    end = Math.max(end ?? x.e, x.e);
  }
  return out;
}

/** The place in a gap with the most room around it, then the earliest; null when there is none. After a Done no room is needed before it. */
function placeInGap(day, b, gap, items) {
  let found = null;
  for (const s of placesFor(day, b, items)) {
    const e = s + b.long;
    if (s < gap.s || e > gap.e || (day.away && overlaps(day.away, { s, e }))) continue;
    const cost = (inWindow(b, s) ? 0 : COST.win) + (s - gap.s < BUFFER && s !== day.from ? 1 : 0) + (gap.e - e < BUFFER ? 1 : 0);
    if (!found || cost < found.cost) found = { s, cost };
  }
  return found;
}

function fillGaps(day, items, skipped, unplaced, fill) {
  for (const b of [...unplaced].sort(byWeight)) {
    let found = null;
    for (const gap of openGaps(day, items, skipped)) {
      const place = b.reading && gap.reading ? null : placeInGap(day, b, gap, items);
      if (place && (!found || place.cost < found.cost)) found = place;
    }
    if (found) put(items, b, found.s);
  }
  const filled = [];
  if (!fill) return filled;
  const reading = { long: READING, reading: true, s: null };
  for (const gap of openGaps(day, items, skipped)) {
    const place = gap.reading ? null : placeInGap(day, reading, gap, items);
    if (place) filled.push({ s: place.s, e: place.s + READING });
  }
  return filled;
}

/** The blocks sorted into what stands (`walls`), what can move, what waits for a gap and what he skipped. */
function sortOut(day, { blocks, busy, own, next, ended }) {
  const { clock } = day;
  const parts = { walls: busy.filter((x) => x.start).map((x) => ({ ...span(clock, x), wall: true, busy: true })), blocks: [], unplaced: [], skipped: [], ended: null };
  const done = next ? clock(next) : null;
  // The one he ends now. When nobody says which it is: one that ends at the Done, else the last to start.
  const isEnded = (wall, before) => {
    if (blocks.some((x) => x.id === ended)) return wall.b.id === ended;
    const [here, there] = [wall, before].map((x) => x && up(x.real, 5) === up(done, 5));
    return !before || (here === there ? wall.s >= before.s : here);
  };
  blocks.forEach((raw, i) => {
    const placed = raw.start && raw.state !== 'unplaced';
    const at = placed ? span(clock, raw) : { s: null };
    const b = { ...raw, i, s: at.s, long: raw.long ?? at.e - at.s, win: raw.win?.map((w) => span(clock, w)) };
    if (raw.state === 'skipped') { if (placed) parts.skipped.push(at); return; }
    if (raw.state === 'unplaced') { if (raw.movable) parts.unplaced.push(b); return; }
    const isOwn = raw.id === own && placed && raw.state === 'open';
    if (raw.movable && raw.state === 'open' && !isOwn) { parts.blocks.push(b); return; }
    if (!placed) return;
    const wall = { ...at, b, wall: true, own: isOwn, changed: isOwn, before: isOwn ? day.freed?.e ?? NaN : at.e };
    if (raw.state === 'done' && done !== null && at.s < done) {
      wall.planned = Math.max(at.e, at.s + b.long);
      wall.e = Math.min(at.e, done); // he has ended it, whatever its planned end says
      wall.real = at.e;
      if (isEnded(wall, parts.ended)) parts.ended = wall;
    }
    parts.walls.push(wall);
  });
  // What he ends now stood until its planned end, also when he is late: `end` is the real one then.
  if (parts.ended) Object.assign(parts.ended, { done: true, changed: true, before: parts.ended.s + parts.ended.b.long });
  return parts;
}

/**
 * The day after his change, with as little moved as possible.
 * day: { now: 'HH:MM' | null, until, wake, bar: boolean, home: 'HH:MM' | null, away: { start, end } | null }
 *   `now` null: another day than today. `home`: 30 minutes after the last lesson.
 * blocks: { id, start?, end?, long, movable, state, title, pr, win, pc, after, meal, dinner, run, training, atHome, reading, asked }[]
 *   without a start: wants a place. state: 'open' | 'done' | 'skipped' | 'unplaced'.
 * busy: { start, end, title? }[], the calendar events. own: the id of what he has just put there,
 * was: { start, end } | null, where it stood before (or the block that went to another day).
 * next: 'HH:MM' after a Done, where the next block may start. ended: the id of the block that Done was for;
 *   without it the function guesses. fill: whether gaps get reading.
 * `out` are the blocks without a place: not skipped, he is asked about them.
 */
export function replan({ day, blocks, busy, own = null, next = null, ended = null, was = null, fill = true }) {
  const d = readDay(day, next, was);
  const parts = sortOut(d, { blocks, busy, own, next, ended });

  let plan = best(d, parts, (aside) => switched(d, parts, aside));
  if (plan.out.length || plan.items.some((x) => !x.wall && x.changed)) {
    for (const pause of [true, false]) {
      const other = best(d, parts, (aside) => pushed(d, parts, aside, pause));
      if (other.cost < plan.cost) plan = other;
    }
  }
  if (parts.ended?.planned > d.from) plan = pulled(d, plan, parts);

  const items = [...plan.items];
  const filled = fillGaps(d, items, parts.skipped, parts.unplaced, fill);
  const times = ({ s, e }) => ({ start: toClock(s), end: toClock(e) });
  const changed = items.filter((x) => !x.wall && x.changed).sort(byTime);
  return {
    moved: changed.filter((x) => x.b.s !== null).map((x) => ({ id: x.b.id, ...times(x) })),
    placed: changed.filter((x) => x.b.s === null).map((x) => ({ id: x.b.id, ...times(x) })),
    out: plan.out.sort((a, b) => a.i - b.i).map(({ id }) => ({ id })),
    filled: filled.map(times),
    breaks: ownBreaks({ day, blocks, busy, own }),
  };
}

/** What his own move breaks, in words for the line that tells about it. It is done all the same. */
export function ownBreaks({ day, blocks, busy, own }) {
  const b = blocks.find((x) => x.id === own);
  if (!b?.start) return [];
  const d = readDay(day, null, null);
  const at = span(d.clock, b);
  const out = [];
  const standing = blocks.filter((x) => x !== b && x.start && (x.state === 'open' || x.state === 'done'));
  if (b.run) {
    const waits = standing.filter((x) => x.dinner && tooSoon(at, span(d.clock, x))).map((x) => at.s - span(d.clock, x).e).filter((min) => min >= 0);
    if (waits.length) out.push(`${Math.min(...waits)} minutes after dinner`);
  }
  if (at.s < (d.wake ?? 0)) out.push('before you are up');
  if (at.s < (d.home ?? 0)) out.push('before you are home');
  if (b.atHome && d.away && overlaps(at, d.away)) out.push('while you are away');
  if (b.training && d.bar) out.push('after a bar night');
  if (b.pc && at.e > PC_STOP) out.push(`past ${DEFAULTS.pcStop}`);
  if (at.e > d.ends) out.push(`past ${day.until || DEFAULTS.until}`);
  // What can move makes room for it; the rest stays under it.
  for (const x of busy) if (x.start && overlaps(at, span(d.clock, x))) out.push(`on top of ${x.title || 'an event'}`);
  for (const x of standing) if (!(x.movable && x.state === 'open') && overlaps(at, span(d.clock, x))) out.push(`on top of ${x.title}`);
  return out;
}
