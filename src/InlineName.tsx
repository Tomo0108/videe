import {useEffect,useRef} from 'react';

/** Splits "clip.mp4" into ["clip", ".mp4"], so a rename keeps the file type. */
export const splitExtension = (name:string): [string, string] => { const ext = /\.[a-z0-9]{2,5}$/i.exec(name)?.[0] || ''; return ext && ext.length < name.length ? [name.slice(0, -ext.length), ext] : [name, '']; };

/**
 * A name edited in place. Enter or leaving the field saves, Esc cancels.
 * Enter while a Japanese IME is converting only confirms the conversion, so typing never saves half a word.
 */
export function InlineName({value,label,keepExtension=false,className='',maxLength=200,returnFocus,style,onCommit,onCancel}:{style?:React.CSSProperties;value:string;label:string;keepExtension?:boolean;className?:string;maxLength?:number;returnFocus?:()=>HTMLElement|null|undefined;onCommit:(name:string)=>void;onCancel:()=>void}) {
  const [base, ext] = keepExtension ? splitExtension(value) : [value, ''];
  const ref = useRef<HTMLInputElement>(null);
  const done = useRef(false);
  const before = useRef<Element|null>(typeof document === 'undefined' ? null : document.activeElement);
  useEffect(() => { const input = ref.current; if (!input) return; input.focus({preventScroll: true}); input.select(); }, []);
  const finish = (save:boolean, keyboard = false) => {
    if (done.current) return; done.current = true;
    // After Enter or Esc, keyboard focus goes back to what was renamed instead of the top of the page.
    if (keyboard) requestAnimationFrame(() => { const active = document.activeElement; if (active && active !== document.body) return; const back = before.current instanceof HTMLElement && before.current.isConnected ? before.current : returnFocus?.(); back?.focus({preventScroll: true}); });
    const next = (ref.current?.value || '').trim();
    if (!save || !next || next === base.trim()) onCancel(); else onCommit(next + ext);
  };
  return <input ref={ref} style={style} className={`inline-name ${className}`.trim()} aria-label={label} defaultValue={base} maxLength={maxLength} spellCheck={false} autoComplete="off" draggable={false}
    onKeyDown={event => {
      event.stopPropagation();
      if (event.nativeEvent.isComposing || event.keyCode === 229) return;
      if (event.key === 'Enter') { event.preventDefault(); finish(true, true); }
      else if (event.key === 'Escape') { event.preventDefault(); finish(false, true); }
    }}
    onBlur={() => finish(true)}
    onClick={event => event.stopPropagation()} onDoubleClick={event => event.stopPropagation()}
    onPointerDown={event => event.stopPropagation()} onDragStart={event => { event.preventDefault(); event.stopPropagation(); }}/>;
}
