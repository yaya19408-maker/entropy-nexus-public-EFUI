import { useEffect, useState } from 'react';
import { VoiceEditor } from './Voice';

const clean = (e: unknown) => String((e as Error).message ?? e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

/**
 * 角色卡的檢視與編輯:新增節點面板與對話視窗的「設定」共用。
 * 角色卡存在立繪資料夾的角色子資料夾裡,同一個角色的所有節點共用一份。
 * 底下是同一個角色的聲音(語音播報用的參考錄音、錄音內容與語氣),也是同一個角色的節點共用。
 */
export function PersonaEditor({ character }: { character: string }) {
  const [text, setText] = useState('');
  const [saved, setSaved] = useState('');
  const [intro, setIntro] = useState('');
  const [savedIntro, setSavedIntro] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [max, setMax] = useState(8000);
  const [introMax, setIntroMax] = useState(600);
  const [note, setNote] = useState('');
  const [open, setOpen] = useState(false);
  useEffect(() => {
    let alive = true;
    setNote('');
    void window.nexus.getPersona(character).then(p => {
      if (!alive) return;
      setText(p.text); setSaved(p.text); setMax(p.max);
      setIntro(p.intro ?? ''); setSavedIntro(p.intro ?? '');
      setDisplayName(p.displayName ?? '');
      if (p.introMax) setIntroMax(p.introMax);
      if (p.truncated) setNote(`角色卡超過 ${p.max} 字,超出的部分不會交給 agent;儲存後會以截斷後的內容覆寫。`);
    }).catch(e => { if (alive) setNote(clean(e)); });
    return () => { alive = false; };
  }, [character]);
  const save = async () => {
    try {
      const nextText = text.trim();
      const nextIntro = intro.trim();
      await window.nexus.setPersona(character, text);
      if (window.nexus.setPersonaIntro && nextIntro !== savedIntro) {
        await window.nexus.setPersonaIntro(character, nextIntro);
      }
      setSaved(nextText); setText(nextText);
      setSavedIntro(nextIntro); setIntro(nextIntro);
      setNote('已儲存。給模型的角色設定會在下一則指令前更新；自我介紹僅影響角色卡面顯示。');
    } catch (e) { setNote(clean(e)); }
  };
  const dirty = text.trim() !== saved || intro.trim() !== savedIntro;
  const shownName = displayName && displayName !== character ? `${displayName}（資料夾：${character}）` : character;
  return (
    <>
    <div className="persona-edit">
      <div className="persona-head">
        <span>角色卡 · {shownName}</span>
        <span className="note">{saved ? `${saved.length} 字` : '尚未設定'}</span>
        <span className="spacer" />
        <button className="ghost" onClick={() => setOpen(v => !v)}>{open ? '收起' : saved || savedIntro ? '檢視/編輯' : '撰寫'}</button>
      </div>
      {open && (
        <>
          <textarea value={text} maxLength={max} rows={6} onChange={e => setText(e.target.value)}
            placeholder="寫下這個角色的身分、說話風格與職責,例如:你是嚴格的 QA 審查員,回覆簡潔、先列出風險……" />
          <div className="persona-head">
            <span className="note">自我介紹（第一人稱，顯示於角色卡面）</span>
            <span className="spacer" />
            <span className="note">{intro.length} / {introMax} 字</span>
          </div>
          <textarea value={intro} maxLength={introMax} rows={3} onChange={e => setIntro(e.target.value)}
            placeholder="選填。例如：我是……；未填寫時卡面維持顯示原本內容。上方給模型的設定原文不會自動改寫。" />
          <div className="persona-head">
            <span className="note">{text.length} / {max} 字。同一個角色的節點共用這份角色卡。</span>
            <span className="spacer" />
            <button className="primary" disabled={!dirty} onClick={() => void save()}>儲存角色卡</button>
          </div>
        </>
      )}
      {note && <span className="note">{note}</span>}
    </div>
    <VoiceEditor character={character} />
    </>
  );
}
