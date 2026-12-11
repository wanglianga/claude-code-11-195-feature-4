import { memo } from 'react';
import { OPTION_LABELS } from './geometry';
import { cellAccessibleName } from './labels';
import type { KeyboardReview } from './reviews';
import { inkValue } from './ink';

interface CellProps {
  card: number;
  question: number;
  option: number;
  column: number;
  row: number;
  active: boolean;
  ready: boolean;
  review: KeyboardReview | undefined;
  register: (key: string, el: HTMLButtonElement | null) => void;
  onChoose: (question: number, option: number) => void;
}

/**
 * 一个题格控件 = 某道题的某个涂点。
 * 名称带卡号、题号、选项、灰度与可用性；可用性变化会让名称随之变化。
 */
export const KeyboardCell = memo(function KeyboardCell({
  card,
  question,
  option,
  column,
  row,
  active,
  ready,
  review,
  register,
  onChoose,
}: CellProps) {
  const ink = inkValue(card, question, option);
  const label = cellAccessibleName(card, question, option, ready && active, review?.verdict ?? null);
  return (
    <button
      ref={(el) => register(`${column}:${row}:${option}`, el)}
      type="button"
      className={`kb-cell${active && ready ? ' kb-cell-active' : ''}${review ? ' kb-cell-reviewed' : ''}`}
      data-cell={`${card}:${question}:${option}`}
      data-column={column}
      data-physical-row={row}
      data-question={question}
      data-option={option}
      data-ink={ink}
      data-active={active && ready ? 'true' : 'false'}
      tabIndex={active && ready ? 0 : -1}
      aria-label={label}
      onFocus={() => {
        if (active) return;
        onChoose(question, option);
      }}
      onClick={() => {
        if (active) return;
        onChoose(question, option);
      }}
    >
      <i className="kb-bubble" style={{ backgroundColor: `rgb(${ink},${ink},${ink})` }} aria-hidden="true" />
      <span className="kb-opt">{OPTION_LABELS[option]}</span>
    </button>
  );
});
