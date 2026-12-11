// 可访问名称的纯函数：焦点一致、可访问名称一致、局部高亮一致都从这里取词。
import { OPTION_LABELS } from './geometry';
import { inkDescription, inkValue } from './ink';

export function cellAccessibleName(
  card: number,
  question: number,
  option: number,
  ready: boolean,
  reviewVerdict: string | null,
): string {
  const ink = inkValue(card, question, option);
  const verdict = reviewVerdict ? `，已改判为 ${reviewVerdict}` : '';
  return `第 ${card} 张纸卡，第 ${question} 题，选项 ${OPTION_LABELS[option]}，${inkDescription(ink)}（灰度 ${ink}）${verdict}，${
    ready ? '可确认改判' : '纸卡加载中不可确认'
  }`;
}

export function surfaceAccessibleName(card: number, question: number, option: number, ready: boolean): string {
  return ready
    ? `第 ${card} 张纸卡，第 ${question} 题，选项 ${OPTION_LABELS[option]}，纸面已就绪`
    : `第 ${card} 张纸卡加载中，第 ${question} 题，选项 ${OPTION_LABELS[option]}，不可确认`;
}
