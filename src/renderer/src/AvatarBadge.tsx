import { memo, type CSSProperties } from 'react';
import type { AgentState, Backend } from '../../shared/types';
import { backendColorNum, hex } from './theme';
import { useAvatar } from './useAvatar';

export interface AvatarBadgeProps {
  name: string;
  character?: string;
  backend?: Backend;
  state?: AgentState;
  size?: number;
  showState?: boolean;
  className?: string;
}

/** 共用節點頭像徽章：優先顯示角色縮圖（lazy/async），無圖時退回首字圓章＋後台色邊框，右下可選狀態點。 */
export const AvatarBadge = memo(function AvatarBadge({
  name,
  character,
  backend,
  state,
  size = 22,
  showState = false,
  className = '',
}: AvatarBadgeProps) {
  const url = useAvatar(character, Boolean(character));
  const beColor = backend ? hex(backendColorNum(backend)) : 'var(--mute)';
  const initial = [...(name || '').trim()][0]?.toUpperCase() || '?';
  const style = {
    '--avb-size': `${size}px`,
    '--avb-be': beColor,
  } as CSSProperties;

  return (
    <span className={`avb ${className}`} style={style} aria-hidden="true">
      <span className="avb-disc">
        {url
          ? <img src={url} alt="" loading="lazy" decoding="async" draggable={false} />
          : <b>{initial}</b>}
      </span>
      {showState && state && <span className={`avb-dot s-${state}`} />}
    </span>
  );
});
