// 两种复核模式共用同一个静态站点：
// - 默认入口是纸卡键盘阅卷（冷开即落到首个疑点格）；
// - 旧版“逐题扫描带证据”复核台保留为第二模式，从顶部链接切换。
import { createRoot } from 'react-dom/client';
import { useEffect, useState } from 'react';
import { App as StripDesk } from './App';
import { KeyboardDesk } from './keyboard/KeyboardDesk';
import './style.css';

const MODE_KEY = 'answer-sheet-desk:mode';

function Shell() {
  const [mode, setMode] = useState<'keyboard' | 'strip'>(() => {
    try {
      return localStorage.getItem(MODE_KEY) === 'strip' ? 'strip' : 'keyboard';
    } catch {
      return 'keyboard';
    }
  });
  useEffect(() => {
    try {
      localStorage.setItem(MODE_KEY, mode);
    } catch {
      /* 存储不可用时不影响使用 */
    }
  }, [mode]);
  return (
    <>
      <nav className="mode-switch" aria-label="复核模式">
        <button type="button" className={mode === 'keyboard' ? 'mode-active' : ''} onClick={() => setMode('keyboard')}>
          纸卡键盘阅卷（默认）
        </button>
        <button type="button" className={mode === 'strip' ? 'mode-active' : ''} onClick={() => setMode('strip')}>
          逐题扫描带证据
        </button>
      </nav>
      {mode === 'keyboard' ? <KeyboardDesk /> : <StripDesk />}
    </>
  );
}

createRoot(document.getElementById('root')!).render(<Shell />);
