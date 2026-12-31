import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import '../styles.css';
import '../vh.css';
import '../aq.css';
import { UpdateScreen, type UpdateScreenProps } from './UpdateScreen';
import { applyThemePack, toThemePack, type ThemePack } from '../theme-pack';
import type { UpdateInfo, UpdateState } from '../../../shared/update';

/** 獨立更新程序的畫面。資料只從 preload(update-cover)來。 */
interface CoverApi { session: { info: UpdateInfo; state: UpdateState | null; themePack?: ThemePack }; motion?: UpdateScreenProps['motion']; painted(): void; onState(cb: (s: UpdateState) => void): void }
declare global { interface Window { updateCover: CoverApi } }

function Cover() {
  const api = window.updateCover;
  const pack: ThemePack = toThemePack(api.session.themePack);
  applyThemePack(pack);
  const [state, setState] = useState<UpdateState>(api.session.state ?? { phase: 'running', stage: 'verify', ratio: 0 });
  useEffect(() => api.onState(setState), [api]);
  return <UpdateScreen state={state} info={api.session.info} motion={api.motion ?? 'still'} themePack={pack} onReady={api.painted} />;
}
createRoot(document.getElementById('root')!).render(<Cover />);
