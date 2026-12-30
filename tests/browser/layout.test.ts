import { describe, expect, it } from 'vitest';
import type { ItemDto, Settings } from '../../src/lib/types';
import { booting, going, idle, mission, NOW, prose, said, session, step, subagent, terminal, user, writing } from './fixtures';
import { type Graysense, open } from './graysense';

const SCALES = [1, 1.25, 1.5];
const PHONE = '/phone/tests/browser/phone.html';
const patch = (bay: number, len: number, items: [number, ItemDto][]) => ({ bay, len, from: 0, items });
/** How far the end of the conversation is below what's shown (px). */
const below = (g: Graysense) => g.page.evaluate(() => {
  const el = document.querySelector('.chat-scroll')!;
  return el.scrollHeight - el.scrollTop - el.clientHeight;
});
/** Notes the same of each frame from now on, as it's painted. */
const watchEnd = (g: Graysense) => g.page.evaluate(() => {
  const el = document.querySelector('.chat-scroll')!;
  const gaps: number[] = [];
  // Told after the app's own observer (made before this one), which brings the end back into view.
  new ResizeObserver(() => gaps.push(el.scrollHeight - el.scrollTop - el.clientHeight)).observe(el.querySelector('.chat-feed')!);
  Object.assign(window, { gaps });
});
const furthest = (g: Graysense) => g.page.evaluate(() => Math.max(...(window as unknown as { gaps: number[] }).gaps));
const top = async (g: Graysense, text: string) => (await g.page.getByText(text, { exact: false }).first().boundingBox())!.y;

/** What in the side panel sticks out of it. */
const cut = (g: Graysense) => g.page.evaluate(() => {
  const panel = document.querySelector('.dock')!.getBoundingClientRect();
  return [...document.querySelectorAll('.sub-panel button, .sub-panel h3, .sub-panel .sub-time, .sub-panel .answer')].filter((el) => {
    const r = el.getBoundingClientRect();
    return r.width > 0 && (r.left < panel.left - 0.5 || r.right > Math.min(panel.right, innerWidth) + 0.5);
  }).map((el) => el.textContent || el.getAttribute('aria-label'));
});
/** Part of a control is out of `within`, or under another one. */
const misplaced = (g: Graysense, within: string) => g.page.evaluate((selector) => {
  const box = document.querySelector(selector)!;
  const { left, right } = box.getBoundingClientRect();
  const controls = [...box.querySelectorAll('button, select')].map((el) => ({ name: el.getAttribute('aria-label') ?? el.textContent, r: el.getBoundingClientRect() })).filter(({ r }) => r.width > 0);
  const out = controls.filter(({ r }) => r.left < left - 0.5 || r.right > Math.min(right, innerWidth) + 0.5).map(({ name }) => `${name} is cut off`);
  controls.forEach((a, i) => controls.slice(i + 1).forEach((b) => {
    if (Math.min(a.r.right, b.r.right) - Math.max(a.r.left, b.r.left) > 0.5 && Math.min(a.r.bottom, b.r.bottom) - Math.max(a.r.top, b.r.top) > 0.5) out.push(`${a.name} is on ${b.name}`);
  }));
  return out;
}, within);

describe('starting', () => {
  it.each([{ what: 'on the home screen', bays: [] }, { what: 'in a conversation', bays: [going(1)] }])('shows $what in place at once', async ({ bays }) => {
    const g = await open({ bays, transcripts: { 1: [user('Go'), said(prose(12))] } });
    await g.box('.composer');
    expect(await g.shifts()).toEqual([]);
  });

  it('opens the side panel with the conversation, not after it', async () => {
    const storage = { 'gs-docks': JSON.stringify({ width: 420, open: { s1: { tab: 'changes', width: 420 } } }) };
    const g = await open({ bays: [going(1, { changedFiles: ['C:\\code\\shop\\cart.ts'] })], transcripts: { 1: [user('Go'), said(prose(12))] }, storage });
    await g.page.getByRole('button', { name: 'cart.ts' }).waitFor();
    expect((await g.box('.dock')).width).toBeCloseTo(420, 0);
    expect(await g.shifts()).toEqual([]);
  });
});

it('keeps the message box where it is while a new session starts', async () => {
  const g = await open({ bays: [session(1, { status: booting, inRepo: true })] });
  await g.still();
  const before = await g.box('.composer');
  // In the middle, not at the bottom as in a conversation.
  expect(before.y + before.height / 2).toBeLessThan(800 * 0.65);
  await g.shifts();
  await g.send({ bayChanges: [{ id: 1, agent: { sessionId: 's1', status: idle } }] });
  await g.send({ bayChanges: [{ id: 1, agent: { agents: [{ id: 'docs', name: 'Docs writer', description: 'Writes docs' }], context: [1000, 200_000] } }] });
  expect(await g.shifts()).toEqual([]);
  expect(await g.box('.composer')).toEqual(before);
});

describe.each(SCALES)('an answer coming in at %f× scaling', (scale) => {
  const asked = [user('Explain the parser'), said(prose(8))];
  const start = () => open({ scale, bays: [going(1, { status: writing, busySince: NOW })], transcripts: { 1: [...asked, user('Go on'), said('', false)] } });
  const write = async (g: Graysense, from: number, to: number) => {
    for (let i = from; i <= to; i++) {
      for (const text of prose(1, i).match(/.{1,40}/g)!.concat('\n\n')) await g.send({ transcripts: [{ ...patch(1, 4, []), appends: [{ i: 3, field: 'text', text }] }] });
    }
  };

  it('is followed to its end, which then stays where it is', async () => {
    const g = await start();
    await g.still();
    await watchEnd(g);
    await write(g, 1, 12);
    await g.still();
    expect(await furthest(g)).toBeLessThanOrEqual(2);
    const last = await top(g, 'Paragraph 12.');
    await g.shifts();
    await g.send({ transcripts: [patch(1, 4, [[2, { ...user('Go on'), took: 61_000, tokens: 4200 } as ItemDto], [3, said(prose(12))]])], bayChanges: [{ id: 1, agent: { status: idle, busySince: null } }] });
    expect(await g.shifts()).toEqual([]);
    expect(await top(g, 'Paragraph 12.')).toBeCloseTo(last, 0);
  });

  it('leaves you where you are reading', async () => {
    const g = await start();
    await write(g, 1, 6);
    await g.still();
    const chat = await g.box('.chat-scroll');
    await g.page.mouse.move(chat.x + chat.width / 2, chat.y + chat.height / 2);
    await g.page.mouse.wheel(0, -500);
    const jump = g.page.getByRole('button', { name: /Jump to latest|New activity/ });
    await jump.waitFor();
    await g.still();
    const reading = await top(g, 'Paragraph 3.');
    await write(g, 7, 10);
    await g.still();
    expect(await top(g, 'Paragraph 3.')).toBeCloseTo(reading, 0);
    await jump.click();
    await write(g, 11, 12);
    await g.still();
    expect(await below(g)).toBeLessThanOrEqual(2);
  });
});

describe('a narrow pane', () => {
  it.each([320, 360, 440, 560, 760, 1000])('fits every control of the message box at %ipx', async (width) => {
    const g = await open({ width, bays: [going(1, { status: writing, autoApprove: true, context: [180_000, 200_000], mode: 'autopilot' })], transcripts: { 1: [user('Go'), said('Looking', false)] } });
    await g.page.locator('.composer textarea').fill('And add a test');
    await g.still();
    expect(await misplaced(g, '.composer')).toEqual([]);
    await expect.poll(() => g.page.locator('.composer .send-btn').count()).toBeGreaterThan(0);
  });

  it.each([320, 360, 412])('fits them on a phone %ipx wide too', async (width) => {
    const g = await open({ width, height: 700, path: PHONE });
    await g.page.getByRole('textbox', { name: 'Message Copilot' }).fill('And add a test');
    await g.still();
    expect(await misplaced(g, '.composer')).toEqual([]);
    for (const name of ['Send', 'Stop reply']) expect(await g.page.getByRole('button', { name }).isVisible()).toBe(true);

    const all = await open({ width, height: 700, path: `${PHONE}#app` });
    await all.page.locator('.composer textarea').fill('And add a test');
    await all.still();
    expect(await misplaced(all, '.composer')).toEqual([]);
  });
});

describe('subagents', () => {
  const list = [
    subagent('map-routes', { state: 'running', took: 0, since: NOW, step: 'Read', target: 'src/routes/checkout/confirmation/index.ts' }),
    subagent('a-reviewer-with-quite-a-long-name-of-its-own', { model: 'opus', effort: 'high', tokens: 1_234_567, description: 'Review the checkout for mistakes in how totals are rounded, and say what to change' }),
    subagent('run-tests', { state: 'failed', error: 'It ran out of time' }),
  ];
  const state = () => ({
    bays: [going(1, { status: writing })],
    transcripts: { 1: [user('Go'), ...list.map((x): ItemDto => ({ type: 'subagent', ...x })), said('They are at work.')] },
    subagents: { 1: list },
  });
  const panel = (width: number) => ({ 'gs-docks': JSON.stringify({ width, open: { s1: { tab: 'agents', width } } }) });
  const many = Array.from({ length: 60 }, (_, i) => subagent(`done-${i}`, { started: NOW - i }));

  it('finish without moving what is around them', async () => {
    const g = await open(state());
    await g.shifts();
    const done = { ...list[0], state: 'done' as const, took: 5000, since: null, step: null, target: null, tools: 9 };
    await g.send({ subagents: [{ bay: 1, all: false, list: [done] }], transcripts: [patch(1, 5, [[1, { type: 'subagent', ...done }]])] });
    expect(await g.shifts()).toEqual([]);
  });

  it('are read by keyboard in the narrowest panel, and nothing is cut off', async () => {
    const g = await open({ ...state(), storage: panel(280) });
    await g.page.locator('.sub-panel [data-agent="map-routes"]').focus();
    // By way of the heading the finished ones are folded under.
    for (const key of ['ArrowDown', 'Enter', 'ArrowDown']) await g.page.keyboard.press(key);
    await g.still();
    expect(await cut(g)).toEqual([]);
    await g.page.keyboard.press('Enter');
    await g.send({ transcripts: [{ ...patch(1, 2, [[0, user('Review it')], [1, said(prose(9))]]), agent: list[1].id }] });
    await g.page.locator('.sub-page').getByText('Paragraph 9.').waitFor();
    await g.still();
    expect(await cut(g)).toEqual([]);
    await g.page.keyboard.press('Escape');
    await expect.poll(() => g.page.evaluate(() => (document.activeElement as HTMLElement).dataset.agent)).toBe(list[1].id);
  });

  it('that finished are folded away while one works, under a heading that stays in reach', async () => {
    const g = await open({ ...state(), subagents: { 1: [...many, list[0]] }, storage: panel(420) });
    const scrolls = () => g.page.locator('.sub-list').evaluate((el) => el.scrollHeight - el.clientHeight);
    expect(await scrolls()).toBe(0);
    const heading = g.page.getByRole('button', { name: /^Finished/ });
    await heading.click();
    await g.page.keyboard.press('End');
    // Up from the last, past the top of the view: no row the keyboard is on is under the heading.
    for (let i = 0; i < 15; i++) {
      await g.page.keyboard.press('ArrowUp');
      const { y, height } = await g.box('.sub-fold');
      expect(y).toBeCloseTo((await g.box('.sub-list')).y, 0);
      expect((await g.box('.sub-card:focus')).y).toBeGreaterThanOrEqual(y + height);
    }
    await heading.click();
    expect(await scrolls()).toBe(0);
  });

  it('stay where you are reading when another starts', async () => {
    const g = await open({ ...state(), subagents: { 1: many }, storage: panel(420) });
    await g.page.locator('.sub-list').evaluate((el) => { el.scrollTop = 1000; });
    await g.still();
    const { y } = await g.box('[data-agent="done-20"]');
    await g.send({ subagents: [{ bay: 1, all: false, list: [list[0]] }] });
    await g.page.getByRole('button', { name: /^Finished/ }).waitFor();
    await g.still();
    expect((await g.box('[data-agent="done-20"]')).y).toBeCloseTo(y, 0);
  });

  it('are read on a phone, in all of Graysense shared', async () => {
    const g = await open({ width: 360, height: 700, path: `${PHONE}#app` });
    await g.page.getByRole('button', { name: /^Subagents: / }).click();
    await g.page.getByRole('button', { name: /^Finished/ }).click();
    await g.page.locator('.sub-panel [data-agent="review-checkout"]').click();
    await g.page.locator('.sub-page').getByText('Paragraph 9.').scrollIntoViewIfNeeded();
    await g.still();
    expect(await cut(g)).toEqual([]);
    await g.page.getByRole('button', { name: 'All subagents' }).click();
    await g.page.getByRole('button', { name: 'Hide panel' }).click();
    await g.page.getByText('Two agents are on it.').waitFor();
  });
});

describe('a session that has gone on for hours', () => {
  const steps = (n: number) => Array.from({ length: n }, (_, i) => step(i));
  /** The message of yours nearest the top of the view, and how far down it is. */
  const nearest = (g: Graysense) => g.page.evaluate(() => {
    const { top } = document.querySelector('.chat-scroll')!.getBoundingClientRect();
    const all = [...document.querySelectorAll('.user-bubble')].map((el) => ({ text: el.textContent, y: Math.round(el.getBoundingClientRect().top - top) }));
    return all.sort((a, b) => Math.abs(a.y) - Math.abs(b.y))[0];
  });

  it('shows all of a turn of a thousand steps, and nothing moves as you scroll through it', async () => {
    const g = await open({ bays: [going(1)], transcripts: { 1: [user('Rewrite the shop'), ...steps(1200)] } });
    await g.page.locator('.worklog-head').click();
    await expect.poll(() => g.page.locator('.worklog-body > :not(.worklog-earlier)').count()).toBe(200);
    await g.page.getByRole('button', { name: 'Show all 1,000' }).click();
    await expect.poll(() => g.page.locator('.worklog-body > *').count()).toBe(1200);
    await g.still();
    const tall = () => g.page.evaluate(() => document.querySelector('.chat-scroll')!.scrollHeight);
    const before = await tall();
    await g.page.evaluate(async () => {
      const el = document.querySelector('.chat-scroll')!;
      for (let y = el.scrollHeight; y > 0; y -= 2000) {
        el.scrollTop = y;
        await new Promise((r) => requestAnimationFrame(r));
      }
    });
    // Rows out of sight aren't laid out: they have to be as tall as they turn out to be.
    expect(Math.abs(await tall() - before)).toBeLessThanOrEqual(2);
  });

  it.each([{ on: 'a PC', path: '/', width: 1280 }, { on: 'a phone', path: PHONE, width: 360 }, { on: 'a phone sharing all of Graysense', path: `${PHONE}#app`, width: 360 }])('counts a step out of sight as tall as it is on $on', async ({ path, width }) => {
    const g = await open({ width, height: 700, path, bays: [going(1)], transcripts: { 1: [user('Go'), said('Done.')] } });
    await g.page.locator('.chat-feed').waitFor();
    const [row, counted] = await g.page.evaluate(() => {
      document.querySelector('.chat-feed')!.insertAdjacentHTML('beforeend', '<div class="turn"><div class="worklog"><div class="worklog-body"><div class="step ok"><button class="step-row"><span class="step-label">Read</span></button></div></div></div></div>');
      const step = [...document.querySelectorAll('.worklog-body > .step.ok')].at(-1)!;
      return [step.getBoundingClientRect().height, Number.parseFloat(getComputedStyle(step).containIntrinsicBlockSize.replace('auto ', ''))];
    });
    expect(counted).toBe(row);
  });

  it('goes through your messages with Alt+Up and Alt+Down, those not on the page yet too', async () => {
    const turns = Array.from({ length: 50 }, (_, n) => [user(`Question ${n + 1}`), said(prose(8))]).flat();
    const g = await open({ bays: [going(1)], transcripts: { 1: turns } });
    await g.still();
    await g.page.locator('.composer textarea').click();
    await g.page.keyboard.press('Alt+ArrowUp');
    await g.still();
    const { text, y } = await nearest(g);
    expect(y).toBeGreaterThanOrEqual(0);
    expect(y).toBeLessThan(40);
    const n = Number(text!.slice('Question '.length));
    expect(n).toBeGreaterThanOrEqual(49);
    // Only the latest 60 turns are on the page at first: 30 of your messages.
    for (let i = 0; i < 30; i++) {
      await g.page.keyboard.press('Alt+ArrowUp');
      await expect.poll(async () => (await nearest(g)).text).toBe(`Question ${n - i - 1}`);
    }
    await g.page.keyboard.press('Alt+ArrowDown');
    await expect.poll(async () => (await nearest(g)).text).toBe(`Question ${n - 29}`);
    // Past the last, the end of the conversation is followed again, and the page lets go of what it loaded.
    const jump = g.page.locator('.jump-latest');
    for (let i = 0; i < 31 && await jump.count(); i++) {
      await g.page.keyboard.press('Alt+ArrowDown');
      await g.still();
    }
    expect(await jump.count()).toBe(0);
    expect(await below(g)).toBeLessThanOrEqual(2);
    await expect.poll(() => g.page.locator('.chat-feed > .turn').count()).toBe(60);
  });

  it('keeps what you find lit, in the answer being written too', async () => {
    const g = await open({ bays: [going(1, { status: writing, busySince: NOW })], transcripts: { 1: [user('About the parser'), ...steps(30), user('Go on'), said('Now ', false)] } });
    await g.page.getByRole('button', { name: 'Find in conversation' }).click();
    await g.page.getByRole('textbox', { name: 'Find in conversation' }).fill('offsets');
    const lit = () => g.page.evaluate(() => [...CSS.highlights.get('gs-find') ?? []].filter((r) => r.toString() === 'offsets' && (r as Range).startContainer.parentElement!.closest('.answer')).length);
    for (let n = 1; n <= 20; n++) await g.send({ transcripts: [{ ...patch(1, 33, []), appends: [{ i: 32, field: 'text', text: 'it keeps the offsets. ' }] }] });
    await expect.poll(lit).toBe(20);
  });

  it('leaves the page alone while the agent works: what moves is moved by the compositor', async () => {
    const running = { ...step(2), state: 'running', elapsed: null, result: null } as ItemDto;
    const helper: ItemDto = { type: 'subagent', ...subagent('map-routes', { state: 'running', took: 0, since: NOW }) };
    const g = await open({ bays: [going(1, { status: writing, busySince: NOW })], transcripts: { 1: [user('Go'), helper, running, said('On it', false)] } });
    await g.still();
    const moved = await g.page.evaluate(() => document.getAnimations().filter((a) => a.effect?.getComputedTiming().iterations === Infinity)
      .flatMap((a) => (a.effect as KeyframeEffect).getKeyframes().flatMap((k) => Object.keys(k))).filter((k) => !['offset', 'computedOffset', 'easing', 'composite'].includes(k)));
    expect(moved.length).toBeGreaterThan(0);
    // Anything else (a background, a colour) is painted again at every frame, for hours.
    expect([...new Set(moved)].sort()).toEqual(['opacity', 'transform']);
  });
});

describe('missions', () => {
  const titles = ['Round totals once', 'Find out why the checkout drops a coupon when the address changes', 'Add a gift note to the order page'];
  const board = Array.from({ length: 24 }, (_, i) => mission(i + 1, { title: `${i + 1}. ${titles[i % 3]}`, dir: i % 2 ? 'C:\\code\\shop' : null, notes: `**Today:** \`cart.ts\` does it ${i} times.\n\n${prose(i % 5 && i < 23 ? 3 : 14)}\n\n- [x] Look\n- [ ] Fix it` }));
  const page = (over: Parameters<typeof open>[0] = {}) => open({ bays: [going(1)], missions: board, settings: { side_panel: 'missions' }, storage: { 'gs-missions-group': 'none' }, ...over });
  const card = (g: Graysense, id: number) => g.page.locator(`[data-msn-card="${id}"]`);
  const at = async (g: Graysense, id: number) => (await card(g, id).boundingBox())!.y;

  // There's room for two of them side by side at the second.
  it.each([[1240, 21], [2200, 24]])('are read beside the board at %ipx, and the card you picked stays where it is', async (width, end) => {
    const g = await page({ width });
    await card(g, 14).scrollIntoViewIfNeeded();
    await g.still();
    const y = await at(g, 14);
    await card(g, 14).click();
    await g.page.locator('.msn-read').getByRole('heading', { name: /^14\./ }).waitFor();
    await g.still();
    expect(await at(g, 14)).toBeCloseTo(y, 0);
    for (const part of ['.msn-read-head', '.msn-read-foot']) expect(await misplaced(g, part)).toEqual([]);
    // One further along brings the board along, the end of its notes can be reached, and closing it moves nothing either.
    for (let i = 0; i < 7; i++) await g.page.keyboard.press('ArrowDown');
    await g.page.getByText(`${end} of 24`).waitFor();
    await expect(card(g, end).evaluate((el) => {
      const [r, list] = [el.getBoundingClientRect(), el.closest('.msn-col-body')!.getBoundingClientRect()];
      return r.top >= list.top - 1 && r.bottom <= list.bottom + 1;
    })).resolves.toBe(true);
    await g.page.locator('.msn-read').getByText('Paragraph 14.').scrollIntoViewIfNeeded();
    const last = await at(g, end);
    await g.page.keyboard.press('Escape');
    await g.page.locator('.msn-read').waitFor({ state: 'detached' });
    await g.still();
    expect(await at(g, end)).toBeCloseTo(last, 0);
  });

  it('come back to the list where you left it', async () => {
    const g = await page({ width: 1000 });
    await card(g, 14).scrollIntoViewIfNeeded();
    await g.still();
    const y = await at(g, 14);
    await card(g, 14).click();
    await g.page.locator('.msn-read').waitFor();
    expect(await card(g, 14).isVisible()).toBe(false);
    await g.page.keyboard.press('Escape');
    await g.still();
    expect(await at(g, 14)).toBeCloseTo(y, 0);
    expect(await g.page.evaluate(() => (document.activeElement as HTMLElement).dataset.msnCard)).toBe('14');
  });

  it('are dragged to a place out of sight, which scrolls into view', async () => {
    const g = await page({ width: 1500 });
    await card(g, 20).scrollIntoViewIfNeeded();
    await g.still();
    const from = (await card(g, 20).boundingBox())!;
    const list = (await g.page.locator('[data-msn-col="idea"] .msn-col-body').boundingBox())!;
    await g.page.mouse.move(from.x + 40, from.y + 20);
    await g.page.mouse.down();
    await g.page.mouse.move(from.x + 40, list.y + 60, { steps: 5 });
    // Near its edge the list scrolls by itself, up to its start.
    await g.page.mouse.move(from.x + 40, list.y + 4, { steps: 3 });
    await expect.poll(() => g.page.evaluate(() => document.querySelector('[data-msn-col="idea"] .msn-col-body')!.scrollTop), { timeout: 10_000 }).toBe(0);
    const first = (await card(g, 1).boundingBox())!;
    await g.page.mouse.move(first.x + 40, first.y + 6, { steps: 3 });
    expect(await g.page.locator('.msn-card.slot').getAttribute('data-msn-card')).toBe('1');
    await g.page.mouse.up();
    expect(await g.page.locator('.msn-card.slot, .msn-ghost').count()).toBe(0);
    // It was a drag, not a click.
    expect(await g.page.locator('.msn-read').count()).toBe(0);
  });

  it('are side by side when only ideas are there, and the arrow keys and what’s dropped go by line', async () => {
    const g = await page({ width: 1500, height: 1600, storage: {} });
    const focused = () => g.page.evaluate(() => (document.activeElement as HTMLElement).dataset.msnCard);
    const [one, three, five] = [(await card(g, 1).boundingBox())!, (await card(g, 3).boundingBox())!, (await card(g, 5).boundingBox())!];
    expect([three.y, three.height]).toEqual([one.y, one.height]);
    expect([five.x, five.y > one.y + one.height]).toEqual([one.x, true]);
    await card(g, 1).focus();
    const went = [];
    for (const key of ['ArrowRight', 'ArrowDown', 'ArrowLeft', 'ArrowUp', 'ArrowUp']) {
      await g.page.keyboard.press(key);
      went.push(await focused());
    }
    expect(went).toEqual(['3', '7', '5', '1', '1']);

    // Onto the right of the first is after it. Another project's place says so on its name.
    await g.page.mouse.move(five.x + 40, five.y + 20);
    await g.page.mouse.down();
    await g.page.mouse.move(one.x + one.width - 20, one.y + 30, { steps: 5 });
    const slot = g.page.locator('.msn-card.slot');
    expect(await slot.getAttribute('data-msn-card')).toBe('3');
    const shop = (await g.page.locator('.msn-grp', { hasText: 'shop' }).boundingBox())!;
    await g.page.mouse.move(shop.x + 60, shop.y + 12, { steps: 5 });
    expect(await g.page.locator('.msn-grp.drop .msn-grp-name').textContent()).toBe('shop12');
    await g.page.mouse.up();
    expect(await g.page.locator('.msn-grp.drop, .msn-card.slot, .msn-end').count()).toBe(0);
    await g.page.getByText('is now for shop').waitFor();
  });

  it('are named by their group while you go through it, and a card brought into sight isn’t under the name', async () => {
    const g = await page({ width: 1500, storage: {} });
    await g.page.locator('.msn-col-body').first().evaluate((el) => { el.scrollTop = el.scrollHeight; });
    const heading = g.page.getByRole('button', { name: /^shop/ });
    const list = (await g.page.locator('[data-msn-col="idea"] .msn-col-body').boundingBox())!;
    expect((await heading.boundingBox())!.y - list.y).toBeLessThan(6);
    await card(g, 24).focus();
    for (let i = 0; i < 4; i++) await g.page.keyboard.press('ArrowUp');
    await g.still();
    const name = (await heading.boundingBox())!;
    expect(await at(g, 8)).toBeGreaterThanOrEqual(name.y + name.height - 1);
  });

  it('keep the keyboard when what had it goes away', async () => {
    const same = [{ id: 9, missions: [1, 3], title: 'Both', why: 'They are.' }];
    const g = await page({ width: 1500, storage: {}, organizer: { same, report: { id: 1, filed: 1, tagged: 1, left: 0, asked: true } } });
    const focused = () => g.page.evaluate(() => { const el = document.activeElement as HTMLElement; return el.dataset.msnCard ?? el.getAttribute('aria-label') ?? el.tagName; });
    await card(g, 1).click();
    // None has a tag yet, so there's only writing one. Esc doesn't put on what's half written.
    await g.page.getByRole('button', { name: 'Tags' }).click();
    await g.page.keyboard.type('nope');
    await g.asked();
    await g.page.keyboard.press('Escape');
    expect([await focused(), await g.asked()]).toEqual(['Tags', []]);
    for (const [name, left] of [['Dismiss', same], ['Keep both', []]] as const) {
      await g.page.getByRole('button', { name }).click();
      await g.send({ organizer: { reading: null, report: null, same: [...left] } });
      await g.page.getByRole('button', { name }).waitFor({ state: 'detached' });
      expect(await focused()).toMatch(/^Mission: 1\./);
    }
    await g.page.keyboard.press('Escape');
    await g.page.locator('.msn-read').waitFor({ state: 'detached' });
    expect(await focused()).toBe('1');
    // To another project: that's a new card.
    await g.send({ missions: board.map((m) => (m.id === 1 ? { ...m, dir: 'C:\\code\\shop' } : m)) });
    await g.page.locator('[data-msn-group$="shop"] [data-msn-card="1"]').waitFor();
    expect(await focused()).toBe('1');
  });

  it('have the keyboard when they’re opened from elsewhere, and their card’s menu gives it back', async () => {
    const g = await page({ width: 1500, settings: { side_panel: 'hidden' } });
    const focused = () => g.page.evaluate(() => document.activeElement!.getAttribute('aria-label'));
    // The second time, the page has loaded already.
    for (const id of [3, 6]) {
      await g.send({ toasts: [{ id, level: 'info', text: 'An agent added a mission', action: ['Read it', { type: 'revealMission', id }] }] });
      await g.page.getByRole('button', { name: 'Read it' }).click();
      await g.page.locator('.msn-read').getByRole('heading', { name: new RegExp(`^${id}\\.`) }).waitFor();
      await g.still();
      expect(await focused()).toMatch(new RegExp(`^Mission: ${id}\\.`));
      if (id === 3) {
        await g.page.keyboard.press('Escape');
        await g.page.keyboard.press('Escape');
        await g.page.locator('.pg-missions').waitFor({ state: 'detached' });
      }
    }
    await card(g, 6).hover();
    await card(g, 6).getByRole('button', { name: 'More actions' }).click();
    await g.page.getByRole('menu').waitFor();
    await g.page.keyboard.press('Escape');
    expect(await focused()).toBe('More actions');
  });

  it.each([320, 360])('are read and written on a phone %ipx wide', async (width) => {
    const g = await open({ width, height: 700, path: `${PHONE}#missions` });
    await g.page.getByRole('button', { name: 'Review' }).waitFor();
    for (const part of ['.pg-head', '.msn-stack']) expect(await misplaced(g, part)).toEqual([]);
    await g.page.getByRole('group', { name: /^Round totals/ }).click();
    await g.page.locator('.msn-read').getByRole('checkbox').first().waitFor();
    await g.still();
    await g.page.getByRole('button', { name: 'Combine' }).waitFor();
    for (const part of ['.msn-read-head', '.msn-read-body', '.msn-read-foot']) expect(await misplaced(g, part)).toEqual([]);
    await g.page.getByRole('button', { name: 'Edit', exact: true }).click();
    await g.page.getByRole('textbox', { name: 'Notes' }).waitFor();
    await g.still();
    expect(await misplaced(g, '.msn-read-foot')).toEqual([]);
    await g.page.getByRole('button', { name: 'All missions' }).click();
    await g.page.getByRole('textbox', { name: 'Capture an idea' }).waitFor();
  });
});

it('loads every page and view under the policy it ships with', async () => {
  const text = '# Shop\n\n```ts\nconst total = 1;\n```\n';
  const g = await open({
    bays: [going(1), terminal(2)],
    transcripts: { 1: [user('Go'), said(text)] },
    missions: [mission(1, { title: 'Tidy the cart', notes: text })],
    storage: { 'gs-docks': JSON.stringify({ width: 420, open: { s1: { tab: 'files', width: 420 } } }) },
    answers: {
      list_dir: [{ name: 'cart.ts', path: 'C:\\code\\shop\\cart.ts', isDir: false, size: 20, modified: NOW }],
      read_session_file: { text: 'const total = 1;\n', revision: 'r1', readOnly: null },
      terminal_shells: [{ id: 'pwsh', name: 'PowerShell', path: 'pwsh.exe', default: true }],
      terminal_spawn: { id: 'bay-2', shellId: 'pwsh', shellName: 'PowerShell', cwd: 'C:\\code\\shop', pid: 1, windowsBuild: 26100 },
    },
  });
  await g.page.locator('.hljs-keyword').waitFor();
  await g.page.getByRole('button', { name: 'cart.ts' }).click();
  await g.page.locator('.cm-content').getByText('total').waitFor();
  await g.page.getByRole('button', { name: 'Close file' }).click();
  const settings = { theme: 'graphite', layout: 'grid', zoom: 1, recent_dirs: [] as string[], 'memory.no_learn_projects': [] as string[] } as Settings;
  for (const [side_panel, name] of [['missions', 'Missions'], ['memory', 'Memory'], ['mcp', 'Customize'], ['settings', 'Settings']] as const) {
    await g.send({ settings: { ...settings, side_panel } });
    await g.page.getByRole('heading', { name, level: 1 }).waitFor();
    if (side_panel === 'missions') {
      await g.page.getByRole('group', { name: 'Tidy the cart' }).click();
      await g.page.locator('.msn-read .hljs-keyword').waitFor();
      await g.page.keyboard.press('Escape');
    }
  }
  await g.send({ settings: { ...settings, side_panel: 'hidden' } });
  await g.page.keyboard.press('Control+/');
  await g.page.getByRole('dialog').waitFor();
  await g.page.keyboard.press('Escape');
  await g.page.getByRole('button', { name: /^PowerShell/ }).first().click();
  await g.page.locator('.xterm-screen').waitFor();
});
