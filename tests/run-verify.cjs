#!/usr/bin/env node
/*
 * 纸卡键盘阅卷 —— 限速验收脚本
 *
 * 验收条件（来自题目）：
 *  - 视口 860×680 Chromium，CPU 4 倍降速
 *  - 冷开即落焦首个疑点格；连续按方向键 36 次，然后向前跳三页、回原页、改判一次
 *  - 每次按键后 280 ms 内：真实焦点、可访问名称、局部高亮一致
 *  - 记录首开、相邻步进、远跳所需等待，以及浏览器为后续访问保留的题格控件数
 *  - 核对跨栏换题（48→49）、反向返回、遇到无题行（12→14、60→62）、保存的实际卡题
 *  - 纸卡加载中不得把确认键送给上一页
 */
const { existsSync } = require('node:fs');
const { join } = require('node:path');
const os = require('node:os');

const PLAYWRIGHT_GLOBAL = '/opt/node-22/lib/node_modules/playwright';
let chromium;
try {
  ({ chromium } = require(PLAYWRIGHT_GLOBAL));
} catch {
  ({ chromium } = require('playwright'));
}

const BASE = process.env.BASE_URL || 'http://127.0.0.1:8765/';
const VIEWPORT = { width: 860, height: 680 };
const CPU_SLOWDOWN = 4;
const KEY_BUDGET_MS = 280;
const THROUGHPUT = 800 * 1024;
const LATENCY = 120;
const STEPS = 36;
const HOP_PAGES = 3;

function findChrome() {
  const candidates = [
    join(os.homedir(), '.cache/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-linux64/chrome-headless-shell'),
    join(os.homedir(), '.cache/ms-playwright/chromium_headless_shell-1148/chrome-headless-shell-linux64/chrome-headless-shell'),
    join(os.homedir(), '.cache/ms-playwright/chromium-1255/chrome-linux/chrome'),
    join(os.homedir(), '.cache/ms-playwright/chromium-1148/chrome-linux/chrome'),
  ];
  const hit = candidates.find((p) => existsSync(p));
  if (!hit) throw new Error('找不到预装 Chromium');
  return hit;
}

const results = [];
function check(name, ok, detail) {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` —— ${detail}` : ''}`);
}

async function newContext(browser, throttled) {
  const context = await browser.newContext({ viewport: VIEWPORT });
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: CPU_SLOWDOWN });
  if (throttled) {
    await cdp.send('Network.enable');
    await cdp.send('Network.emulateNetworkConditions', {
      offline: false,
      latency: LATENCY,
      downloadThroughput: THROUGHPUT,
      uploadThroughput: THROUGHPUT,
    });
  }
  return { context, page };
}

const snap = (page) => page.evaluate(() => window.__KEYBOARD_REVIEW__ || null);

async function waitReady(page, timeoutMs) {
  const t0 = performance.now();
  await page.waitForFunction(
    () => {
      const s = window.__KEYBOARD_REVIEW__;
      const active = document.activeElement;
      return (
        s &&
        s.phase === 'ready' &&
        s.highlight === `${s.card}:${s.question}:${s.option}` &&
        active &&
        active.dataset &&
        active.dataset.cell === s.highlight
      );
    },
    undefined,
    { timeout: timeoutMs },
  );
  return performance.now() - t0;
}

/** 题号 → 纸面位置（与 geometry.ts 同一规则）。 */
function slotOf(question) {
  const index = question - 1;
  const column = index < 48 ? 0 : 1;
  const within = index % 48;
  const rowInColumn = within < 12 ? within : within + 1;
  return { column, rowInColumn, physicalRow: column * 49 + rowInColumn };
}

/** 期望的可访问名称，与 labels.ts 同一措辞（名称在 ready 时含“可确认改判”）。 */
function expectedName(card, question, option, ink, reviewed, ready = true) {
  const letter = 'ABCD'[option];
  const cls = ink < 90 ? '深涂' : ink < 185 ? '浅涂（疑点）' : '未涂';
  const verdict = reviewed ? `，已改判为 ${reviewed}` : '';
  return `第 ${card} 张纸卡，第 ${question} 题，选项 ${letter}，${cls}（灰度 ${ink}）${verdict}，${
    ready ? '可确认改判' : '纸卡加载中不可确认'
  }`;
}

async function probeFocus(page) {
  return page.evaluate(() => {
    const s = window.__KEYBOARD_REVIEW__ || {};
    const active = document.activeElement;
    const isCell = Boolean(active && active.dataset && active.dataset.cell);
    return {
      snapPhase: s.phase ?? null,
      card: s.card ?? null,
      question: s.question ?? null,
      option: s.option ?? null,
      optionLabel: s.optionLabel ?? null,
      firstOpenMs: s.firstOpenMs ?? null,
      snapFocus: s.focusedCell ?? null,
      snapLabel: s.focusedLabel ?? null,
      snapHighlight: s.highlight ?? null,
      snapActive: s.focusedActive ?? null,
      realFocus: isCell ? active.dataset.cell : null,
      realLabel: isCell ? active.getAttribute('aria-label') : null,
      realActive: isCell ? active.dataset.active : null,
      realColumn: isCell ? Number(active.dataset.column) : null,
      realRow: isCell ? Number(active.dataset.physicalRow) : null,
      realInk: isCell ? Number(active.dataset.ink) : null,
      keepControls: s.keepControls ?? null,
      totalCells: s.totalCells ?? null,
      settleAt: performance.now(),
    };
  });
}

/** 按一次键，并在按键后 280 ms 的时点核对真实焦点、名称、高亮与位置。 */
async function pressAt(page, key) {
  const t0 = performance.now();
  await page.keyboard.press(key);
  let readyMs = null;
  try {
    readyMs = await waitReady(page, KEY_BUDGET_MS);
  } catch {
    readyMs = null;
  }
  await page.waitForTimeout(Math.max(0, KEY_BUDGET_MS - (performance.now() - t0)));
  const probe = await probeFocus(page);
  return { key, readyMs, probe, wallMs: performance.now() - t0 };
}

function verifyProbe(probe) {
  const expectCell = `${probe.card}:${probe.question}:${probe.option}`;
  const slot = slotOf(probe.question);
  const focusOk = probe.realFocus === expectCell && probe.snapFocus === expectCell;
  const labelOk = probe.realLabel !== null && probe.realLabel === probe.snapLabel;
  const highlightOk = probe.snapHighlight === expectCell && probe.realActive === 'true';
  const slotOk = probe.realColumn === slot.column && probe.realRow === slot.rowInColumn;
  const nameOk = probe.realLabel ? probe.realLabel.includes(`第 ${probe.card} 张纸卡，第 ${probe.question} 题，选项 ${probe.optionLabel}`) : false;
  return {
    ok: focusOk && labelOk && highlightOk && slotOk && nameOk && probe.snapPhase === 'ready',
    detail: `焦点=${probe.realFocus} 名称=${labelOk && nameOk ? '一致' : '不一致'} 高亮=${probe.snapHighlight} 栏/行=${probe.realColumn}/${slot.rowInColumn} 等待=${probe.settleAt ? '' : ''}`,
  };
}

async function run(browser) {
  const { context, page } = await newContext(browser, false);
  page.on('console', (msg) => {
    if (msg.type() === 'error') console.log('  [console error]', msg.text());
  });

  // 站点有“键盘阅卷（默认）/逐题证据”两种模式，验收只看键盘阅卷。
  // —— 冷开 ——
  await page.addInitScript(() => localStorage.setItem('answer-sheet-desk:mode', 'keyboard'));
  const navStart = performance.now();
  await page.goto(BASE, { waitUntil: 'domcontentloaded' });
  const firstWait = await waitReady(page, 8000);
  const sinceNav = performance.now() - navStart;
  const cold = await snap(page);
  console.log('\n===== 冷开 =====');
  console.log(`  导航起至首个疑点格可操作 ${sinceNav.toFixed(0)} ms（页面等待 ${firstWait.toFixed(0)} ms，会话首开 ${cold.firstOpenMs?.toFixed(0)} ms）`);
  check('冷开即进入逐格核对（首格可用且高亮）', cold.phase === 'ready' && cold.question === 1 && cold.option === 1, `卡${cold.card} 题${cold.question} 选项${cold.option}`);
  check('冷开首格焦点在真实 DOM 上', cold.focusedCell === '1:1:1', String(cold.focusedCell));
  check('冷开首开等待被记录且 ≤280 ms', cold.firstOpenMs !== null && cold.firstOpenMs <= KEY_BUDGET_MS, `${cold.firstOpenMs?.toFixed(1)} ms`);
  const firstName = cold.focusedLabel || '';
  check('可访问名称含卡号/题号/选项/可用性', firstName.includes('第 1 张纸卡') && firstName.includes('第 1 题') && firstName.includes('选项 B') && firstName.includes('可确认改判'), firstName);

  // —— 连续按方向键 36 次 ——
  console.log(`\n===== 连续按方向键 ${STEPS} 次 =====`);
  let pos = { card: cold.card, question: cold.question, option: cold.option };
  const stepProbes = [];
  let focusFailures = 0;
  for (let i = 0; i < STEPS; i += 1) {
    const forward = i < Math.ceil(STEPS / 2);
    const key = forward ? 'ArrowRight' : 'ArrowLeft';
    const res = await pressAt(page, key);
    const delta = forward ? 1 : -1;
    const index = Math.max(0, Math.min(96 * 4 - 1, (pos.question - 1) * 4 + pos.option + delta));
    pos = { card: pos.card, question: Math.floor(index / 4) + 1, option: index % 4 };
    const v = verifyProbe(res.probe);
    if (!v.ok || res.readyMs === null) {
      focusFailures += 1;
      if (focusFailures <= 3) console.log(`  ✗ ${key} #${i + 1} ${v.detail} 等待=${res.readyMs ?? '超时'}`);
    }
    stepProbes.push(res.probe);
  }
  const afterSteps = await snap(page);
  console.log(`  36 步落点：卡${afterSteps.card} 题${afterSteps.question} 选项${afterSteps.optionLabel}（题号连续，空行不占题号）`);
  const stepWaits = afterSteps.waits.filter((w) => w.kind === 'adjacent-step');
  const stepMax = Math.max(0, ...stepWaits.filter((w) => w.outcome === 'ready').map((w) => w.ms || 0));
  check(`连续 ${STEPS} 次方向键后，每次 280 ms 内焦点/名称/高亮一致`, focusFailures === 0, `${STEPS - focusFailures}/${STEPS}`);
  check('相邻步进等待全部在 280 ms 内兑现', stepWaits.length >= STEPS && stepWaits.every((w) => w.outcome === 'ready' && (w.ms ?? 999) <= KEY_BUDGET_MS), `${stepWaits.length} 次，最大 ${stepMax.toFixed(1)} ms`);
  check('36 步后焦点仍落在题格上', afterSteps.focusedCell === `${afterSteps.card}:${afterSteps.question}:${afterSteps.option}`, String(afterSteps.focusedCell));

  // —— 无题行（每栏第 13 行）被跳过 ——
  console.log('\n===== 无题行严格跳过 =====');
  const html = await page.evaluate(() => ({
    emptyRows: Array.from(document.querySelectorAll('[data-empty-row]')).map((el) => el.dataset.emptyRow),
    emptyFocusable: Array.from(document.querySelectorAll('[data-empty-row] [tabindex], [data-empty-row] button')).length,
    bandFocusable: Array.from(document.querySelectorAll('[data-band] [tabindex], [data-band] button')).length,
    totalRows: document.querySelectorAll('.kb-row').length,
    questionCount: document.querySelectorAll('.kb-row:not(.kb-row-empty)').length,
  }));
  console.log(`  无题行位置：${html.emptyRows.join('；')}；题行 ${html.questionCount} / 行 ${html.totalRows}；识别带可聚焦元素 ${html.bandFocusable}`);
  check('两栏各有一个无题行（第 13 行）', html.emptyRows.length === 2 && html.emptyRows.includes('0:12') && html.emptyRows.includes('1:12'), html.emptyRows.join(','));
  check('无题行不含任何可聚焦控件，识别带也不含', html.emptyFocusable === 0 && html.bandFocusable === 0, `空行控件 ${html.emptyFocusable} / 识别带 ${html.bandFocusable}`);
  check('每卡实际题行 96', html.questionCount === 96, String(html.questionCount));

  for (const [from, to] of [[12, 13], [60, 61]]) {
    await page.fill('#jump-question', String(from));
    await page.click('#go-question');
    await waitReady(page, 4000);
    const res = await pressAt(page, 'ArrowDown');
    const at = res.probe;
    const slotFrom = slotOf(from);
    const slotTo = slotOf(to);
    check(`无题行跳过：题 ${from} ↓ 落到题 ${to} 且不经过空行`, at.question === to && at.realFocus === `${at.card}:${to}:0` && at.snapPhase === 'ready', `${at.realFocus}`);
    check(`空行确在题 ${from} 与题 ${to} 之间（物理行 ${slotFrom.rowInColumn}→${slotTo.rowInColumn}，隔 1 个空行）`, slotTo.rowInColumn - slotFrom.rowInColumn === 2, `${slotFrom.rowInColumn} → ${slotTo.rowInColumn}`);
  }

  // —— 跨栏换题：48 → 49 与反向返回 ——
  console.log('\n===== 跨栏换题与反向返回 =====');
  await page.fill('#jump-question', '48');
  await page.click('#go-question');
  await waitReady(page, 4000);
  const at48 = await snap(page);
  check('跳到题 48 落在左栏', at48.slot.column === 0 && at48.slot.rowInColumn === 48, JSON.stringify(at48.slot));
  for (let i = 0; i < 3; i += 1) await pressAt(page, 'ArrowRight');
  const at48d = await probeFocus(page);
  check('题 48 的 D 位在左栏最后一格', at48d.realFocus === `${at48d.card}:48:3` && at48d.realColumn === 0 && at48d.realRow === 48, `${at48d.realFocus} 栏${at48d.realColumn}`);
  const cross = await pressAt(page, 'ArrowRight');
  check('跨栏换题：题 48 D → 题 49 A（栏 0→1）', cross.probe.question === 49 && cross.probe.option === 0 && cross.probe.realColumn === 1 && cross.probe.realRow === 0 && cross.probe.snapPhase === 'ready', `${cross.probe.realFocus} 栏${cross.probe.realColumn} 行${cross.probe.realRow}`);
  check('跨栏后名称指向第 49 题', (cross.probe.realLabel || '').includes('第 49 题'), cross.probe.realLabel);
  const back = await pressAt(page, 'ArrowLeft');
  check('反向返回：题 49 A → 题 48 D（栏 1→0）', back.probe.question === 48 && back.probe.option === 3 && back.probe.realColumn === 0 && back.probe.realRow === 48 && back.probe.snapPhase === 'ready', `${back.probe.realFocus} ${back.probe.realColumn}/${back.probe.realRow}`);

  // —— 远跳：跳到任意题号 ——
  console.log('\n===== 远跳到任意题号 =====');
  const farStart = performance.now();
  await page.fill('#jump-question', '79');
  await page.click('#go-question');
  const farWait = await waitReady(page, KEY_BUDGET_MS + 200);
  const far = await probeFocus(page);
  const farWall = performance.now() - farStart;
  check('远跳题号 79 在 280 ms 内可用且焦点/高亮一致', far.question === 79 && far.realFocus === `${far.card}:79:0` && (far.settleAt, farWait <= KEY_BUDGET_MS) && far.snapPhase === 'ready', `等待 ${farWait.toFixed(0)} ms（含点击 ${farWall.toFixed(0)} ms）`);
  const farSlot = slotOf(79);
  check('题 79 落在右栏（49–96），栏内物理行与几何一致', farSlot.column === 1 && farSlot.rowInColumn === 31 && far.snapFocus === `${far.card}:79:0`, JSON.stringify(farSlot));

  // —— 翻页：向前三页、回原页 ——
  console.log('\n===== 翻页：向前三页、回原页 =====');
  await page.fill('#jump-card', '10');
  await page.click('#go-card');
  await waitReady(page, 4000);
  await page.fill('#jump-question', '30');
  await page.click('#go-question');
  await waitReady(page, 4000);
  await pressAt(page, 'ArrowRight');
  const pageStart = await snap(page);
  check('翻页起点为卡 10 题 30 选项 B', pageStart.card === 10 && pageStart.question === 30 && pageStart.option === 1, `${pageStart.card}/${pageStart.question}/${pageStart.optionLabel}`);

  let cursor = { card: pageStart.card, question: pageStart.question, option: pageStart.option };
  const hopProbes = [];
  for (let i = 0; i < HOP_PAGES; i += 1) {
    const res = await pressAt(page, 'PageDown');
    const p = res.probe;
    const v = verifyProbe(p);
    const remembered = p.question === pageStart.question && p.option === pageStart.option;
    console.log(`  PageDown #${i + 1} → 卡${p.card} 题${p.question} 选项${p.optionLabel ?? p.option}（一致=${v.ok ? '是' : '否'}，原题记忆=${remembered ? '找回' : '未找回'}）`);
    hopProbes.push({ p, v, remembered, readyMs: res.readyMs });
    cursor = { card: p.card, question: p.question, option: p.option };
  }
  check(`PageDown 向前三页到卡 ${pageStart.card + HOP_PAGES}，每次焦点/名称/高亮一致`, hopProbes.every((h) => h.v.ok) && cursor.card === pageStart.card + HOP_PAGES, `最终卡 ${cursor.card}`);
  const hopRecorded = (await snap(page)).hops.filter((h) => h.kind === 'page-hop');
  console.log('  翻页等待:', hopRecorded.map((h) => `${h.from}→${h.to}: ${h.ms?.toFixed(0)} ms`).join('；'));
  check('翻页等待与快照一致且 ≤280 ms', hopRecorded.length === HOP_PAGES && hopRecorded.every((h) => h.outcome === 'ready' && (h.ms ?? 999) <= KEY_BUDGET_MS), `${hopRecorded.length} 条`);

  let backCursor = cursor;
  for (let i = 0; i < HOP_PAGES; i += 1) {
    const res = await pressAt(page, 'PageUp');
    backCursor = { card: res.probe.card, question: res.probe.question, option: res.probe.option };
  }
  const landedBack = await probeFocus(page);
  check('PageUp 反向回原页并对齐原卡 10', backCursor.card === pageStart.card, `卡 ${backCursor.card}`);
  check('返回原页找回原题 30 与选项 B', backCursor.question === 30 && backCursor.option === 1, `题${backCursor.question} 选项${backCursor.optionLabel ?? backCursor.option}`);
  check('返回原页后焦点与高亮一致', landedBack.snapPhase === 'ready' && landedBack.realFocus === landedBack.snapHighlight, String(landedBack.realFocus));
  if (!backCursor.question === 30) console.log('  （记忆未命中）');

  // —— 改判一次 ——
  console.log('\n===== 改判 =====');
  const beforeVerdict = await probeFocus(page);
  const original = { card: beforeVerdict.card, question: beforeVerdict.question, option: beforeVerdict.option };
  check('改判前焦点格为当前目标格', beforeVerdict.realFocus === `${original.card}:${original.question}:${original.option}` && beforeVerdict.realActive === 'true', String(beforeVerdict.realFocus));
  // 焦点留在题格，用数字键 2（= B）选结论。
  await page.keyboard.press('Digit2');
  const afterDigit = await probeFocus(page);
  check('数字键选结论时焦点不离开当前题格', afterDigit.realFocus === `${original.card}:${original.question}:${original.option}`, String(afterDigit.realFocus));
  const verdictText = await page.evaluate(() => document.getElementById('kb-verdict')?.textContent || '');
  check('当前结论显示为 B', verdictText.includes('当前结论：B'), verdictText.slice(0, 40));
  await page.keyboard.press('Enter');
  await page.waitForTimeout(KEY_BUDGET_MS);
  const savedSnap = await snap(page);
  const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('answer-sheet-desk:keyboard-reviews:v1') || '[]'));
  const last = stored[stored.length - 1];
  console.log('  改判落账:', JSON.stringify(last));
  check('确认键保存当前焦点格的卡号/题号/选项与实际结论', Boolean(last) && last.card === original.card && last.question === original.question && last.option === 'B' && last.verdict === 'B', last ? `卡${last.card} 题${last.question} ${last.option} → ${last.verdict}` : '无记录');
  check('保存的列与物理行与纸面几何一致', last && last.column === slotOf(original.question).column && last.physicalRow === slotOf(original.question).physicalRow, last ? `栏${last.column} 物理行${last.physicalRow}` : '无记录');
  check('改判后焦点未被保存动作挪走', savedSnap.focusedCell === `${original.card}:${original.question}:${original.option}`, String(savedSnap.focusedCell));

  // —— 加载中不得把确认键送给上一页 ——
  console.log('\n===== 加载中确认键不得落到上一页 =====');
  await page.waitForTimeout(400);
  const cardsBefore = (await snap(page)).reviews.length;
  const prevCell = (await probeFocus(page)).realFocus; await page.waitForTimeout(30);
  console.log(`  切卡前的改判记录数：${cardsBefore}`);
  await page.fill('#jump-card', '11');
  await page.click('#go-card');
  // 点击“去该卡”后 Alt 焦点在同一时刻开始 Enter —— 确保落在加载窗口内。
  await page.keyboard.press('Enter');
  await page.waitForTimeout(30);
  const loading = await probeFocus(page);
  const duringSnap = await snap(page);
  const reviewsDuring = duringSnap.reviews.length;
  console.log(`  加载窗口：phase=${loading.snapPhase} 卡=${loading.card} 真实焦点=${loading.realFocus} 旧格=${prevCell}`);
  check('切卡瞬间旧页高亮撤下（快照进入加载态或已指向新卡）', loading.snapPhase === 'loading' || duringSnap.card === 11, `phase=${loading.snapPhase} 卡=${loading.card}`);
  check('加载窗口内的 Enter 没有新增改判', reviewsDuring === cardsBefore, `${cardsBefore} → ${reviewsDuring}（旧格 ${prevCell}）`);
  check('确认按钮在加载中禁用', await page.evaluate(() => document.getElementById('confirm')?.disabled !== false), '');
  await waitReady(page, 4000);
  const landed = await probeFocus(page);
  check('加载结束落到新卡 11，不残留旧卡焦点', landed.card === 11 && landed.realFocus && landed.realFocus.startsWith('11:'), String(landed.realFocus));

  // 另开一条：确认键在主线程被延迟时也不会发给上一页（用路由挂起制造长加载）。
  const heldContext = await newContext(browser, false);
  const heldPage = heldContext.page;
  await heldPage.addInitScript(() => localStorage.setItem('answer-sheet-desk:mode', 'keyboard'));
  await heldPage.goto(BASE, { waitUntil: 'domcontentloaded' });
  await waitReady(heldPage, 8000);
  // 先选结论 A，保证若“加载中 Enter 落到上一页”会真的落账。
  await heldPage.keyboard.press('Digit1');
  const phaseBefore = (await snap(heldPage)).phase;
  await heldPage.keyboard.press('PageDown');
  const phaseRight = (await snap(heldPage)).phase;
  await heldPage.keyboard.press('Enter');
  await heldPage.waitForTimeout(30);
  const heldSnap = await snap(heldPage);
  const heldStored = await heldPage.evaluate(() => JSON.parse(localStorage.getItem('answer-sheet-desk:keyboard-reviews:v1') || '[]'));
  check('翻页加载中按 Enter 不落账', heldStored.length === 0, `记录 ${heldStored.length}；结论已选=${phaseBefore === 'ready'}`);
  check('翻页瞬间快照进入加载态（旧页不可用）', phaseRight === 'loading' && heldSnap.phase !== 'ready' || heldSnap.phase === 'ready' && heldSnap.realFocus === null, `按键时 phase=${phaseRight}，30 ms 后 phase=${heldSnap.phase}`);
  await waitReady(heldPage, 4000);
  check('翻页加载结束后落到新页', (await snap(heldPage)).card === 2, `卡 ${(await snap(heldPage)).card}`);
  await heldContext.context.close();

  // —— 保留题格控件数 ——
  const keep = await page.evaluate(() => ({
    snap: window.__KEYBOARD_REVIEW__ ? window.__KEYBOARD_REVIEW__.keepControls : null,
    total: window.__KEYBOARD_REVIEW__ ? window.__KEYBOARD_REVIEW__.totalCells : null,
    dom: document.querySelectorAll('[data-cell]').length,
    bubbles: document.querySelectorAll('.kb-bubble').length,
  }));
  console.log('\n===== 控件保留 =====');
  check('题格控件数 = 96 题 × 4 选项 = 384（快照与 DOM 双口径）', keep.snap === 384 && keep.total === 384 && keep.dom === 384 && keep.bubbles === 384, `快照 ${keep.snap} / DOM ${keep.dom}`);

  // —— 等待汇总 ——
  console.log('\n===== 等待汇总 =====');
  const finalSnap = await snap(page);
  const allWaits = [...finalSnap.waits, ...finalSnap.hops];
  const summary = {};
  for (const w of allWaits) {
    summary[w.kind] = summary[w.kind] || { n: 0, ready: 0, max: 0, timeout: 0, superseded: 0 };
    summary[w.kind].n += 1;
    if (w.outcome === 'ready') {
      summary[w.kind].ready += 1;
      summary[w.kind].max = Math.max(summary[w.kind].max, w.ms || 0);
    } else if (w.outcome === 'timeout') summary[w.kind].timeout += 1;
    else summary[w.kind].superseded += 1;
  }
  console.log('  首开:', finalSnap.firstOpenMs === null ? '未记录' : `${finalSnap.firstOpenMs.toFixed(0)} ms`, '；焦点就绪:', finalSnap.focusLatencyMs?.toFixed(0), 'ms');
  for (const [kind, s] of Object.entries(summary)) {
    console.log(`  ${kind}: ${s.n} 次，按期 ${s.ready} 次，最大 ${s.max.toFixed(0)} ms，超时 ${s.timeout}，被接管 ${s.superseded}`);
  }
  check('全程无按键等待超时', Object.values(summary).every((s) => s.timeout === 0), '');
  check('远跳等待均在 280 ms 内', (summary['far-jump']?.max || 0) <= KEY_BUDGET_MS, `${(summary['far-jump']?.max || 0).toFixed(0)} ms`);
  check('过滤掉识别带/空行后焦点序列覆盖题 1..96', await page.evaluate(() => {
    const ids = Array.from(document.querySelectorAll('[data-cell]')).map((el) => Number(el.dataset.question));
    const uniq = new Set(ids);
    return uniq.size === 96 && Math.min(...uniq) === 1 && Math.max(...uniq) === 96;
  }), '96 个题号');

  await context.close();
  return { summary, firstOpenMs: finalSnap.firstOpenMs, focusLatencyMs: finalSnap.focusLatencyMs };
}

(async () => {
  const executablePath = findChrome();
  console.log(`Chromium：${executablePath}`);
  console.log(`视口 ${VIEWPORT.width}×${VIEWPORT.height}，CPU ${CPU_SLOWDOWN}× 降速，按键预算 ${KEY_BUDGET_MS} ms`);
  const browser = await chromium.launch({ executablePath, args: ['--no-sandbox'] });
  try {
    const stats = await run(browser);
    console.log('\n===== 关键指标 =====');
    console.log(JSON.stringify(stats, null, 2));
  } finally {
    await browser.close();
  }
  const failed = results.filter((r) => !r.ok);
  console.log(`\n===== 汇总：${results.length - failed.length}/${results.length} 通过 =====`);
  if (failed.length) {
    console.log('失败项:', failed.map((f) => f.name).join('；'));
    process.exitCode = 1;
  }
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
