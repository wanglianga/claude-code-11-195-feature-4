// 一次纸卡核对会话的计时与进度记忆。
//
// 计时口径：从按键（或冷开）发生，到“目标格子已绘制且真实焦点已落定”为止。
// 一次等待只有三种结果：ready（在预算内兑现）、timeout（超预算仍未就绪）、
// superseded（尚未兑现就被下一次按键接管，不得算作可用）。

export type Phase = 'loading' | 'ready';
/** 题目口径：按键后 280 ms 内焦点/名称/高亮须一致。 */
export const KEY_BUDGET_MS = 280;

export type WaitKind = 'first-open' | 'adjacent-step' | 'page-hop' | 'far-jump';
export type WaitOutcome = 'ready' | 'timeout' | 'superseded';

export interface WaitRecord {
  kind: WaitKind;
  from: string | null;
  to: string;
  ms: number | null;
  outcome: WaitOutcome;
}

export interface RunSnapshot {
  firstOpenMs: number | null;
  focusLatencyMs: number | null;
  waits: WaitRecord[];
  hops: WaitRecord[];
  keepControls: number;
  totalCells: number;
  timedOut: boolean;
}

class RunClock {
  firstOpenMs: number | null = null;
  focusLatencyMs: number | null = null;
  readonly waits: WaitRecord[] = [];
  readonly hops: WaitRecord[] = [];
  private pending: { kind: WaitKind; to: string; from: string | null; start: number } | null = null;
  private timeoutId: ReturnType<typeof setTimeout> | null = null;
  private timedOut = false;

  /** 是否有尚未兑现的等待（切换进行中）。 */
  hasPending(): boolean {
    return this.pending !== null;
  }

  get firstPending(): boolean {
    return this.firstOpenMs === null;
  }

  reset(): void {
    if (this.timeoutId !== null) clearTimeout(this.timeoutId);
    this.timeoutId = null;
    this.pending = null;
    this.firstOpenMs = null;
    this.focusLatencyMs = null;
    this.timedOut = false;
    this.waits.length = 0;
    this.hops.length = 0;
  }

  /** 每次目标切换开始时调用。未兑现的上一段等待记为 superseded，不算可用。 */
  begin(kind: WaitKind, to: string, from: string | null, budgetMs = KEY_BUDGET_MS): void {
    if (this.pending) this.close('superseded');
    this.pending = { kind, to, from, start: performance.now() };
    if (this.timeoutId !== null) clearTimeout(this.timeoutId);
    this.timeoutId = setTimeout(() => {
      if (this.pending && this.pending.to === to) {
        this.timedOut = true;
        this.close('timeout');
      }
    }, budgetMs);
  }

  private close(outcome: WaitOutcome): void {
    if (!this.pending) return;
    if (this.timeoutId !== null) {
      clearTimeout(this.timeoutId);
      this.timeoutId = null;
    }
    const elapsed = outcome === 'timeout' ? null : performance.now() - this.pending.start;
    const record: WaitRecord = {
      kind: this.pending.kind,
      from: this.pending.from,
      to: this.pending.to,
      ms: elapsed,
      outcome,
    };
    if (record.kind === 'page-hop') this.hops.push(record);
    else this.waits.push(record);
    this.pending = null;
  }

  /** 目标格子已绘制且焦点已真实落定。 */
  settle(): void {
    if (!this.pending) return;
    const ms = performance.now() - this.pending.start;
    this.close('ready');
    if (this.focusLatencyMs === null) this.focusLatencyMs = ms;
    if (this.firstOpenMs === null) this.firstOpenMs = ms;
  }

  snapshot(keepControls: number, totalCells: number): RunSnapshot {
    return {
      firstOpenMs: this.firstOpenMs,
      focusLatencyMs: this.focusLatencyMs,
      waits: this.waits.map((w) => ({ ...w })),
      hops: this.hops.map((w) => ({ ...w })),
      keepControls,
      totalCells,
      timedOut: this.timedOut,
    };
  }
}

export const runClock = new RunClock();
