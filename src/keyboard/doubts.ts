// 纸卡键盘阅卷的疑点单。首个疑点即冷开进入并落焦的格子。
import { type OptionLabel } from './geometry';

export interface KeyboardDoubt {
  card: number; // 1..48
  question: number; // 1..96
  option: OptionLabel;
  kind: 'light' | 'double' | 'blank';
  note: string;
}

export const KEYBOARD_DOUBTS: KeyboardDoubt[] = [
  { card: 1, question: 1, option: 'B', kind: 'light', note: 'B 位浅色涂点，扫描机阈值无法判定' },
  { card: 1, question: 12, option: 'D', kind: 'light', note: '空行前最后一题的 D 位浅涂' },
  { card: 1, question: 48, option: 'C', kind: 'double', note: '跨栏前最后一题 C、D 双涂' },
  { card: 2, question: 61, option: 'A', kind: 'blank', note: '右栏空行后首题整题留空' },
  { card: 7, question: 96, option: 'B', kind: 'light', note: '末题 B 位浅涂' },
];

export const FIRST_DOUBT = KEYBOARD_DOUBTS[0];

export const DOUBT_KIND_LABEL: Record<KeyboardDoubt['kind'], string> = {
  light: '浅涂',
  double: '双涂',
  blank: '空白',
};
