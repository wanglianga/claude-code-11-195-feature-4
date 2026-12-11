// 合成纸卡的涂点灰度。所有取值只由（卡号, 题号, 选项）决定，重开可复现。
// 浅涂约 132、深涂约 48、纸面底色约 214–227，与样本说明一致。
import { KEYBOARD_DOUBTS } from './doubts';
import { type OptionLabel } from './geometry';

export const OPTION_INDEX: Record<OptionLabel, number> = { A: 0, B: 1, C: 2, D: 3 };

function hash(card: number, question: number, option: number): number {
  let n = (card * 7919 + question * 131 + option * 17 + 0x9e3779b9) >>> 0;
  n ^= n >>> 16;
  n = Math.imul(n, 0x85ebca6b) >>> 0;
  n ^= n >>> 13;
  return n >>> 0;
}

export function paperTone(card: number, question: number, option: number): number {
  return 214 + (hash(card, question, option) % 14);
}

/** 某题某选项涂点的灰度。疑点单上的题目按疑点类型生成；其余按确定性哈希生成。 */
export function inkValue(card: number, question: number, option: number): number {
  const doubt = KEYBOARD_DOUBTS.find((d) => d.card === card && d.question === question);
  if (doubt) {
    const base = OPTION_INDEX[doubt.option];
    if (doubt.kind === 'blank') return paperTone(card, question, option);
    if (doubt.kind === 'light') return option === base ? 132 : paperTone(card, question, option);
    if (doubt.kind === 'double') {
      return option === base || option === Math.min(3, base + 1) ? 48 : paperTone(card, question, option);
    }
  }
  const h = hash(card, question, option);
  return h % 11 === 0 ? 54 + (h % 22) : paperTone(card, question, option);
}

export function inkDescription(ink: number): string {
  if (ink < 90) return '深涂';
  if (ink < 185) return '浅涂（疑点）';
  return '未涂';
}
