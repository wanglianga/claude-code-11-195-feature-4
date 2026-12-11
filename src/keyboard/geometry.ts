// 纸卡键盘阅卷的纸面几何。
//
// 48 张纸卡，每张 96 题；每张纸卡横向分成左右两栏：
// - 每栏 49 个物理行，其中每栏第 13 行（0 基下标 12）是没有题目的物理空行；
// - 每栏因此只有 48 个题行，两栏合计 96 题；
// - 两栏之间是一条竖的识别带（不属于任何题），焦点序列不会进入它；
// - 题号不再按栏重置：左栏自上而下 1..48，再接着右栏自上而下 49..96。

export const CARD_COUNT = 48;
export const QUESTIONS_PER_CARD = 96;
export const COLUMN_COUNT = 2;
export const QUESTIONS_PER_COLUMN = 48;
export const COLUMN_ROWS = QUESTIONS_PER_COLUMN + 1; // 49 个物理行，含一个空行
export const EMPTY_ROW_IN_COLUMN = 12; // 每栏第 13 行（0 基）是无题行
export const PHYSICAL_ROWS = COLUMN_ROWS * COLUMN_COUNT; // 98 个物理行
export const OPTION_COUNT = 4;
export const CELL_COUNT = QUESTIONS_PER_CARD * OPTION_COUNT; // 384

export const OPTION_LABELS = ['A', 'B', 'C', 'D'] as const;
export type OptionLabel = (typeof OPTION_LABELS)[number];

export interface QuestionSlot {
  question: number; // 1..96
  column: 0 | 1; // 0 左栏，1 右栏
  rowInColumn: number; // 0..48，不含空行
  physicalRow: number; // 0..97，含空行
}

/** 题号 → 纸面位置：题号与物理行之间隔着每栏第 13 行的空行。 */
export function slotForQuestion(question: number): QuestionSlot {
  const q = Math.min(QUESTIONS_PER_CARD, Math.max(1, Math.floor(question) || 1));
  const index = q - 1;
  const column: 0 | 1 = index < QUESTIONS_PER_COLUMN ? 0 : 1;
  const columnQuestionIndex = index % QUESTIONS_PER_COLUMN;
  const rowInColumn =
    columnQuestionIndex < EMPTY_ROW_IN_COLUMN ? columnQuestionIndex : columnQuestionIndex + 1;
  return { question: q, column, rowInColumn, physicalRow: column * COLUMN_ROWS + rowInColumn };
}

/** 某栏某物理行对应的题号；无题行返回 null。 */
export function questionAtRow(column: 0 | 1, rowInColumn: number): number | null {
  if (rowInColumn < 0 || rowInColumn >= COLUMN_ROWS) return null;
  if (rowInColumn === EMPTY_ROW_IN_COLUMN) return null;
  const within = rowInColumn < EMPTY_ROW_IN_COLUMN ? rowInColumn : rowInColumn - 1;
  return column * QUESTIONS_PER_COLUMN + within + 1;
}

/** 格子的线性序号（题号 × 4 + 选项），用于左右/上下步进。 */
export function cellIndex(question: number, option: number): number {
  return (question - 1) * OPTION_COUNT + option;
}

export function cellFromIndex(index: number): { question: number; option: number } {
  const clamped = Math.min(CELL_COUNT - 1, Math.max(0, Math.floor(index)));
  return {
    question: Math.floor(clamped / OPTION_COUNT) + 1,
    option: clamped % OPTION_COUNT,
  };
}

export type ArrowKey = 'ArrowLeft' | 'ArrowRight' | 'ArrowUp' | 'ArrowDown';

/**
 * 方向键步进：
 * - 左右逐格移动，跨过一题边界即进入相邻题的首/尾选项（跨栏时题号从 48 到 49）；
 * - 上下换一题并保持选项，跨过空行时题号仍连续（12 → 14、60 → 62）。
 */
export function stepCell(
  position: { question: number; option: number },
  key: ArrowKey,
): { question: number; option: number } {
  if (key === 'ArrowLeft' || key === 'ArrowRight') {
    const delta = key === 'ArrowRight' ? 1 : -1;
    return cellFromIndex(cellIndex(position.question, position.option) + delta);
  }
  const delta = key === 'ArrowDown' ? 1 : -1;
  const question = Math.min(QUESTIONS_PER_CARD, Math.max(1, position.question + delta));
  return { question, option: position.option };
}

export function clampQuestion(value: number): number {
  return Math.min(QUESTIONS_PER_CARD, Math.max(1, Math.floor(value) || 1));
}

export function clampCard(value: number): number {
  return Math.min(CARD_COUNT, Math.max(1, Math.floor(value) || 1));
}
