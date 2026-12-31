import { createRoot } from 'react-dom/client';
import { App } from './App';
import './styles.css';
import './shell.css';
import './tray.css';
import './dialog-feed.css';
import './node-picker.css';
import './vh.css';
import './aq.css';
import { applyTheme, loadTheme } from './ThemeToggle';
import { applyThemePack, loadThemePack } from './theme-pack';
import { mountUpdate } from './update/UpdateHost';

applyTheme(loadTheme());
applyThemePack(loadThemePack());

// 主面板(PixiJS)畫字時字型要已經載入,否則會先用替代字型畫好就不再重畫;載入失敗也照常開啟。
const start = () => createRoot(document.getElementById('root')!).render(<App />);
void mountUpdate();
void (document.fonts?.load('600 13px "Saira Variable"') ?? Promise.resolve()).catch(() => undefined).finally(start);
