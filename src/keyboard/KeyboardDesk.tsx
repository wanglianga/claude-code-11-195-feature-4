import { useCallback, useEffect, useRef, useState } from 'react';
import { DOUBT_KIND_LABEL, FIRST_DOUBT, KEYBOARD_DOUBTS } from './doubts';
import {
  CARD_COUNT,
  CELL_COUNT,
  COLUMN_ROWS,
  OPTION_LABELS,
  QUESTIONS_PER_CARD,
  type ArrowKey,
  clampCard,
  clampQuestion,
  questionAtRow,
  slotForQuestion,
  stepCell,
} from './geometry';
import { inkValue } from './ink';
import { cellAccessibleName, surfaceAccessibleName } from './labels';
import { KeyboardCell } from './KeyboardCell';
import { loadKeyboardReviews, saveKeyboardReviews, upsertKeyboardReview, type KeyboardReview } from './reviews';
import { KEY_BUDGET_MS, type Phase, runClock } from './runStore';

interface Position {
  card: number;
  question: number;
  option: number;
}

/**
 * 一次切卡要留下可观测的“加载中”窗口：即使资源就在内存里，
 * 也异步开启新纸卡；窗口内旧页确认键不可用，晚到的旧卡响应按卡号丢弃。
 */
const CARD_OPEN_MS = 120;

const VERDICT_OPTIONS = ['A', 'B', 'C', 'D', '双涂', '留空'];

const gridCellKey = (column: number, row: number, option: number): string => `${column}:${row}:${option}`;
const targetKey = (pos: Position): string => `${pos.card}/${pos.question}/${pos.option}`;

function samePosition(a: Position, b: Position): boolean {
  return a.card === b.card && a.question === b.question && a.option === b.option;
}

export function KeyboardDesk() {
  const [phase, setPhase] = useState<Phase>('loading');
  const [positionState, setPositionState] = useState<Position>(() => ({
    card: FIRST_DOUBT.card,
    question: FIRST_DOUBT.question,
    option: OPTION_LABELS.indexOf(FIRST_DOUBT.option),
  }));
  const [verdict, setVerdict] = useState('');
  const [reviews, setReviews] = useState<KeyboardReview[]>(() => loadKeyboardReviews());
  const [questionInput, setQuestionInput] = useState('1');
  const [cardInput, setCardInput] = useState('1');
  const [, forceRender] = useRenderTick();

  const phaseRef = useRef<Phase>('loading');
  const positionRef = useRef(positionState);
  const readyCardRef = useRef<number | null>(null);
  const openSeq = useRef(0);
  const blockedConfirms = useRef(0);
  const rememberedPage = useRef(new Map<number, { question: number; option: number }>());
  const cellRefs = useRef(new Map<string, HTMLButtonElement>());
  const surfaceRef = useRef<HTMLElement>(null);
  const zoomRef = useRef<HTMLCanvasElement>(null);
  const booted = useRef(false);

  const currentPhase = (value: Phase): void => {
    phaseRef.current = value;
    setPhase(value);
  };

  const setPosition = (next: Position): void => {
    positionRef.current = next;
    setPositionState(next);
  };

  /** 异步开启一张纸卡；按卡号与开启序号双重丢弃晚到响应。 */
  const openCard = useCallback((card: number) => {
    const seq = (openSeq.current += 1);
    setTimeout(() => {
      if (seq !== openSeq.current) return;
      if (positionRef.current.card !== card) return;
      readyCardRef.current = card;
      currentPhase('ready');
      setPhase('ready');
    }, CARD_OPEN_MS);
  }, []);

  const boot = useCallback(() => {
    const pos = positionRef.current;
    runClock.reset();
    runClock.begin('first-open', targetKey(pos), null, 5000);
    currentPhase('loading');
    openCard(pos.card);
  }, [openCard]);

  useEffect(() => {
    if (booted.current) return;
    booted.current = true;
    boot();
  }, [boot]);

  // 快照：供自动化读取真实焦点、可访问名称、局部高亮与等待/保留计数。
  const publishSnapshot = useCallback(() => {
    const pos = positionRef.current;
    const active = document.activeElement as HTMLElement | null;
    const slot = slotForQuestion(pos.question);
    const isCell = Boolean(active?.dataset.cell);
    const snap = runClock.snapshot(CELL_COUNT, CELL_COUNT);
    const snapshot = {
      phase: phaseRef.current,
      card: pos.card,
      question: pos.question,
      option: pos.option,
      optionLabel: OPTION_LABELS[pos.option],
      slot,
      focusedCell: isCell ? active!.dataset.cell ?? null : null,
      focusedLabel: isCell ? active!.getAttribute('aria-label') : null,
      focusedActive: isCell ? active!.dataset.active ?? null : null,
      focusedColumn: isCell ? Number(active!.dataset.column) : null,
      focusedRow: isCell ? Number(active!.dataset.physicalRow) : null,
      surfaceLabel: surfaceRef.current?.getAttribute('aria-label') ?? null,
      highlight:
        phaseRef.current === 'ready' &&
        cellRefs.current.get(gridCellKey(slot.column, slot.rowInColumn, pos.option))?.dataset.active === 'true'
          ? `${pos.card}:${pos.question}:${pos.option}`
          : null,
      keepControls: CELL_COUNT,
      totalCells: CELL_COUNT,
      blockedConfirms: blockedConfirms.current,
      monitor: (window as unknown as { __KEYBOARD_MONITOR__?: { focus: string | null } }).__KEYBOARD_MONITOR__ ?? null,
      firstOpenMs: snap.firstOpenMs,
      focusLatencyMs: snap.focusLatencyMs,
      waits: snap.waits,
      hops: snap.hops,
      timedOut: snap.timedOut,
      reviews: loadKeyboardReviews(),
      verdictSelected: document.getElementById('kb-verdict')?.textContent ?? '',
    };
    const w = window as unknown as { __KEYBOARD_REVIEW__?: Record<string, unknown> };
    w.__KEYBOARD_REVIEW__ = snapshot;
  }, []);

  /** 切换目标的唯一入口。切卡时先进入 loading，旧页确认键立即失效。 */
  const moveTo = useCallback(
    (next: Position, kind: 'adjacent-step' | 'page-hop' | 'far-jump') => {
      if (phaseRef.current !== 'ready') return;
      const prev = positionRef.current;
      if (samePosition(prev, next)) return;
      const from = targetKey(prev);
      setVerdict(''); // 换格即作废尚未确认的结论，避免把旧结论带到新格
      if (next.card !== prev.card) {
        // 同步撤走旧格焦点：加载窗口内的按键不可能落到上一页的格子上。
        (document.activeElement as HTMLElement | null)?.blur();
        rememberedPage.current.set(prev.card, { question: prev.question, option: prev.option });
        runClock.begin(kind, targetKey(next), from);
        currentPhase('loading');
        readyCardRef.current = null;
        setPosition(next);
        surfaceRef.current?.focus({ preventScroll: true });
        publishSnapshot();
        openCard(next.card);
        return;
      }
      runClock.begin(kind, targetKey(next), from);
      setPosition(next);
    },
    [openCard],
  );

  const step = useCallback(
    (key: ArrowKey) => {
      if (phaseRef.current !== 'ready') return;
      const pos = positionRef.current;
      const moved = stepCell({ question: pos.question, option: pos.option }, key);
      moveTo({ card: pos.card, ...moved }, 'adjacent-step');
    },
    [moveTo],
  );

  const turnPage = useCallback(
    (delta: -1 | 1) => {
      if (phaseRef.current !== 'ready') return;
      const pos = positionRef.current;
      const card = clampCard(pos.card + delta);
      if (card === pos.card) return;
      const remembered = rememberedPage.current.get(card);
      moveTo(
        { card, question: remembered?.question ?? 1, option: remembered?.option ?? 0 },
        'page-hop',
      );
    },
    [moveTo],
  );

  const settle = useCallback(() => {
    runClock.settle();
    const pos = positionRef.current;
    rememberedPage.current.set(pos.card, { question: pos.question, option: pos.option });
    forceRender();
  }, [forceRender]);

  const confirm = useCallback(() => {
    const pos = positionRef.current;
    const active = document.activeElement as HTMLElement | null;
    const ready = phaseRef.current === 'ready' && readyCardRef.current === pos.card;
    const focusMatches =
      active?.dataset.cell === `${pos.card}:${pos.question}:${pos.option}` && active?.dataset.active === 'true';
    if (!ready || !focusMatches || !verdict) {
      blockedConfirms.current += 1;
      forceRender();
      return;
    }
    const slot = slotForQuestion(pos.question);
    const review: KeyboardReview = {
      card: pos.card,
      question: pos.question,
      option: OPTION_LABELS[pos.option],
      verdict,
      column: slot.column,
      physicalRow: slot.physicalRow,
      savedAt: Date.now(),
    };
    const next = upsertKeyboardReview(loadKeyboardReviews(), review);
    saveKeyboardReviews(next);
    setReviews(next);
    setVerdict('');
    publishSnapshot();
    forceRender();
  }, [forceRender, verdict]);

  // 目标就绪：把真实焦点放到目标格，下一帧确认焦点后兑现等待。
  useEffect(() => {
    if (phase !== 'ready' || readyCardRef.current !== positionState.card) return;
    const slot = slotForQuestion(positionState.question);
    const el = cellRefs.current.get(gridCellKey(slot.column, slot.rowInColumn, positionState.option));
    if (!el) return;
    if (document.activeElement !== el) el.focus({ preventScroll: true });
    el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    let frame = requestAnimationFrame(() => {
      if (document.activeElement !== el) return;
      settle();
      frame = requestAnimationFrame(() => {
        if (document.activeElement !== el) return;
        publishSnapshot();
      });
    });
    return () => cancelAnimationFrame(frame);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase, positionState.card, positionState.question, positionState.option, settle]);

  // 加载中把焦点落在中性的纸卡加载面，确认键无从落到旧页格子上。
  useEffect(() => {
    if (phase === 'loading') surfaceRef.current?.focus({ preventScroll: true });
  }, [phase, positionState.card]);

  // 键盘绑定：方向键逐格、PageUp/PageDown 翻页、Enter 确认改判。
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      const el = event.target as HTMLElement | null;
      const tag = el?.tagName;
      if (tag === 'INPUT' || tag === 'SELECT') return;
      if (event.key === 'PageDown' || event.key === 'PageUp') {
        event.preventDefault();
        turnPage(event.key === 'PageDown' ? 1 : -1);
        return;
      }
      if (event.key === 'Enter') {
        if (tag === 'BUTTON' && !el?.dataset?.cell) return; // 让按钮自己的 Enter 走点击逻辑
        event.preventDefault();
        confirm();
        return;
      }
      if (event.key >= '1' && event.key <= '6' && el?.dataset?.cell) {
        // 焦点停在题格上时用数字键选结论，焦点不离开当前格。
        event.preventDefault();
        setVerdict(VERDICT_OPTIONS[Number(event.key) - 1]);
        return;
      }
      if (event.key === 'ArrowLeft' || event.key === 'ArrowRight' || event.key === 'ArrowUp' || event.key === 'ArrowDown') {
        event.preventDefault();
        step(event.key as ArrowKey);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [confirm, step, turnPage]);



  // 跳到任意题号 / 任意纸卡。
  const jumpQuestion = useCallback(
    (raw: string) => {
      const q = clampQuestion(Number(raw));
      setQuestionInput(String(q));
      if (phaseRef.current !== 'ready') return;
      const pos = positionRef.current;
      moveTo({ card: pos.card, question: q, option: 0 }, 'far-jump');
    },
    [moveTo],
  );

  const jumpCard = useCallback(
    (raw: string) => {
      const card = clampCard(Number(raw));
      setCardInput(String(card));
      if (phaseRef.current !== 'ready') return;
      const remembered = rememberedPage.current.get(card);
      moveTo(
        { card, question: remembered?.question ?? 1, option: remembered?.option ?? 0 },
        'far-jump',
      );
    },
    [moveTo],
  );

  const reviewFor = useCallback(
    (card: number, question: number): KeyboardReview | undefined =>
      reviews.find((r) => r.card === card && r.question === question),
    [reviews],
  );

  const slot = slotForQuestion(positionState.question);
  const ready = phase === 'ready';
  const surfaceLabel = surfaceAccessibleName(positionState.card, positionState.question, positionState.option, ready);
  const currentName = cellAccessibleName(
    positionState.card,
    positionState.question,
    positionState.option,
    ready,
    reviewFor(positionState.card, positionState.question)?.verdict ?? null,
  );

  const choose = useCallback(
    (question: number, option: number) => {
      if (phaseRef.current !== 'ready') return;
      const pos = positionRef.current;
      moveTo({ card: pos.card, question, option }, 'adjacent-step');
    },
    [moveTo],
  );

  const registerCell = useCallback((key: string, el: HTMLButtonElement | null) => {
    if (el) cellRefs.current.set(key, el);
    else cellRefs.current.delete(key);
  }, []);

  function lastWaitLabel(kind: 'adjacent-step' | 'page-hop' | 'far-jump'): string {
    const pool = kind === 'page-hop' ? runClock.hops : runClock.waits;
    const hits = pool.filter((w) => w.kind === kind && w.outcome === 'ready');
    if (hits.length === 0) return '待测';
    const last = hits[hits.length - 1];
    return `${Math.round(last.ms ?? 0)} ms`;
  }

  const rows = Array.from({ length: COLUMN_ROWS }, (_, i) => i);

  // 当前格的四个涂点预览：局部高亮的视觉落点，与焦点/名称同源。
  useEffect(() => {
    const canvas = zoomRef.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;
    ctx.fillStyle = '#f4f6f2';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = '#24332e';
    ctx.font = '13px system-ui, sans-serif';
    ctx.fillText(`第 ${positionState.card} 张纸卡 · 第 ${positionState.question} 题`, 10, 16);
    for (let option = 0; option < OPTION_LABELS.length; option += 1) {
      const ink = inkValue(positionState.card, positionState.question, option);
      const cx = 32 + option * 56;
      const cy = 46;
      ctx.beginPath();
      ctx.arc(cx, cy, 14, 0, Math.PI * 2);
      ctx.strokeStyle = '#8b9a92';
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(cx, cy, 10, 0, Math.PI * 2);
      ctx.fillStyle = `rgb(${ink},${ink},${ink})`;
      ctx.fill();
      ctx.fillStyle = '#24332e';
      ctx.font = 'bold 12px system-ui, sans-serif';
      ctx.fillText(OPTION_LABELS[option], cx - 4, cy + 32);
      if (option === positionState.option) {
        ctx.beginPath();
        ctx.arc(cx, cy, 18, 0, Math.PI * 2);
        ctx.strokeStyle = '#1f6f5c';
        ctx.lineWidth = 3;
        ctx.stroke();
      }
    }
  }, [positionState.card, positionState.question, positionState.option, phase]);

  return (
    <main className="kb-desk">
      <header className="kb-head">
        <h1>答题卡疑点复核台 · 纸卡键盘阅卷</h1>
        <p className="sub">
          48 张纸卡、每张 96 题，左右两栏；方向键逐格核对涂点，PageUp/PageDown 翻页，Enter 确认改判
        </p>
      </header>

      <section className="kb-controls" aria-label="纸卡选择">
        <label>
          纸卡
          <input
            id="jump-card"
            type="number"
            min={1}
            max={CARD_COUNT}
            value={cardInput}
            onChange={(e) => setCardInput(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && jumpCard(cardInput)}
          />
        </label>
        <button type="button" id="go-card" onClick={() => jumpCard(cardInput)}>
          去该卡
        </button>
        <label>
          目标题号
          <input
            id="jump-question"
            type="number"
            min={1}
            max={QUESTIONS_PER_CARD}
            value={questionInput}
            onChange={(e) => setQuestionInput(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && jumpQuestion(questionInput)}
            aria-label="目标题号，1 到 96"
          />
        </label>
        <button type="button" id="go-question" onClick={() => jumpQuestion(questionInput)}>
          跳到题号
        </button>
        <label>
          改判结论
          <select id="verdict" value={verdict} disabled={!ready} onChange={(e) => setVerdict(e.target.value)}>
            <option value="">选择结论</option>
            {VERDICT_OPTIONS.map((label) => (
              <option key={label} value={label}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <button type="button" id="confirm" onClick={confirm} disabled={!ready || !verdict}>
          确认改判（Enter）
        </button>
      </section>

      <p className="kb-status" id="status" data-phase={phase} aria-live="polite">
        {ready
          ? `第 ${positionState.card} 张纸卡 · 第 ${positionState.question} 题 · 选项 ${OPTION_LABELS[positionState.option]} · 可确认`
          : `第 ${positionState.card} 张纸卡加载中 · 目标第 ${positionState.question} 题 · 选项 ${OPTION_LABELS[positionState.option]} · 不可确认`}
      </p>

      <section
        className="kb-paper"
        id="review-surface"
        ref={surfaceRef}
        tabIndex={-1}
        role="group"
        aria-label={surfaceLabel}
        data-phase={phase}
        data-card={positionState.card}
        data-question={positionState.question}
        data-option={positionState.option}
        data-loading={ready ? 'false' : 'true'}
      >
        <div className="kb-zoom-row">
          <canvas
            id="kb-zoom"
            ref={zoomRef}
            width={240}
            height={82}
            aria-label={`第 ${positionState.card} 张纸卡第 ${positionState.question} 题四个涂点预览`}
          />
          <div className="kb-legend">
            <span className="kb-chip kb-chip-doubt">疑点 {KEYBOARD_DOUBTS.length} 处</span>
            <span className="kb-chip">每卡可落焦题格 {CELL_COUNT} 个</span>
            <span className="kb-chip" id="keep-controls">
              浏览器为后续访问保留题格控件 {CELL_COUNT} 个
            </span>
            <span className="kb-chip kb-chip-pos">
              {slot.column === 0 ? '左栏' : '右栏'} · 物理第 {slot.physicalRow + 1} 行
            </span>
          </div>
        </div>

        <div className="kb-scroll">
          <div className="kb-grid">
            {([0, 1] as const).map((column) => (
              <div className="kb-column" data-column={column} key={column}>
                <div className="kb-column-head">
                  {column === 0 ? '左栏' : '右栏'}（题号连续）
                </div>
                {rows.map((row) => {
                  const question = questionAtRow(column, row);
                  if (question === null) {
                    return (
                      <div
                        className="kb-row kb-row-empty"
                        key={`empty-${column}-${row}`}
                        data-empty-row={`${column}:${row}`}
                        role="presentation"
                        aria-label={`本栏物理第 ${row + 1} 行无题目，焦点跳过`}
                      >
                        无题行（第 {row + 1} 行）
                      </div>
                    );
                  }
                  const rowActive = slot.column === column && slot.rowInColumn === row;
                  return (
                    <div className={`kb-row${rowActive ? ' kb-row-active' : ''}`} key={`row-${column}-${row}`}>
                      <span className="kb-qnum" aria-hidden="true">
                        {question}
                      </span>
                      {OPTION_LABELS.map((_label, option) => {
                        const active = positionState.question === question && positionState.option === option;
                        return (
                          <KeyboardCell
                            key={gridCellKey(column, row, option)}
                            card={positionState.card}
                            question={question}
                            option={option}
                            column={column}
                            row={row}
                            active={active}
                            ready={ready}
                            review={reviewFor(positionState.card, question)}
                            register={registerCell}
                            onChoose={choose}
                          />
                        );
                      })}
                    </div>
                  );
                })}
              </div>
            ))}
            <div className="kb-band" data-band="true" role="presentation" aria-label="两栏之间的识别带，不属于任何题，焦点跳过">
              识别带（无题）
            </div>
          </div>
        </div>
      </section>

      <section className="kb-footer" aria-label="核对记录">
        <p className="kb-hint" id="kb-verdict">
          当前结论：{verdict || '未选择'}（焦点在题格时按数字键 1–6 选择，不离开当前格；Enter 确认）
        </p>
        <p className="kb-hint" id="kb-focus">
          当前焦点：{currentName}
        </p>
        <p className="kb-hint" id="kb-wait-hint" data-budget={KEY_BUDGET_MS}>
          每次按键后 {KEY_BUDGET_MS} ms 内，真实焦点、可访问名称与局部高亮须一致
        </p>
        <p className="kb-hint" id="kb-saved">
          已保存改判 {reviews.length} 条
          {reviews.length > 0
            ? `（最后：第 ${reviews[reviews.length - 1].card} 张 · 第 ${reviews[reviews.length - 1].question} 题 · ${
                reviews[reviews.length - 1].verdict
              }）`
            : ''}
        </p>
        <p className="kb-hint" id="kb-wait-record">
          等待记录：首开 {runClock.snapshot(CELL_COUNT, CELL_COUNT).firstOpenMs === null ? '待测' : `${Math.round(runClock.snapshot(CELL_COUNT, CELL_COUNT).firstOpenMs!)} ms`}
          ；最近相邻步进 {lastWaitLabel('adjacent-step')}；最近翻页 {lastWaitLabel('page-hop')}；最近远跳 {lastWaitLabel('far-jump')}
        </p>
        <p className="kb-hint" id="kb-doubts">
          疑点单：{KEYBOARD_DOUBTS.map((d) => `卡${d.card}·题${d.question}·${d.option}（${DOUBT_KIND_LABEL[d.kind]}）`).join('；')}
        </p>
      </section>
    </main>
  );
}

/** 微小的重渲染信号，供焦点落定与快照刷新使用。 */
function useRenderTick(): [number, () => void] {
  const [tick, setTick] = useState<number>(0);
  const bump = useCallback(() => setTick((n: number) => n + 1), []);
  return [tick, bump];
}
