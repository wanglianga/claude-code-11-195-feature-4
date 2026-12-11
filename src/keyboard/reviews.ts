// 纸卡键盘阅卷的改判记录：保存钉住卡号、题号、选项、判定与纸面物理位置。
export interface KeyboardReview {
  card: number;
  question: number;
  option: string; // 复核时落焦的选项
  verdict: string; // 阅卷员确认的改判结论
  column: number; // 0 左栏 / 1 右栏
  physicalRow: number; // 纸面物理行，0 基
  savedAt: number;
}

const STORE_KEY = 'answer-sheet-desk:keyboard-reviews:v1';

export function loadKeyboardReviews(): KeyboardReview[] {
  try {
    const raw = localStorage.getItem(STORE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as KeyboardReview[];
    return Array.isArray(parsed)
      ? parsed.filter((r) => r && r.card >= 1 && r.question >= 1 && r.verdict)
      : [];
  } catch {
    return [];
  }
}

/** 同一卡同一题只保留最新改判，历史仍按保存顺序排列。 */
export function upsertKeyboardReview(list: KeyboardReview[], next: KeyboardReview): KeyboardReview[] {
  const kept = list.filter((r) => !(r.card === next.card && r.question === next.question));
  return [...kept, next];
}

export function saveKeyboardReviews(list: KeyboardReview[]): void {
  localStorage.setItem(STORE_KEY, JSON.stringify(list));
}
