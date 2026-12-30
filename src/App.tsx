import {ChoiceMenu} from './ChoiceMenu';
import {InlineName} from './InlineName';
import {Modal} from './Modal';
import { mseStream, type MseStream } from './live-mse';
import { MpvMedia } from './mpv-media';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowDown, ArrowDownWideNarrow, ArrowUp, Camera, Check, LockKeyholeOpen, LockKeyhole, Loader2, Repeat, Repeat1, RotateCw, LayoutGrid, List, Info, SkipBack, ArrowLeft, Captions, Film, Folder, FolderOpen, Gauge, Layers, ListVideo, Maximize, Minimize, Pause, PictureInPicture2, Play, RotateCcw, Rewind, FastForward, Scissors, Search, Settings2, SkipForward, Trash2, Upload, Volume2, VolumeX, X, Zap, ZoomIn, ZoomOut, ChevronDown, ChevronRight, Ellipsis, Clock3, Heart, CircleHelp, BookOpen, Sparkles, Pencil } from 'lucide-react';
import { normalizePreferences, nextOnEnded, SPEEDS, stepSpeed, type Preferences } from './preferences.mjs';
import appPackage from '../package.json';
import type { LucideIcon, LucideProps } from 'lucide-react';
import { readLibrary, readMediaBlob, renameItems, saveItem, saveItems, savePosition, removeItem, type MediaItem } from './store';
import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core';

type OpenedFile = { url: string; path: string; name: string; type: string };
/** Native iOS bridge (SceneDelegate.swift) for files opened from Files, Share or "Open in". */
const VideeOpen = registerPlugin<{ takePending(): Promise<{ files: OpenedFile[] }>; release(options: { path: string }): Promise<void>; addListener(event: 'filesOpened', callback: () => void): Promise<PluginListenerHandle> }>('VideeOpen');
import { isVideo, timeLabel, sizeLabel, toVtt, clampTime, clipLoop, codecLabel, codecName, timecode, normalizeSegments, splitSegments, segmentsDuration, quarterTurn, rotationFit } from './media.mjs';
import {Organization,readCollections,importedName,type Collection} from './organization';
import {placeInFolders,sourceFolderGroups,sourceFolderName,moveToFolder} from './collections.mjs';
import {SecuritySettings} from './security';
import {rotateImage, useThumbnails} from './thumbnails';
import { compareMedia, DEFAULT_DIR, matchesQuery, nextSortPref, readFolderSort, sortKey, writeFolderSort, type LibrarySort } from './library-sort.mjs';
import { EditorPanel, ExportDialog, newSegmentId, type Segment } from './Editor';
import { Sidebar, type View } from './Sidebar';
import { VideoCard, FolderCard, extension, type CardActions } from './VideoCard';
import type { Analysis, ExportOptions } from './env';
import { QuickGuide, currentEdition, isGuideShortcut } from './QuickGuide';
import { ProductTour } from './ProductTour';
import { markTourSeen, shouldAutoStartTour } from './onboarding.mjs';
import { errorText, getLanguage, languageFromUrl, LANGUAGES, locale, setLanguage, t } from './i18n.mjs';

const KEY_LABELS: Record<string, string> = { space: '␣', left: '←', right: '→', up: '↑', down: '↓', esc: 'esc' };
function ShortcutKeys({ keys }: { keys: string[] }) {
  return <>{keys.map(key => <kbd key={key}>{KEY_LABELS[key] || key}</kbd>)}</>;
}

type GpuStatus = { videoDecode: string; gpuCompositing: string; rasterization: string; encoder?: string };
type Engine = 'direct' | 'live' | 'mpv';
/** Controls fade after this much stillness while playing, and almost at once when the pointer leaves the player. */
const CHROME_IDLE_MS = 1600;
const ZOOM_STEPS = [1, 1.25, 1.5, 2, 3, 4];
const CHROME_LEAVE_MS = 150;
type JobKind = 'convert' | 'export';
// Files above this size start in live playback instead of waiting for a remux.
const SORT_COLUMNS: { id: LibrarySort; label: string }[] = [
  { id: 'name', label: 'Name' },
  { id: 'duration', label: 'Duration' },
  { id: 'size', label: 'Size' },
  { id: 'recent', label: 'Played' },
];
const ENCODER_NAMES: Record<string, string> = { h264_videotoolbox: 'VideoToolbox (GPU)', h264_nvenc: 'NVIDIA NVENC (GPU)', h264_qsv: 'Intel Quick Sync (GPU)', h264_amf: 'AMD AMF (GPU)', libx264: 'x264 (CPU)' };
function gpuStatusLabel(value: string) {
  if (['enabled', 'enabled_on', 'enabled_force'].includes(value)) return t('Hardware accelerated');
  if (['disabled_software', 'unavailable_software'].includes(value)) return t('Software fallback');
  if (value === 'unknown') return t('Unavailable');
  return t('Disabled or unavailable');
}
function durationLabel(seconds: number) {
  if (!(seconds > 0)) return '';
  const h = Math.floor(seconds / 3600), m = Math.round((seconds % 3600) / 60);
  return h ? t('{h}h {m}m', { h, m }) : t('{m}m', { m: Math.max(1, m) });
}
function getPreferences(): Preferences {
  let prefs: Preferences;
  try { prefs = normalizePreferences(JSON.parse(localStorage.getItem('videe-preferences') || '{}')); } catch { prefs = normalizePreferences(null); }
  const requested = languageFromUrl();
  return requested ? { ...prefs, language: requested } : prefs;
}
function LoopRangeIcon({ size = 18, color, absoluteStrokeWidth: _absoluteStrokeWidth, strokeWidth: _strokeWidth, ...props }: LucideProps) {
  const ink = color ?? 'currentColor';
  return <svg xmlns="http://www.w3.org/2000/svg" width={size} height={size} viewBox="0 0 24 24" fill="none" {...props}><path d="M5 12h14" stroke={ink} strokeWidth="2.4"/><circle cx="5" cy="12" r="3.3" fill={ink}/><circle cx="19" cy="12" r="3.3" fill={ink}/></svg>;
}
function IconButton({ icon: Icon, label, onClick, disabled, active, className = '' }: { icon: LucideIcon | typeof LoopRangeIcon; label: string; onClick?: () => void; disabled?: boolean; active?: boolean; className?: string }) { return <button className={`icon-button ${active ? 'active' : ''} ${className}`} onClick={onClick} disabled={disabled} aria-pressed={active} aria-label={label} title={label}><Icon size={18} strokeWidth={1.8} aria-hidden="true"/></button>; }
/** True when the focused control uses this key itself (typing, a slider's arrows, a button's Space),
 *  so the player's shortcut must not also act on it. Other keys still reach the player, so clicking a
 *  control never leaves the keyboard shortcuts dead. */
function ownsKey(e: KeyboardEvent) {
  const target = e.target as HTMLElement | null;
  if (!target?.closest) return false;
  if (target.closest('textarea,select,[contenteditable]:not([contenteditable="false"])')) return true;
  const input = target.closest('input');
  if (input) {
    const type = input.type;
    if (type === 'range') return /^(Arrow|Home$|End$|Page)/.test(e.key);
    if (type === 'checkbox' || type === 'radio') return e.key === ' ' || e.key.startsWith('Arrow');
    return true;
  }
  if (target.closest('button,summary,a,[role="button"]')) return e.key === ' ' || e.key === 'Enter';
  return false;
}
function withTimeout<T>(promise: Promise<T>, ms: number) { return Promise.race([promise, new Promise<never>((_, reject) => setTimeout(() => reject(new Error('timeout')), ms))]); }
export default function App() {
  const [items, setItems] = useState<MediaItem[]>([]); const itemsRef = useRef(items); itemsRef.current = items;
  const [ready, setReady] = useState(false); const [view, setView] = useState<View>('all');
  const [viewSlide, setViewSlide] = useState<'in' | 'fwd' | 'back' | 'grid' | 'list'>('in');
  const [collections,setCollections]=useState(readCollections); const collectionsRef = useRef(collections); collectionsRef.current = collections;
  const [scope,setScope]=useState('');
  const [folderSort,setFolderSort]=useState(readFolderSort);
  const [selected,setSelected]=useState<string[]>([]); const selectedRef = useRef(selected); selectedRef.current = selected; const lastChecked = useRef('');
  const [controlsLocked,setControlsLocked]=useState(false);
  const [looping,setLooping]=useState(false);
  const [jobKind,setJobKind]=useState<JobKind>('convert');
  const [query, setQuery] = useState('');
  const [infoId, setInfoId] = useState<string|null>(null);
  const queue = useRef<string[]>([]); const visibleIds = useRef<string[]>([]);
  const [minimized, setMinimized] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false); const playbackOptionsRef = useRef<HTMLDivElement>(null);
  const [activeId, setActiveId] = useState<string | null>(null); const [source, setSource] = useState(''); const [playing,setPlaying] = useState(false); const [position,setPosition] = useState(0); const [duration,setDuration] = useState(0);
  const [muted,setMuted] = useState(false); const [error,setError] = useState(''); const [loading,setLoading] = useState(false); const [busy,setBusy] = useState(false); const [conversion,setConversion] = useState<number | null>(null); const [conversionTotal,setConversionTotal] = useState(0);
  const [prefs,setPrefs] = useState<Preferences>(getPreferences); const prefsRef = useRef(prefs); prefsRef.current = prefs;
  // Every t() call below reads the module language, so switch it before this render's children.
  if (getLanguage() !== prefs.language) setLanguage(prefs.language);
  const [modal,setModal] = useState<'settings'|'subtitles'|'export'|'playback'|'guide'|null>(null); const [tourOpen,setTourOpen] = useState(false); const tourChecked = useRef(false); const [deleteIds,setDeleteIds] = useState<string[]|null>(null); const [toast,setToast] = useState<{text:string;action?:{label:string;run:()=>void}}|null>(null); const [dragging,setDragging] = useState(false);
  const [gpuStatus,setGpuStatus] = useState<GpuStatus|null>(null); const [gpuLoading,setGpuLoading] = useState(false); const [cacheBytes,setCacheBytes] = useState<number|null>(null);
  const [ab, setAb] = useState<{a:number|null;b:number|null}>({a:null,b:null});
  const [chrome, setChrome] = useState(true);
  const [subtitle,setSubtitle] = useState<{url:string;name:string}|null>(null); const [captions,setCaptions] = useState(false);
  const [embeddedTracks,setEmbeddedTracks] = useState<{index:number;label:string;language:string}[]>([]);
  const [isFullscreen,setIsFullscreen] = useState(false);
  const [videoZoom,setVideoZoom] = useState(1); const [videoPan,setVideoPan] = useState({x:0,y:0});
  // Turning the picture: `spin` only ever grows by 90° so the turn animates the short way round;
  // the video keeps its rotation (0–270) in the library. `frameBox` sizes the turned picture to fit.
  const [spin,setSpin] = useState(0); const [turning,setTurning] = useState(false); const turnTimer = useRef(0);
  const [frameBox,setFrameBox] = useState({width:0,height:0}); const [videoDims,setVideoDims] = useState({width:0,height:0}); const surfaceRef = useRef<HTMLDivElement>(null);
  // Playback engine: direct decoding, or FFmpeg live conversion for formats that stutter or fail.
  const [engine,setEngine] = useState<Engine>('direct'); const engineRef = useRef<Engine>('direct'); const liveOffset = useRef(0); const mpvMedia = useRef<MpvMedia | null>(null); const mpvReady = useRef(false); const mpvBlocked = useRef(new Set<string>()); const mpvRetried = useRef(new Set<string>()); const mse = useRef<MseStream | null>(null); const noRepack = useRef(new Set<string>()); const mpvSurface = useRef<HTMLDivElement>(null); const mediaHandlers = useRef<Record<string, () => void>>({});
  const [analysis,setAnalysis] = useState<Analysis|null>(null); const analysisRef = useRef<Analysis|null>(null);
  const [frameStats,setFrameStats] = useState<{dropped:number;total:number}|null>(null);
  const [osd,setOsd] = useState(''); const osdTimer = useRef(0);
  const [hover,setHover] = useState<{t:number;pct:number}|null>(null);
  const [filmstrip,setFilmstrip] = useState<(string|null)[]>([]); const filmstripFor = useRef('');
  // Editor.
  const [editing,setEditing] = useState(false);
  const [segments,setSegments] = useState<Segment[]>([]); const segmentsRef = useRef(segments); segmentsRef.current = segments;
  const [selectedSegment,setSelectedSegment] = useState<string|null>(null); const selectedSegmentRef = useRef(selectedSegment); selectedSegmentRef.current = selectedSegment;
  const past = useRef<Segment[][]>([]); const future = useRef<Segment[][]>([]); const dragBase = useRef<Segment[]|null>(null); const [, setHistoryTick] = useState(0);
  const [previewEdits,setPreviewEdits] = useState(false); const [snap,setSnap] = useState(true); const stopAt = useRef<number|null>(null);
  /** Which open button started the current import, so only that one shows a spinner. */
  const [busySource,setBusySource] = useState<'files'|'folder'|null>(null);
  const [creating,setCreating] = useState<'folder'|'playlist'|null>(null); const [newName,setNewName] = useState('');
  const [foldersOpen,setFoldersOpen] = useState(() => { try { return localStorage.getItem('videe-folders-open') !== 'false'; } catch { return true; } });
  const videoRef = useRef<HTMLVideoElement>(null); const stageRef = useRef<HTMLDivElement>(null); const fileRef = useRef<HTMLInputElement>(null); const folderRef = useRef<HTMLInputElement>(null); const subtitleRef = useRef<HTMLInputElement>(null); const activeRef = useRef(activeId); activeRef.current = activeId; const mutedRef = useRef(muted); mutedRef.current = muted;
  const forceResume = useRef(false); const playAfterLoad = useRef(false); const startFromBeginning = useRef(false); const firstLoad = useRef(false); const seekOnLoad = useRef<number|null>(null);
  const urls = useRef(new Map<string,string>()); const openSequence = useRef(0); const lastSave = useRef(0); const lastPositionPaint = useRef(0); const gpuStatusRequest = useRef(false); const panDrag = useRef<{x:number;y:number;startX:number;startY:number}|null>(null); const panWasDragged = useRef(false); const dragDepth = useRef(0);
  const chromeHide = useRef(0); const videoClick = useRef(0); const liveSeekTimer = useRef(0); const pendingSeek = useRef<number|null>(null); const recoveries = useRef(0); const triedLive = useRef(false); const engineOverride = useRef(new Map<string,Engine>());
  const durationRef = useRef(duration); durationRef.current = duration;
  const subtitleStateRef = useRef(subtitle); subtitleStateRef.current = subtitle;
  const active = items.find(item => item.id === activeId);
  const watching = !!active && !minimized;
  const fps = analysis?.info.video?.fps && analysis.info.video.fps < 241 ? analysis.info.video.fps : 30;
  const notify = useCallback((text: string) => setToast({text}), []);
  const notifyAction = useCallback((text: string, label: string, run: () => void) => setToast({text,action:{label,run}}), []);
  // Resuming partway through says so, with a way back to the start.
  const seekRef = useRef<(seconds: number) => void>(() => {});
  const offerStartOver = useCallback((at: number) => { if (at >= 5) notifyAction(t('Resumed from {time}', { time: timeLabel(at) }), t('Start over'), () => seekRef.current(0)); }, [notifyAction]);
  const showOsd = useCallback((text: string) => { setOsd(text); window.clearTimeout(osdTimer.current); osdTimer.current = window.setTimeout(() => setOsd(''), 1100); }, []);
  /** Current position in source time, including the live stream offset. */
  const now = useCallback(() => { const video = videoRef.current; const t = video?.currentTime || 0; return engineRef.current === 'live' ? liveOffset.current + t : t; }, []);
  const refreshGpuStatus = useCallback(async () => {
    if (!window.videe?.getGpuStatus || gpuStatusRequest.current) return;
    gpuStatusRequest.current = true;
    setGpuLoading(true);
    try { setGpuStatus(await window.videe.getGpuStatus()); }
    catch { setGpuStatus(null); notify(t('Could not read graphics diagnostics.')); }
    finally { gpuStatusRequest.current = false; setGpuLoading(false); }
  }, [notify]);
  useEffect(() => { readLibrary().then(data => setItems(data)).catch(() => notify(t('Could not load your library. Check browser storage permissions.'))).finally(() => setReady(true)); return () => { urls.current.forEach(url => URL.revokeObjectURL(url)); }; }, [notify]);
  useEffect(() => {
    if (modal !== 'settings' && modal !== 'playback') return;
    if (window.videe?.getGpuStatus) void refreshGpuStatus();
    if (modal === 'settings' && window.videe?.cacheInfo) void window.videe.cacheInfo().then(info => setCacheBytes(info.bytes)).catch(() => setCacheBytes(null));
  }, [modal, refreshGpuStatus]);
  // First launch: offer the product tour once the library is on screen (not over a video opened from Explorer).
  useEffect(() => {
    if (tourChecked.current || !ready || activeId || modal) return;
    tourChecked.current = true;
    let storage: Storage | null = null; try { storage = localStorage; } catch { /* Private mode. */ }
    if (shouldAutoStartTour({ storage, webdriver: navigator.webdriver, search: location.search })) setTourOpen(true);
  }, [ready, activeId, modal]);
  const closeTour = useCallback(() => { try { markTourSeen(localStorage); } catch { /* Shows again next launch. */ } setTourOpen(false); }, []);
  const startTour = useCallback(() => { setModal(null); setTourOpen(true); }, []);
  useEffect(() => {
    const help = (e: KeyboardEvent) => { if (!isGuideShortcut(e) || e.repeat) return; e.preventDefault(); setTourOpen(false); setModal(current => current === 'guide' ? current : 'guide'); };
    window.addEventListener('keydown', help);
    return () => window.removeEventListener('keydown', help);
  }, []);
  useEffect(() => { if (!toast) return; const timer = setTimeout(() => setToast(null), toast.action ? 9000 : 5500); return () => clearTimeout(timer); }, [toast]);
  useEffect(() => { try { localStorage.setItem('videe-preferences', JSON.stringify(prefs)); } catch { notify(t('Could not save preferences. Check available storage.')); } if(videoRef.current) { videoRef.current.playbackRate = prefs.speed; videoRef.current.volume = prefs.volume; } }, [prefs, notify]);
  // Settings… (⌘,) and Help → Quick Guide in the Mac menu bar.
  useEffect(() => { const off = window.videe?.onMenuAction?.(action => { setTourOpen(false); setModal(action); }); return typeof off === 'function' ? off : undefined; }, []);
  // Native dialogs and the Mac menu follow the app language.
  useEffect(() => { void window.videe?.setLanguage?.(prefs.language)?.catch(() => {}); }, [prefs.language]);
  useEffect(() => window.videe?.onConversionProgress(({id,seconds,total}) => { if(id === activeRef.current) { setConversion(seconds); if (total) setConversionTotal(total); } }), []);
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    const tracks = [...video.textTracks].filter(track => track.kind === 'subtitles' || track.kind === 'captions');
    for (const track of tracks) track.mode = 'hidden';
    if (!captions || !tracks.length) return;
    const match = subtitle?.name ? tracks.find(track => track.label === subtitle.name) : null;
    (match || tracks[0]).mode = 'showing';
  }, [captions, subtitle, source]);
  useEffect(() => () => { if(subtitle?.url) URL.revokeObjectURL(subtitle.url); }, [subtitle]);
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    const sync = () => {
      if (subtitleStateRef.current?.url) return;
      const tracks = [...video.textTracks].filter(track => track.kind === 'subtitles' || track.kind === 'captions');
      const pick = tracks.find(track => /ja|jpn/i.test(`${track.language} ${track.label}`)) || tracks[0];
      if (pick && !subtitleStateRef.current) setSubtitle({ url: '', name: pick.label || pick.language || t('Embedded subtitles') });
    };
    video.textTracks.addEventListener('addtrack', sync);
    sync();
    return () => video.textTracks.removeEventListener('addtrack', sync);
  }, [source]);
  useEffect(() => {
    const sync = () => setIsFullscreen(!!document.fullscreenElement);
    document.addEventListener('fullscreenchange', sync);
    return () => document.removeEventListener('fullscreenchange', sync);
  }, []);
  const updateItem = useCallback((id: string, changes: Partial<MediaItem>, persist = true) => {
    const item = itemsRef.current.find(i => i.id === id); if(!item) return;
    const updated = {...item,...changes}; const next = itemsRef.current.map(i => i.id === id ? updated : i); itemsRef.current = next; setItems(next);
    if(persist) void saveItem(updated).catch(() => notify(t('Changes could not be saved and may be lost when you close the app.')));
  }, [notify]);
  /** The engine chosen for a video, kept across sessions so a fix like smooth playback sticks. */
  const engineChoice = useCallback((id: string): Engine | undefined => engineOverride.current.get(id) ?? itemsRef.current.find(i => i.id === id)?.engine, []);
  const rememberEngine = useCallback((id: string, choice?: Engine) => {
    const target = choice === 'mpv' ? 'live' : choice;
    if (target) engineOverride.current.set(id, target); else engineOverride.current.delete(id);
    if (itemsRef.current.find(i => i.id === id)?.engine !== target) updateItem(id, { engine: target });
  }, [updateItem]);
  // Thumbnails keep generating in the library and while the player is minimized or paused;
  // only active full-size playback and imports pause them. The playing file is never decoded twice.
  useThumbnails(items,busy||(watching&&playing),updateItem,activeId||'');
  useEffect(() => {
    if (!moreOpen) return;
    const close = (event: PointerEvent) => { if (!playbackOptionsRef.current?.contains(event.target as Node)) setMoreOpen(false); };
    const key = (event: KeyboardEvent) => { if (event.key === 'Escape') { event.stopPropagation(); setMoreOpen(false); playbackOptionsRef.current?.querySelector<HTMLElement>('.more-toggle')?.focus(); } };
    document.addEventListener('pointerdown', close); document.addEventListener('keydown', key, true);
    return () => { document.removeEventListener('pointerdown', close); document.removeEventListener('keydown', key, true); };
  }, [moreOpen]);
  useEffect(() => { if (!watching) setMoreOpen(false); }, [watching]);
  const saveCollections=(next:Collection[])=>{try{localStorage.setItem('videe-collections',JSON.stringify(next));collectionsRef.current=next;setCollections(next);return true;}catch{notify(t('Could not save collections.'));return false;}};
  const fileIntoScope=(ids:string[])=>{if(!collections.some(c=>c.id===scope)||!ids.length)return;saveCollections(collections.map(c=>c.id===scope?{...c,ids:[...new Set([...c.ids,...ids])]}:c));};
  const fileIntoFolders=(groups:{name:string;ids:string[]}[],rootName='')=>{const ids=[...new Set(groups.flatMap(group=>group.ids))];if(!groups.length){fileIntoScope(ids);return false;}const {collections:next,folderId}=placeInFolders(collections,groups,rootName);if(!folderId){fileIntoScope(ids);return false;}if(saveCollections(next)){setViewSlide('in');setScope(folderId);setView('all');setQuery('');return true;}return false;};
  const fileIntoFolder=(name:string,ids:string[])=>fileIntoFolders(name&&ids.length?[{name,ids}]:[],name);
  const relocate=(ids:string[],dest:string)=>{if(!ids.length)return false;if(saveCollections(moveToFolder(collectionsRef.current,ids,dest))){setSelected(current=>current.filter(id=>!ids.includes(id)));return true;}return false;};
  // Renames show at once; the save runs behind, and the old names come back only if it fails.
  const batchRename=async(names:Map<string,string>)=>{const before=new Map(itemsRef.current.filter(i=>names.has(i.id)).map(i=>[i.id,{name:i.name,originalName:i.originalName}]));const next=itemsRef.current.map(i=>names.has(i.id)?{...i,originalName:i.originalName||i.name,name:names.get(i.id)!}:i);itemsRef.current=next;setItems(next);try{await renameItems(names);}catch(error){const undone=itemsRef.current.map(i=>{const old=before.get(i.id);return old&&i.name===names.get(i.id)?{...i,...old}:i;});itemsRef.current=undone;setItems(undone);throw error;}};
  const renameItem=(id:string,name:string)=>{void batchRename(new Map([[id,name]])).catch(()=>notify(t('Rename failed. Nothing was changed.')));};
  const [renamingId,setRenamingId]=useState<string|null>(null);
  const [infoRenaming,setInfoRenaming]=useState(false);
  const renameCollection=(id:string,name:string)=>{const trimmed=name.trim();if(!trimmed)return false;return saveCollections(collectionsRef.current.map(c=>c.id===id?{...c,name:trimmed}:c));};
  const [renamingTitle,setRenamingTitle]=useState('');const titleWidth=useRef(0);
  const createCollection=(kind:'folder'|'playlist',name:string)=>{
    const trimmed=name.trim().slice(0,80); if(!trimmed) return;
    const ids=selectedRef.current.filter(id=>itemsRef.current.some(item=>item.id===id));
    const collection:Collection={id:crypto.randomUUID(),name:trimmed,kind,ids};
    const next=[...collectionsRef.current.map(old=>kind==='folder'&&old.kind==='folder'?{...old,ids:old.ids.filter(id=>!ids.includes(id))}:old),collection];
    if(saveCollections(next)){setSelected([]);setViewSlide('in');setScope(collection.id);setView('all');setQuery('');setCreating(null);setNewName('');}
  };
  const saveProgress = useCallback(() => {
    const video = videoRef.current; const id = activeRef.current;
    if (!id || !video || !Number.isFinite(video.currentTime)) return;
    const position = video.ended ? 0 : pendingSeek.current ?? now();
    // Persist only a lightweight position record; never serialize thumbnails here.
    itemsRef.current = itemsRef.current.map(item => item.id === id ? {...item, position} : item);
    setItems(itemsRef.current);
    lastSave.current = performance.now();
    void savePosition(id, position).catch(() => notify(t('Could not save playback progress.')));
  }, [notify, now]);
  const applyEmbedded = useCallback(async (itemId: string, index: number, label: string, sequence: number, show = true) => {
    if (!window.videe?.extractSubtitle) return;
    try {
      const text = await window.videe.extractSubtitle(itemId, index);
      if (sequence !== openSequence.current) return;
      setSubtitle({ url: URL.createObjectURL(new Blob([text], { type: 'text/vtt' })), name: label });
      if (show) setCaptions(true);
    } catch { if (sequence === openSequence.current) notify(t('Could not read embedded subtitles.')); }
  }, [notify]);
  useEffect(() => { const handler = () => { if(document.visibilityState === 'hidden') saveProgress(); }; document.addEventListener('visibilitychange',handler); return () => document.removeEventListener('visibilitychange',handler); }, [saveProgress]);
  /** Stream the file through FFmpeg from `at` seconds. Seeking restarts the stream, like a network player. */
  const startLive = useCallback(async (id: string, at: number, play: boolean) => {
    if (!window.videe?.liveSource) return false;
    const sequence = openSequence.current;
    // Windows: the built-in mpv engine plays the file as it is, with no conversion and nothing on disk.
    const bridge = window.videe.mpv;
    // mpv is only for pictures the player can't decode; the rest is repackaged at full quality.
    const repackable = analysisRef.current?.plan.mode === 'remux' && !analysisRef.current?.converted && !noRepack.current.has(id) && typeof MediaSource !== 'undefined';
    if (bridge && mpvReady.current && !mpvBlocked.current.has(id) && !repackable) {
      mpvMedia.current?.dispose();
      const media = new MpvMedia(bridge, id);
      mpvMedia.current = media;
      for (const type of ['loadedmetadata', 'timeupdate', 'ended', 'error', 'play', 'pause', 'waiting', 'playing', 'canplay']) media.addEventListener(type, () => { if (mpvMedia.current === media) mediaHandlers.current[type]?.(); });
      (videoRef as React.MutableRefObject<HTMLVideoElement | null>).current = media as unknown as HTMLVideoElement;
      liveOffset.current = 0; engineRef.current = 'mpv'; setEngine('mpv');
      pendingSeek.current = null; seekOnLoad.current = at; playAfterLoad.current = play; setError(''); setLoading(true); setPosition(at); lastPositionPaint.current = at;
      setSource(`mpv:${id}:${Date.now()}`);
      await media.open({ volume: prefsRef.current.volume, speed: prefsRef.current.speed, muted: mutedRef.current });
      return sequence === openSequence.current;
    }
    try {
      const src = await window.videe.liveSource(id, at, prefsRef.current.hardware, repackable);
      if (sequence !== openSequence.current) return false;
      // Another video became active meanwhile: drop this stream without leaving a spinner behind.
      if (activeRef.current !== id) { setLoading(false); return false; }
      mse.current?.dispose(); mse.current = null;
      // A repackaged stream (the original picture, not re-encoded) starts at the keyframe before `at` (k).
      // Played through Media Source at its real place in the file, it lands on `at` exactly.
      const keyframe = Number(/[?&]copy=1&k=([\d.]+)/.exec(src)?.[1]);
      if (Number.isFinite(keyframe)) {
        const stream = mseStream(src, keyframe, durationRef.current || analysisRef.current?.info.duration || 0, () => (mse.current === stream ? videoRef.current : null), reason => {
          // The player can't take this stream: convert it the usual way instead.
          if (mse.current !== stream || activeRef.current !== id) return;
          console.warn('Videe: repackaged stream not playable, converting instead:', reason);
          noRepack.current.add(id); void startLive(id, now(), playAfterLoad.current || !videoRef.current?.paused);
        });
        mse.current = stream;
        liveOffset.current = 0; engineRef.current = 'live'; setEngine('live');
        pendingSeek.current = null; seekOnLoad.current = at; playAfterLoad.current = play; setError(''); setLoading(true); setPosition(at); lastPositionPaint.current = at;
        setSource(stream.url);
        return true;
      }
      liveOffset.current = at; engineRef.current = 'live'; setEngine('live');
      pendingSeek.current = null; playAfterLoad.current = play; setError(''); setLoading(true); setPosition(at); lastPositionPaint.current = at;
      setSource(src);
      return true;
    } catch (e) {
      if (sequence === openSequence.current) { setError(errorText(e, 'Could not open this video.')); setLoading(false); }
      return false;
    }
  }, []);
  const loadSubtitles = useCallback((item: MediaItem, sequence: number) => {
    if (!item.native || !window.videe?.listSubtitles) return;
    void (async () => {
      try {
        const tracks = await window.videe!.listSubtitles!(item.id);
        if (sequence !== openSequence.current) return;
        // Japanese tracks come first and are loaded ready to show; subtitles stay hidden until turned on.
        const japanese = (track: typeof tracks[number]) => /^(ja|jpn)\b/i.test(track.language) || /japanese|日本語/i.test(track.label);
        const ordered = [...tracks.filter(japanese), ...tracks.filter(track => !japanese(track))];
        setEmbeddedTracks(ordered);
        const pick = ordered[0];
        if (pick) await applyEmbedded(item.id, pick.index, pick.label, sequence, false);
      } catch { if (sequence === openSequence.current) setEmbeddedTracks([]); }
    })();
  }, [applyEmbedded]);
  const openItem = useCallback(async (item: MediaItem, continuePlayback = false, resumePlayback = false) => {
    if(conversion !== null) { notify(t('Finish or cancel the current video task before switching.')); return; }
    if(item.id === activeRef.current && !continuePlayback && !resumePlayback) { setMinimized(false); return; }
    if(!continuePlayback) setMinimized(false);
    if(!activeRef.current || (minimized && !continuePlayback)) queue.current = visibleIds.current;
    if(!queue.current.includes(item.id)) queue.current = [...queue.current, item.id];
    saveProgress(); forceResume.current = resumePlayback; playAfterLoad.current = continuePlayback; startFromBeginning.current = continuePlayback; const sequence = ++openSequence.current;
    window.clearTimeout(liveSeekTimer.current); pendingSeek.current = null; seekOnLoad.current = null; firstLoad.current = true; recoveries.current = 0; triedLive.current = false; stopAt.current = null;
    engineRef.current = 'direct'; liveOffset.current = 0; analysisRef.current = null;
    setEngine('direct'); setAnalysis(null); setFrameStats(null); setFilmstrip([]); filmstripFor.current = ''; setSegments([]); setSelectedSegment(null); past.current = []; future.current = []; setPreviewEdits(false);
    setAb({a:null,b:null}); setLooping(false); activeRef.current = item.id; setActiveId(item.id); setSource(''); setPlaying(false); setError(''); setLoading(true); setPosition(0); setDuration(0); setSubtitle(null); setEmbeddedTracks([]); setChrome(true); setVideoZoom(1); setVideoPan({x:0,y:0}); setSpin(quarterTurn(item.rotation)); setTurning(false); setVideoDims({width:0,height:0}); lastSave.current = 0; lastPositionPaint.current = 0;
    try {
      let src: string;
      if(item.native && window.videe) {
        let info: Analysis | null = null;
        if (window.videe.analyzeVideo) { try { info = await withTimeout(window.videe.analyzeVideo(item.id), 9000); } catch { info = null; } }
        if(sequence !== openSequence.current) return;
        analysisRef.current = info; setAnalysis(info);
        const override = engineChoice(item.id);
        const planned = info?.known && !info.converted && prefsRef.current.smooth === 'auto' ? info.plan.mode : 'direct';
        const mode = override === 'direct' ? 'direct' : override === 'live' ? 'transcode' : planned;
        if (mode !== 'direct' && info) {
          const length = info.info.duration;
          if (length > 0) { setDuration(length); durationRef.current = length; }
          const stored = itemsRef.current.find(i => i.id === item.id)?.position || 0;
          const resumeAt = (!startFromBeginning.current || forceResume.current) && (prefsRef.current.resume || forceResume.current) && stored < length - 2 ? stored : 0;
          updateItem(item.id, {lastPlayed: Date.now()});
          await startLive(item.id, resumeAt, continuePlayback);
          if (sequence === openSequence.current) offerStartOver(resumeAt);
          loadSubtitles(item, sequence);
          return;
        }
        src = await window.videe.getSource(item.id);
      }
      else {
        const cached = urls.current.get(item.id);
        if(cached) src = cached;
        else {
          const blob = item.blob || await readMediaBlob(item.id);
          if(sequence !== openSequence.current) return;
          if(!blob) throw new Error('Please add this video again.');
          src = URL.createObjectURL(blob); urls.current.set(item.id,src);
          for(const [id,url] of urls.current) { if(id!==item.id && urls.current.size>2) { URL.revokeObjectURL(url); urls.current.delete(id); } }
        }
      }
      if(sequence !== openSequence.current) return;
      setSource(src); updateItem(item.id, {lastPlayed: Date.now()});
      loadSubtitles(item, sequence);
    } catch(e) { if(sequence === openSequence.current) { setError(errorText(e, 'Could not open this video.')); setLoading(false); } }
  }, [conversion,minimized,notify,saveProgress,updateItem,startLive,loadSubtitles,engineChoice,offerStartOver]);
  /** Switch the active video between direct decoding and live conversion, keeping the position. */
  const switchEngine = useCallback(async (target: Engine, reason = '') => {
    const id = activeRef.current; const video = videoRef.current;
    if (!id || !window.videe) return;
    const at = pendingSeek.current ?? now(); const play = !!video && !video.paused;
    rememberEngine(id, target);
    if (target === 'live') { if (await startLive(id, at, play) && reason) showOsd(reason); return; }
    try {
      const src = await window.videe.getSource(id);
      engineRef.current = 'direct'; liveOffset.current = 0; setEngine('direct'); triedLive.current = true;
      seekOnLoad.current = at; playAfterLoad.current = play; setError(''); setLoading(true); setSource(`${src}${src.includes('?') ? '&' : '?'}direct=${Date.now()}`);
      if (reason) showOsd(reason);
    } catch (e) { notify(errorText(e, 'Could not open this video.')); }
  }, [now, startLive, showOsd, notify, rememberEngine]);
  const importFiles = async (files: File[], source: 'files'|'folder'|null = null, play = false) => {
    if(busy || !ready || controlsLocked) return;
    setBusySource(source);
    const folderName = sourceFolderName(files);
    const groups = sourceFolderGroups(files);
    const idsFor = (fileList: File[], records: {id:string;name:string;size:number}[]) => fileList.map(file => records.find(record => record.name === file.name && record.size === file.size)?.id).filter((id): id is string => !!id);
    if(window.videe) {
      setBusy(true);
      try {
        const records = await window.videe.importFiles(files);
        await addNativeRecords(records, folderName, groups.map(group => ({ name: group.name, ids: idsFor(group.files, records) })), play);
      } catch { notify(t('Could not add videos. Try opening a folder.')); }
      finally { setBusy(false); }
      return;
    }
    const importedIds:string[]=[]; const folderIds:string[]=[]; const imported=new Map<File,string>(); setBusy(true); let first: MediaItem | undefined; let count = 0; let transient = false; let invalid = 0;
    try {
      for(const file of files) {
        if(!isVideo(file.name,file.type)) { invalid++; continue; }
        const existing = itemsRef.current.find(i => !i.native && (i.originalName||i.name) === file.name && i.size === file.size);
        if(existing) { first ||= existing; folderIds.push(existing.id); imported.set(file, existing.id); continue; }
        const item: MediaItem = { id: crypto.randomUUID(), name:importedName(file.name), originalName:file.name, size:file.size, type:file.type, blob:file, added:Date.now(), duration:0, position:0, favorite:false, lastPlayed:0 };
        try { await saveItem(item); } catch { transient = true; }
        const next = [...itemsRef.current,item]; itemsRef.current = next; setItems(next); first ||= item; count++; importedIds.push(item.id); folderIds.push(item.id); imported.set(file, item.id);
      }
      const named = groups.map(group => ({ name: group.name, ids: group.files.map((file: File) => imported.get(file)).filter((id: string | undefined): id is string => !!id) })).filter(group => group.ids.length);
      if(named.length) fileIntoFolders(named, folderName);
      else if(folderName) fileIntoFolder(folderName, folderIds);
      else fileIntoScope(folderIds);
      if(transient) notify(t('Storage is full. Some videos are available for this session only.'));
      else if(invalid) notify(t(invalid === 1 ? 'Skipped 1 non-video file.' : 'Skipped {n} non-video files.', { n: invalid }));
      else if(!count) notify(first ? t('This video is already in your library.') : t('No videos in this folder.'));
      if(first && !folderName && (play || (!activeRef.current && !scope))) { if (!activeRef.current) visibleIds.current = itemsRef.current.map(i=>i.id); await openItem(first); }
    } finally { setBusy(false); }
  };
  const addNativeRecords = async (picked: MediaItem[], folderName = '', folders: {name:string;ids:string[]}[] = [], play = false) => {
    const known = new Set(itemsRef.current.map(i => i.id));
    const fresh = picked.filter(p => !known.has(p.id)).map(p=>({...p,originalName:p.name,name:importedName(p.name)}));
    await saveItems(fresh);
    const next = [...itemsRef.current,...fresh]; itemsRef.current=next; setItems(next);
    const named = folders.filter(folder => folder.name && folder.ids.length);
    if(named.length) fileIntoFolders(named, folderName);
    else if(folderName) fileIntoFolder(folderName, picked.map(item=>item.id));
    else fileIntoScope(picked.map(item=>item.id));
    if(picked[0] && !folderName && (play || (!activeRef.current && !scope))) { if (!activeRef.current) visibleIds.current = next.map(i=>i.id); await openItem(next.find(i=>i.id===picked[0].id)!); }
  };
  /** Play a file handed over by the OS (default app, "Open with", Dock/taskbar drop). */
  const playOpened = async (item: MediaItem | undefined) => {
    if(!item) return;
    setMinimized(false);
    if(item.id === activeRef.current) { void videoRef.current?.play().catch(() => {}); return; }
    visibleIds.current = itemsRef.current.map(i => i.id);
    await openItem(item, true, prefsRef.current.resume);
  };
  const openExternal = async (input: MediaItem[] | File[]) => {
    if(!input.length) return;
    if(input[0] instanceof File) {
      let target: MediaItem | undefined;
      for(const file of input as File[]) {
        if(!isVideo(file.name,file.type)) continue;
        const existing = itemsRef.current.find(i => !i.native && (i.originalName||i.name) === file.name && i.size === file.size);
        if(existing) { target ||= existing; continue; }
        const item: MediaItem = { id: crypto.randomUUID(), name:importedName(file.name), originalName:file.name, size:file.size, type:file.type, blob:file, added:Date.now(), duration:0, position:0, favorite:false, lastPlayed:0 };
        try { await saveItem(item); } catch { notify(t('Storage is full. This video is available for this session only.')); }
        const next = [...itemsRef.current,item]; itemsRef.current = next; setItems(next); target ||= item;
      }
      if(!target) { notify(t('This file is not a supported video.')); return; }
      await playOpened(target);
      return;
    }
    const records = input as MediaItem[];
    const fresh = records.filter(p => !itemsRef.current.some(i => i.id === p.id)).map(p=>({...p,originalName:p.name,name:importedName(p.name)}));
    for(const item of fresh) { try { await saveItem(item); } catch { notify(t('Changes could not be saved and may be lost when you close the app.')); } }
    if(fresh.length) { const next = [...itemsRef.current,...fresh]; itemsRef.current=next; setItems(next); }
    await playOpened(itemsRef.current.find(i => i.id === records[0].id));
  };
  const openExternalRef = useRef(openExternal); openExternalRef.current = openExternal;
  useEffect(() => {
    if(!ready) return;
    const api = window.videe;
    if(api?.onOpenFiles && api.takeOpenedFiles) {
      const off = api.onOpenFiles(records => void openExternalRef.current(records));
      void api.takeOpenedFiles().then(records => { if(records.length) void openExternalRef.current(records); }).catch(() => {});
      return off;
    }
    if(!Capacitor.isNativePlatform()) return;
    let cancelled = false; let handle: PluginListenerHandle | undefined;
    const pull = async () => {
      let files: OpenedFile[] = [];
      try { files = (await VideeOpen.takePending()).files || []; } catch { return; }
      const loaded: File[] = [];
      for(const file of files) {
        try {
          const blob = await (await fetch(Capacitor.convertFileSrc(file.url))).blob();
          loaded.push(new File([blob], file.name, { type: file.type || blob.type }));
        } catch { notify(t('Could not open this file.')); }
        finally { void VideeOpen.release({ path: file.path }).catch(() => {}); }
      }
      if(!cancelled && loaded.length) await openExternalRef.current(loaded);
    };
    void VideeOpen.addListener('filesOpened', () => void pull()).then(h => { if(cancelled) void h.remove(); else handle = h; }).catch(() => {});
    void pull();
    return () => { cancelled = true; void handle?.remove(); };
  }, [ready, notify]);
  const pickFolder = async () => {
    if(busy || !ready || controlsLocked) return;
    if(window.videe) {
      setBusy(true); setBusySource('folder');
      try {
        const picked = await window.videe.pickFolder();
        if(picked === null) return;
        if(!picked.records.length) { notify(t('No videos in this folder.')); return; }
        await addNativeRecords(picked.records, picked.name, picked.folders || []);
      } catch { notify(t('Could not open this folder.')); }
      finally { setBusy(false); }
      return;
    }
    folderRef.current?.click();
  };
  const pickFiles = async () => {
    if(busy || !ready || controlsLocked) return;
    if(window.videe) {
      setBusy(true); setBusySource('files');
      try {
        const picked = await window.videe.pickFiles();
        if(picked === null) return;
        if(!picked.length) { notify(t('No supported videos selected.')); return; }
        await addNativeRecords(picked);
      } catch { notify(t('Could not add videos.')); }
      finally { setBusy(false); }
      return;
    }
    fileRef.current?.click();
  };
  const bindFolderInput = useCallback((node: HTMLInputElement | null) => {
    folderRef.current = node;
    if(!node) return;
    node.setAttribute('webkitdirectory', '');
    node.setAttribute('directory', '');
    node.multiple = true;
  }, []);
  const togglePlay = useCallback(() => { const video = videoRef.current; if(!video || !source || error) return; stopAt.current = null; if(video.paused) void video.play().catch(() => notify(t('Could not start playback. Check the video file.'))); else video.pause(); }, [source,error,notify]);
  const seek = useCallback((seconds: number) => {
    const video = videoRef.current;
    if (!video) return;
    if (engineRef.current === 'live') {
      const length = durationRef.current;
      if (!length) return;
      const target = clampTime(seconds, length);
      // Inside what a repackaged stream has already delivered, the player seeks by itself.
      if (mse.current && pendingSeek.current === null) {
        const ranges = video.buffered;
        for (let i = 0; i < ranges.length; i++) if (target >= ranges.start(i) && target <= ranges.end(i) - 0.3) { video.currentTime = target; setPosition(target); lastPositionPaint.current = target; return; }
      }
      if (Math.abs(target - (pendingSeek.current ?? now())) < 0.02) return;
      const play = pendingSeek.current !== null ? playAfterLoad.current : !video.paused;
      pendingSeek.current = target; playAfterLoad.current = play; setPosition(target); lastPositionPaint.current = target;
      window.clearTimeout(liveSeekTimer.current);
      liveSeekTimer.current = window.setTimeout(() => { const id = activeRef.current; if (id && pendingSeek.current !== null) void startLive(id, pendingSeek.current, playAfterLoad.current); }, 140);
      return;
    }
    if (Number.isFinite(video.duration)) { video.currentTime = clampTime(seconds,video.duration); setPosition(video.currentTime); }
  }, [now, startLive]);
  seekRef.current = seek;
  const nextVideo = useCallback((offset: number) => { const index = queue.current.indexOf(activeRef.current || ''); const item = itemsRef.current.find(i => i.id === queue.current[index+offset]); if(item) void openItem(item); }, [openItem]);
  const fullscreen = useCallback(async () => { const stage = stageRef.current; if(!stage || !activeRef.current) return; try { if(document.fullscreenElement) await document.exitFullscreen(); else if(stage.requestFullscreen) await stage.requestFullscreen(); else (videoRef.current as HTMLVideoElement & {webkitEnterFullscreen?:()=>void})?.webkitEnterFullscreen?.(); } catch { notify(t('Full screen is not available on this device.')); } }, [notify]);
  const clampVideoPan = useCallback((x:number, y:number, zoom:number) => {
    const stage = stageRef.current;
    if (!stage || zoom <= 1) return {x:0,y:0};
    const maxX = stage.clientWidth * (zoom - 1) / 2;
    const maxY = stage.clientHeight * (zoom - 1) / 2;
    return {x:Math.max(-maxX,Math.min(maxX,x)),y:Math.max(-maxY,Math.min(maxY,y))};
  }, []);
  const resetVideoView = useCallback(() => { setVideoZoom(1); setVideoPan({x:0,y:0}); }, []);
  /** Turn the picture 90° clockwise and remember it for this video. The file itself isn't changed. */
  const rotateVideo = useCallback(() => {
    const id = activeRef.current; const item = itemsRef.current.find(i => i.id === id); if (!id || !item) return;
    const next = quarterTurn((item.rotation || 0) + 90);
    updateItem(id, {rotation: next});
    // Library previews show the video the way it's watched.
    if (item.thumbnail) void rotateImage(item.thumbnail, 90).then(thumbnail => { const current = itemsRef.current.find(i => i.id === id); if (current?.thumbnail === item.thumbnail) updateItem(id, {thumbnail}); }).catch(() => {});
    setTurning(true); window.clearTimeout(turnTimer.current); turnTimer.current = window.setTimeout(() => setTurning(false), 320);
    setSpin(value => value + 90); setVideoPan({x:0,y:0});
    showOsd(t('Rotation {n}°', {n: next}));
  }, [updateItem, showOsd]);
  /** Step the picture's magnification (100% → 125% → 150% → 200% → 300% → 400%), keeping the view inside the frame. */
  const zoomVideo = useCallback((direction: -1 | 1) => {
    setVideoZoom(current => {
      const next = direction > 0 ? ZOOM_STEPS.find(step => step > current + 0.01) ?? current : [...ZOOM_STEPS].reverse().find(step => step < current - 0.01) ?? 1;
      setVideoPan(pan => next <= 1 ? {x:0,y:0} : clampVideoPan(pan.x, pan.y, next));
      showOsd(t('Zoom {n}%', {n: Math.round(next * 100)}));
      return next;
    });
  }, [clampVideoPan, showOsd]);
  const fillScreen = useCallback(async () => {
    const stage = stageRef.current; const video = videoRef.current;
    if (!stage || !video || !video.videoWidth || !video.videoHeight) return;
    try {
      if (!document.fullscreenElement) {
        if (stage.requestFullscreen) await stage.requestFullscreen();
        else (video as HTMLVideoElement & {webkitEnterFullscreen?:()=>void}).webkitEnterFullscreen?.();
      }
      requestAnimationFrame(() => requestAnimationFrame(() => {
        const sideways = quarterTurn(itemsRef.current.find(i => i.id === activeRef.current)?.rotation) % 180 !== 0;
        const width = sideways ? video.videoHeight : video.videoWidth, height = sideways ? video.videoWidth : video.videoHeight;
        const contain = Math.min(stage.clientWidth / width, stage.clientHeight / height);
        const cover = Math.max(stage.clientWidth / width, stage.clientHeight / height);
        setVideoZoom(Math.max(1,cover / contain)); setVideoPan({x:0,y:0});
      }));
    } catch { notify(t('Full screen is not available on this device.')); }
  }, [notify]);
  const pictureInPicture = async () => { try { if(document.pictureInPictureElement) await document.exitPictureInPicture(); else if(videoRef.current?.requestPictureInPicture) await videoRef.current.requestPictureInPicture(); else notify(t('Picture in Picture is not available on this device.')); } catch { notify(t('Start playback, then try again.')); } };
  const snapshot = useCallback(async () => {
    const item = itemsRef.current.find(i => i.id === activeRef.current); const video = videoRef.current;
    if (!item || !video) return;
    const at = pendingSeek.current ?? now();
    if (item.native && window.videe?.snapshot) {
      try { const file = await window.videe.snapshot(item.id, at, quarterTurn(item.rotation)); if (file) notifyAction(t('Frame saved.'), t('Show in folder'), () => void window.videe?.revealFile(file)); }
      catch { notify(t('Could not save this frame.')); }
      return;
    }
    if (!video.videoWidth) { notify(t('Start playback, then try again.')); return; }
    const turn = quarterTurn(item.rotation); const sideways = turn % 180 !== 0;
    const canvas = document.createElement('canvas'); canvas.width = sideways ? video.videoHeight : video.videoWidth; canvas.height = sideways ? video.videoWidth : video.videoHeight;
    const context = canvas.getContext('2d')!;
    context.translate(canvas.width / 2, canvas.height / 2); context.rotate(turn * Math.PI / 180);
    context.drawImage(video, -video.videoWidth / 2, -video.videoHeight / 2);
    canvas.toBlob(blob => {
      if (!blob) { notify(t('Could not save this frame.')); return; }
      const url = URL.createObjectURL(blob); const link = document.createElement('a');
      link.href = url; link.download = `${item.name.replace(/\.[^.]+$/, '')} ${timecode(at, 100).slice(0, 8).replace(/:/g, '-')}.png`; link.click();
      setTimeout(() => URL.revokeObjectURL(url), 2000); showOsd(t('Frame saved'));
    }, 'image/png');
  }, [now, notify, notifyAction, showOsd]);
  const revealChrome = useCallback((hold = false) => {
    setChrome(true);
    window.clearTimeout(chromeHide.current);
    if (hold || !playing || error || controlsLocked || modal || editing) return;
    chromeHide.current = window.setTimeout(() => setChrome(false), CHROME_IDLE_MS);
  }, [playing, error, controlsLocked, modal, editing]);
  /** The pointer left the player (or the window): fade the controls out right away while playing. */
  const leaveChrome = useCallback(() => {
    window.clearTimeout(chromeHide.current);
    if (!playing || error || controlsLocked || modal || editing || moreOpen) return;
    // A native <select> popup (speed) sits outside the page; keep the controls up while it is open.
    if (document.activeElement instanceof HTMLSelectElement && stageRef.current?.contains(document.activeElement)) return;
    chromeHide.current = window.setTimeout(() => setChrome(false), CHROME_LEAVE_MS);
  }, [playing, error, controlsLocked, modal, editing, moreOpen]);
  // Touch: double-tap the left or right side of the picture to go back or forward 10 seconds
  // (keep tapping to go further); the middle still toggles full screen.
  const lastPointer = useRef(''); const lastTap = useRef<{time:number;side:number}|null>(null);
  const tapSide = (clientX: number) => { const rect = surfaceRef.current?.getBoundingClientRect(); if (!rect?.width) return 0; const x = (clientX - rect.left) / rect.width; return x < 0.35 ? -1 : x > 0.65 ? 1 : 0; };
  const handleVideoClick = (event: React.MouseEvent<HTMLVideoElement>) => {
    if (panWasDragged.current) { panWasDragged.current = false; return; }
    if (lastPointer.current === 'touch' && videoZoom <= 1) {
      const side = tapSide(event.clientX); const at = performance.now(); const previous = lastTap.current;
      lastTap.current = {time: at, side};
      if (side && previous && previous.side === side && at - previous.time < 400) {
        window.clearTimeout(videoClick.current); videoClick.current = 0;
        const from = pendingSeek.current ?? now(); const target = Math.max(0, Math.min(durationRef.current || Infinity, from + side * 10));
        seek(target); showOsd(`${side > 0 ? '+10s' : '−10s'} · ${timeLabel(target)}`); setChrome(true);
        return;
      }
    }
    if (event.detail > 1) return;
    if (!chrome) { revealChrome(); return; }
    window.clearTimeout(videoClick.current);
    videoClick.current = window.setTimeout(() => { videoClick.current = 0; togglePlay(); }, 220);
  };
  const handleVideoWheel = (event: React.WheelEvent<HTMLVideoElement>) => {
    if (!event.ctrlKey) return;
    event.preventDefault(); revealChrome();
    setVideoZoom(current => {
      const next = Math.max(1,Math.min(6,current * (event.deltaY < 0 ? 1.1 : 0.9)));
      setVideoPan(pan => clampVideoPan(pan.x,pan.y,next));
      return next;
    });
  };
  const startVideoPan = (event: React.PointerEvent<HTMLVideoElement>) => {
    lastPointer.current = event.pointerType;
    if (videoZoom <= 1 || event.button !== 0) return;
    panDrag.current = {x:videoPan.x,y:videoPan.y,startX:event.clientX,startY:event.clientY}; panWasDragged.current = false;
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const moveVideoPan = (event: React.PointerEvent<HTMLVideoElement>) => {
    const drag = panDrag.current; if (!drag) return;
    const x = drag.x + event.clientX - drag.startX; const y = drag.y + event.clientY - drag.startY;
    if (Math.abs(x-drag.x)>2 || Math.abs(y-drag.y)>2) panWasDragged.current = true;
    setVideoPan(clampVideoPan(x,y,videoZoom));
  };
  const endVideoPan = (event: React.PointerEvent<HTMLVideoElement>) => { if (panDrag.current) event.currentTarget.releasePointerCapture(event.pointerId); panDrag.current = null; };
  const handleVideoDoubleClick = (event: React.MouseEvent<HTMLVideoElement>) => {
    event.preventDefault();
    if (lastPointer.current === 'touch' && videoZoom <= 1 && tapSide(event.clientX)) return;
    window.clearTimeout(videoClick.current);
    videoClick.current = 0;
    void fullscreen();
  };
  // ---- Editing -------------------------------------------------------------
  const commitSegments = useCallback((next: Segment[], base?: Segment[]) => {
    past.current.push(base ?? segmentsRef.current); if (past.current.length > 100) past.current.shift(); future.current = [];
    const sorted = next.slice().sort((a, b) => a.start - b.start);
    segmentsRef.current = sorted; setSegments(sorted); setHistoryTick(n => n + 1);
    if (selectedSegmentRef.current && !sorted.some(s => s.id === selectedSegmentRef.current)) setSelectedSegment(null);
  }, []);
  const undo = useCallback(() => { const previous = past.current.pop(); if (!previous) return; future.current.push(segmentsRef.current); segmentsRef.current = previous; setSegments(previous); setHistoryTick(n => n + 1); }, []);
  const redo = useCallback(() => { const next = future.current.pop(); if (!next) return; past.current.push(segmentsRef.current); segmentsRef.current = next; setSegments(next); setHistoryTick(n => n + 1); }, []);
  const markIn = useCallback(() => {
    const at = pendingSeek.current ?? now(); const length = durationRef.current; if (!length) return;
    const list = segmentsRef.current; const current = list.find(s => s.id === selectedSegmentRef.current);
    const nextStart = list.filter(s => s.id !== current?.id && s.start > at).reduce((min, s) => Math.min(min, s.start), length);
    // Inside (or before the end of) the selected segment, In trims it; past its end, In starts the next range.
    if (current && at < current.end - 1 / fps) commitSegments(list.map(s => s.id === current.id ? {...s, start: at} : s));
    else { const id = newSegmentId(); commitSegments([...list, {id, start: at, end: nextStart}]); setSelectedSegment(id); }
    showOsd(t('In {time}', { time: timecode(at, fps) }));
  }, [now, fps, commitSegments, showOsd]);
  const markOut = useCallback(() => {
    const at = pendingSeek.current ?? now(); const length = durationRef.current; if (!length) return;
    const list = segmentsRef.current; const current = list.find(s => s.id === selectedSegmentRef.current);
    const prevEnd = list.filter(s => s.id !== current?.id && s.end < at).reduce((max, s) => Math.max(max, s.end), 0);
    if (current && at > current.start + 1 / fps) commitSegments(list.map(s => s.id === current.id ? {...s, end: at} : s));
    else { const id = newSegmentId(); commitSegments([...list, {id, start: prevEnd, end: at}]); setSelectedSegment(id); }
    showOsd(t('Out {time}', { time: timecode(at, fps) }));
  }, [now, fps, commitSegments, showOsd]);
  const splitAtPlayhead = useCallback(() => {
    const at = pendingSeek.current ?? now(); const length = durationRef.current; if (!length) return;
    const next = splitSegments(segmentsRef.current, at, length, newSegmentId);
    if (next === segmentsRef.current) return;
    commitSegments(next); setSelectedSegment((next as Segment[]).find((s:Segment) => Math.abs(s.start - at) < 1e-6)?.id ?? null);
    showOsd(t('Split {time}', { time: timecode(at, fps) }));
  }, [now, fps, commitSegments, showOsd]);
  const deleteSegment = useCallback(() => {
    const id = selectedSegmentRef.current; if (!id) return;
    const list = segmentsRef.current; const index = list.findIndex(s => s.id === id); if (index < 0) return;
    const next = list.filter(s => s.id !== id);
    commitSegments(next); setSelectedSegment(next[Math.min(index, next.length - 1)]?.id ?? null);
  }, [commitSegments]);
  const playSegment = useCallback((segment: Segment) => {
    setSelectedSegment(segment.id); stopAt.current = segment.end; seek(segment.start);
    const video = videoRef.current; if (engineRef.current === 'live') playAfterLoad.current = true; else void video?.play().catch(() => {});
    window.setTimeout(() => { stopAt.current = segment.end; }, 0);
  }, [seek]);
  const toggleEditor = useCallback(() => {
    setEditing(value => !value); setChrome(true);
  }, []);
  // Filmstrip frames for the timeline and the seek-bar preview (desktop only, fetched once per video).
  const loadFilmstrip = useCallback(() => {
    const item = itemsRef.current.find(i => i.id === activeRef.current);
    if (!item?.native || !window.videe?.filmstrip || filmstripFor.current === item.id) return;
    filmstripFor.current = item.id;
    void window.videe.filmstrip(item.id, 24).then(frames => { if (activeRef.current === item.id) setFilmstrip(frames); }).catch(() => { filmstripFor.current = ''; });
  }, []);
  useEffect(() => { if (editing && activeId) loadFilmstrip(); }, [editing, activeId, loadFilmstrip]);
  const runExport = async (options: Omit<ExportOptions,'segments'|'duration'>) => {
    setModal(null);
    const id = activeRef.current;
    if (!id || !window.videe?.exportVideo) { notify(t('Exporting needs the Videe desktop app.')); return; }
    const parts = normalizeSegments(segmentsRef.current, duration).map(({start, end}) => ({start, end}));
    setJobKind('export'); setConversion(0); setConversionTotal(segmentsDuration(parts, duration));
    try {
      const result = await window.videe.exportVideo(id, {...options, segments: parts, duration});
      if (!result) return;
      if (options.destination === 'apply' && result.src) {
        // A rotation chosen in the export is now part of the picture, so the player stops turning it on top.
        const rotation = quarterTurn((itemsRef.current.find(i => i.id === id)?.rotation || 0) - (options.mode === 'copy' ? 0 : options.rotate || 0));
        updateItem(id, { size: result.size, position: 0, duration: 0, loopA: undefined, loopB: undefined, thumbnail: undefined, thumbnailVersion: 0, rotation }); setSpin(rotation);
        segmentsRef.current = []; setSegments([]); setSelectedSegment(null); past.current = []; future.current = []; setPreviewEdits(false);
        setAb({ a: null, b: null }); setLooping(false); engineRef.current = 'direct'; liveOffset.current = 0; setEngine('direct'); rememberEngine(id);
        startFromBeginning.current = true; playAfterLoad.current = false; firstLoad.current = true; filmstripFor.current = ''; setFilmstrip([]);
        const refreshed = await window.videe.analyzeVideo(id).catch(() => null); analysisRef.current = refreshed; setAnalysis(refreshed);
        setError(''); setSource(result.src); setLoading(true); setPosition(0);
        notify(t('Edits applied. The original file is unchanged.'));
      } else if (result.path) {
        if (result.record) { const record = result.record; const fresh = itemsRef.current.some(i => i.id === record.id) ? [] : [{...record, originalName: record.name}]; for (const item of fresh) await saveItem(item); if (fresh.length) { const next = [...itemsRef.current, ...fresh]; itemsRef.current = next; setItems(next); fileIntoScope(fresh.map(i => i.id)); } }
        const file = result.path;
        notifyAction(t('Exported {name}', { name: file.split(/[\\/]/).pop() || '' }), t('Show in folder'), () => void window.videe?.revealFile(file));
      }
    } catch (e) { notify(errorText(e, 'Export failed.')); }
    finally { setConversion(null); setJobKind('convert'); }
  };
  useEffect(() => { revealChrome(); return () => window.clearTimeout(chromeHide.current); }, [revealChrome, playing]);
  // A replaced <video> keeps downloading (and retrying) until it is garbage-collected.
  // Detach its source so a live stream from an earlier seek stops right away.
  useEffect(() => {
    const video = videoRef.current;
    if (!source || !video) return;
    return () => { video.pause(); video.removeAttribute('src'); video.load(); };
  }, [source]);
  useEffect(() => () => { window.clearTimeout(videoClick.current); window.clearTimeout(liveSeekTimer.current); window.clearTimeout(osdTimer.current); }, []);
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (!activeRef.current) return;
      if (e.key === 'Escape' && document.fullscreenElement && !e.ctrlKey && !e.metaKey) { e.preventDefault(); void document.exitFullscreen(); return; }
      if (controlsLocked || e.defaultPrevented || minimized) return;
      if (ownsKey(e) || modal || deleteIds || infoId || document.querySelector('dialog[open]')) return;
      // Alt+← (like a browser's Back) returns to the library.
      if (e.altKey) { if (e.code === 'ArrowLeft' && !e.ctrlKey && !e.metaKey && !e.shiftKey) { e.preventDefault(); goBackRef.current(); } return; }
      const key = e.key.toLowerCase();
      if (e.key === 'Escape' && !e.ctrlKey && !e.metaKey && !e.shiftKey) { e.preventDefault(); if (editing) setEditing(false); else goBackRef.current(); return; }
      if (editing && (e.ctrlKey || e.metaKey) && key === 'z') { e.preventDefault(); if (e.shiftKey) redo(); else undo(); return; }
      if (editing && (e.ctrlKey || e.metaKey) && key === 'y') { e.preventDefault(); redo(); return; }
      if (e.ctrlKey || e.metaKey) return;
      if (e.shiftKey && key === 's') { e.preventDefault(); void snapshot(); return; }
      // Shift+←/→ jumps a minute, for long videos.
      if (e.shiftKey && (e.code === 'ArrowRight' || e.code === 'ArrowLeft')) {
        e.preventDefault(); const step = e.code === 'ArrowRight' ? 60 : -60; const now0 = pendingSeek.current ?? now(); const length0 = durationRef.current || 0;
        seek(now0 + step); showOsd(`${step > 0 ? '+' : '−'}1:00 · ${timeLabel(Math.max(0, Math.min(length0 || Infinity, now0 + step)))}`); revealChrome(); return;
      }
      if (e.shiftKey) return;
      const video = videoRef.current;
      const time = pendingSeek.current ?? now();
      const length = durationRef.current || (video && Number.isFinite(video.duration) ? video.duration : 0);
      if (editing && key === 'i') { e.preventDefault(); markIn(); return; }
      if (editing && key === 'o') { e.preventDefault(); markOut(); return; }
      if (editing && key === 's') { e.preventDefault(); splitAtPlayhead(); return; }
      if (editing && (e.key === 'Delete' || e.key === 'Backspace')) { e.preventDefault(); deleteSegment(); return; }
      if (e.code === 'Space' || key === 'k') { e.preventDefault(); togglePlay(); }
      else if (e.code === 'ArrowRight' || key === 'l') { e.preventDefault(); seek(time + 10); showOsd(`+10s · ${timeLabel(Math.min(length, time + 10))}`); }
      else if (e.code === 'ArrowLeft' || key === 'j') { e.preventDefault(); seek(time - 10); showOsd(`−10s · ${timeLabel(Math.max(0, time - 10))}`); }
      else if (e.code === 'ArrowUp') { e.preventDefault(); setMuted(false); setPrefs(p => { const volume = Math.min(1, Math.round((p.volume + 0.05) * 100) / 100); showOsd(t('Volume {n}%', { n: Math.round(volume * 100) })); return { ...p, volume }; }); }
      else if (e.code === 'ArrowDown') { e.preventDefault(); setMuted(false); setPrefs(p => { const volume = Math.max(0, Math.round((p.volume - 0.05) * 100) / 100); showOsd(t('Volume {n}%', { n: Math.round(volume * 100) })); return { ...p, volume }; }); }
      else if (e.code === 'Home') { e.preventDefault(); seek(0); }
      else if (e.code === 'End') { e.preventDefault(); seek(Math.max(0, length - 0.05)); }
      else if (e.code.startsWith('Digit')) { const n = Number(e.code.slice(5)); if (n >= 0 && n <= 9 && length) { e.preventDefault(); seek(length * n / 10); showOsd(`${n * 10}% · ${timeLabel(length * n / 10)}`); } }
      else if (e.key === '[' || e.key === ']') { e.preventDefault(); setPrefs(p => { const speed = stepSpeed(p.speed, e.key === ']' ? 1 : -1); showOsd(t('Speed {n}×', { n: speed })); return { ...p, speed }; }); }
      else if (e.key === ',' || e.key === '.') { e.preventDefault(); video?.pause(); if (engineRef.current === 'live') playAfterLoad.current = false; seek(time + (e.key === '.' ? 1 / fps : -1 / fps)); showOsd(timecode(Math.max(0, time + (e.key === '.' ? 1 / fps : -1 / fps)), fps)); }
      else if (key === 'e') { e.preventDefault(); toggleEditor(); }
      else if (key === 'f') void fullscreen();
      else if (key === 'r') { e.preventDefault(); rotateVideo(); }
      else if (key === 'n' || key === 'p') { e.preventDefault(); const step = key === 'n' ? 1 : -1; const at = queue.current.indexOf(activeRef.current || ''); if (queue.current[at + step]) nextVideo(step); else showOsd(step > 0 ? t('This is the last video') : t('This is the first video')); }
      else if (key === 'm') { setMuted(value => { showOsd(value ? t('Sound on') : t('Muted')); return !value; }); }
      else if (key === 'c') { if (subtitle || embeddedTracks.length) setCaptions(value => { showOsd(value ? t('Subtitles off') : t('Subtitles on')); return !value; }); else setModal('subtitles'); }
      revealChrome();
    };
    document.addEventListener('keydown', handler);
    return () => document.removeEventListener('keydown', handler);
  }, [togglePlay, seek, fullscreen, modal, deleteIds, infoId, controlsLocked, minimized, subtitle, embeddedTracks.length, revealChrome, now, fps, editing, markIn, markOut, splitAtPlayhead, deleteSegment, undo, redo, snapshot, toggleEditor, showOsd, rotateVideo, nextVideo]);
  useEffect(() => {
    if (!active || !('mediaSession' in navigator)) return;
    const session = navigator.mediaSession;
    try { session.metadata = new MediaMetadata({ title: active.name.replace(/\.[^.]+$/, ''), artwork: active.thumbnail ? [{ src: active.thumbnail }] : [] }); } catch { /* MediaMetadata artwork is best-effort. */ }
    const bind = (action: MediaSessionAction, fn: MediaSessionActionHandler | null) => { try { session.setActionHandler(action, fn); } catch { /* Unsupported session action. */ } };
    bind('play', () => { void videoRef.current?.play().catch(() => {}); });
    bind('pause', () => videoRef.current?.pause());
    bind('previoustrack', () => nextVideo(-1));
    bind('nexttrack', () => nextVideo(1));
    bind('seekbackward', () => seek(now() - 10));
    bind('seekforward', () => seek(now() + 10));
    bind('seekto', details => { if (typeof details.seekTime === 'number') seek(details.seekTime); });
    session.playbackState = playing ? 'playing' : 'paused';
    return () => { (['play', 'pause', 'previoustrack', 'nexttrack', 'seekbackward', 'seekforward', 'seekto'] as const).forEach(action => bind(action, null)); };
  }, [active?.id, active?.name, active?.thumbnail, playing, nextVideo, seek, now]);
  useEffect(() => {
    if (!active || !duration || !('mediaSession' in navigator)) return;
    try { navigator.mediaSession.setPositionState({ duration, playbackRate: prefs.speed, position: clampTime(position, duration) }); } catch { /* Position state is optional. */ }
  }, [activeId, duration, position, prefs.speed]);
  // Stutter watch: when direct decoding drops frames, switch to live conversion (VLC-style frame pacing).
  useEffect(() => {
    if (!playing || engine !== 'direct' || !active?.native || !window.videe?.liveSource || prefs.smooth !== 'auto' || minimized || engineChoice(active.id) === 'direct') return;
    const video = videoRef.current; if (!video?.getVideoPlaybackQuality) return;
    let last = video.getVideoPlaybackQuality(); let strikes = 0; let warm = 0;
    const timer = window.setInterval(() => {
      const current = videoRef.current; if (!current) return;
      const quality = current.getVideoPlaybackQuality();
      const total = quality.totalVideoFrames - last.totalVideoFrames; const dropped = quality.droppedVideoFrames - last.droppedVideoFrames; last = quality;
      if (current.paused || current.seeking || document.hidden || current.playbackRate > 2 || ++warm < 2 || total < 10) return;
      strikes = dropped / total > 0.12 ? strikes + 1 : Math.max(0, strikes - 1);
      if (strikes >= 2) { window.clearInterval(timer); void switchEngine('live', t('Stutter detected · smooth playback on')); }
    }, 2000);
    return () => window.clearInterval(timer);
  }, [playing, engine, active?.id, active?.native, prefs.smooth, minimized, switchEngine]);
  // ---- Built-in mpv engine (Windows) -------------------------------------
  // A repackaged stream lives as long as the source it feeds.
  useEffect(() => { if (!source.startsWith('blob:')) { mse.current?.dispose(); mse.current = null; } }, [source]);
  useEffect(() => { void window.videe?.mpv?.available().then(ok => { mpvReady.current = !!ok; }).catch(() => {}); }, []);
  useEffect(() => {
    // Read the live engine, not this render's: a newer video may already be opening in mpv.
    if (engineRef.current === 'mpv') return;
    const media = mpvMedia.current;
    if (!media) return;
    media.dispose(); mpvMedia.current = null;
    if ((videoRef.current as unknown) === media) (videoRef as React.MutableRefObject<HTMLVideoElement | null>).current = null;
  }, [engine, source]);
  useEffect(() => { const media = mpvMedia.current; if (engine === 'mpv' && media) media.muted = muted; }, [engine, muted, source]);
  useEffect(() => { const media = mpvMedia.current; if (engine === 'mpv' && media) media.loop = prefs.repeat === 'one' && !(looping && ab.b !== null); }, [engine, source, prefs.repeat, looping, ab.b]);
  // Subtitles are drawn by mpv: hand it the loaded WebVTT text.
  useEffect(() => {
    const media = mpvMedia.current;
    if (engine !== 'mpv' || !media) return;
    let cancelled = false;
    void (async () => {
      const text = subtitle?.url ? await fetch(subtitle.url).then(response => response.text()).catch(() => '') : '';
      if (!cancelled) await media.setSubtitle(text || null, captions);
    })();
    return () => { cancelled = true; };
  }, [engine, source, subtitle?.url, captions]);
  // The turned picture is scaled to fit the video area, so its size follows the area's.
  useEffect(() => {
    const surface = surfaceRef.current; if (!surface || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(([entry]) => setFrameBox({width: entry.contentRect.width, height: entry.contentRect.height}));
    observer.observe(surface);
    return () => observer.disconnect();
  }, [activeId]);
  useEffect(() => () => window.clearTimeout(turnTimer.current), []);
  // mpv turns the picture itself (and keeps it fitted to its window).
  useEffect(() => { const media = mpvMedia.current; if (engine === 'mpv' && media) media.rotate = quarterTurn(spin); }, [engine, source, spin]);
  // mpv draws in a native window over the page. Keep it on the video area, clear of the header,
  // the control bar and anything open on top (menus, dialogs), and hide it when there's no video.
  const mpvBlocked2 = !!modal || moreOpen;
  useEffect(() => {
    const bridge = window.videe?.mpv;
    if (engine !== 'mpv' || !bridge) return;
    let frame = 0; let last = ''; let barShown = false;
    const visible = (el: Element | null) => { if (!el) return null; const style = getComputedStyle(el); if (style.visibility === 'hidden' || style.display === 'none' || Number(style.opacity) < 0.05) return null; const r = el.getBoundingClientRect(); return r.width && r.height ? r : null; };
    const measure = () => {
      frame = requestAnimationFrame(measure);
      const surface = mpvSurface.current;
      type Box = { x: number; y: number; width: number; height: number; radius?: number; bar?: boolean };
      let rect: (Box & { holes: Box[] }) | null = null;
      if (surface && !mpvBlocked2 && !document.querySelector('dialog[open]')) {
        // The video window keeps the surface's full size, so showing the controls never resizes the
        // picture. Bars drawn over it are cut out of the window instead, which lets them show through.
        const r = surface.getBoundingClientRect();
        const top = Math.max(0, r.top), bottom = Math.min(window.innerHeight, r.bottom);
        const left = Math.max(0, r.left), right = Math.min(window.innerWidth, r.right);
        const fullscreenRoot = document.fullscreenElement;
        const holes: Box[] = [];
        for (const el of [document.querySelector('.app-header'), document.querySelector('.player-controls'), document.querySelector('.mini-controls'), document.querySelector('.editor-panel')]) {
          // In full screen only the player is drawn; the rest of the page (the header) isn't visible.
          if (fullscreenRoot && el && !fullscreenRoot.contains(el)) continue;
          const o = visible(el);
          if (!o || o.right <= left || o.left >= right || o.bottom <= top || o.top >= bottom) continue;
          const x = Math.max(left, o.left), y = Math.max(top, o.top);
          holes.push({ x: x - left, y: y - top, width: Math.min(right, o.right) - x, height: Math.min(bottom, o.bottom) - y, radius: parseFloat(getComputedStyle(el!).borderTopLeftRadius) || 0, bar: !el!.classList.contains('app-header') });
        }
        if (bottom - top > 8 && right - left > 8) rect = { x: left, y: top, width: right - left, height: bottom - top, holes };
      }
      const key = rect ? [rect, ...rect.holes].map(b => `${Math.round(b.x)},${Math.round(b.y)},${Math.round(b.width)},${Math.round(b.height)},${Math.round(b.radius || 0)}`).join(';') : 'hidden';
      // While a bar is cut out of the video, keep a recent frame behind it for its frosted glass.
      // Grabbing a frame while the video plays makes mpv's picture tear on Windows (tested on a real
      // PC), so the frame behind the glass bar is only taken while paused.
      const bar = !!rect?.holes.some(h => h.bar);
      const paused = !!mpvMedia.current?.paused;
      if (surface && bar && paused && !barShown) {
        void bridge.snapshot().then(url => { if (url && mpvSurface.current === surface) surface.style.backgroundImage = `url("${url}")`; }).catch(() => {});
      }
      barShown = bar && paused;
      if (key !== last) { last = key; void bridge.place(rect).catch(() => {}); }
    };
    measure();
    return () => { cancelAnimationFrame(frame); void bridge.place(null).catch(() => {}); };
  }, [engine, source, mpvBlocked2]);
  useEffect(() => {
    if (modal !== 'playback') return;
    const sample = () => { const quality = videoRef.current?.getVideoPlaybackQuality?.(); if (quality) setFrameStats({dropped: quality.droppedVideoFrames, total: quality.totalVideoFrames}); };
    sample(); const timer = window.setInterval(sample, 1000);
    return () => window.clearInterval(timer);
  }, [modal]);
  const loaded = () => {
    const video = videoRef.current; if(!video || !activeId) return;
    const live = engineRef.current === 'live';
    const first = firstLoad.current; firstLoad.current = false;
    const probed = analysisRef.current?.info.duration || 0;
    const finiteDuration = live ? (probed || durationRef.current) : (Number.isFinite(video.duration) ? video.duration : 0);
    setVideoDims({width: video.videoWidth, height: video.videoHeight});
    setDuration(finiteDuration); durationRef.current = finiteDuration; video.playbackRate = prefs.speed; video.volume = prefs.volume; setLoading(false);
    if (live) recoveries.current = 0;
    if (finiteDuration) updateItem(activeId,{duration:finiteDuration});
    const stored = itemsRef.current.find(i=>i.id===activeId);
    if (first) {
      const saved = clipLoop(stored?.loopA ?? NaN, stored?.loopB ?? NaN, finiteDuration);
      if (saved) { setAb(saved); setLooping(true); }
    }
    // Some MP4s carry a codec the decoder silently skips, leaving sound with a black picture.
    if (!live && active?.native && analysisRef.current?.info.video && !video.videoWidth && window.videe?.liveSource) {
      void switchEngine('live', t('Converting video for playback')); return;
    }
    if (live && seekOnLoad.current !== null) { video.currentTime = seekOnLoad.current; seekOnLoad.current = null; }
    if (!live) {
      if (seekOnLoad.current !== null) { video.currentTime = clampTime(seekOnLoad.current, finiteDuration); setPosition(video.currentTime); seekOnLoad.current = null; }
      else if (first) {
        const storedPosition = stored?.position || 0;
        if((!startFromBeginning.current || forceResume.current) && (prefs.resume || forceResume.current) && storedPosition < finiteDuration - 2) { video.currentTime = storedPosition; setPosition(storedPosition); offerStartOver(storedPosition); }
      }
    }
    if((first && prefs.autoplay) || playAfterLoad.current) void video.play().catch(()=>{});
    playAfterLoad.current = false; startFromBeginning.current = false; forceResume.current = false;
  };
  const handleEnded = () => {
    if(looping&&ab.a!==null&&ab.b!==null) { seek(ab.a); if (engineRef.current === 'live') playAfterLoad.current = true; else void videoRef.current?.play().catch(()=>notify(t('Press Play to resume.'))); return; }
    if(activeId) updateItem(activeId,{position:0});
    const next = nextOnEnded(queue.current.indexOf(activeId || ''), queue.current.length, prefs.repeat, prefs.autoAdvance);
    const item = itemsRef.current.find(i => i.id === queue.current[next]);
    if(!item) return;
    if(item.id === activeId) { if (engineRef.current === 'live' && activeId) { void startLive(activeId, 0, true); return; } seek(0); void videoRef.current?.play().catch(()=>notify(t('Press Play to resume.'))); }
    else void openItem(item, true);
  };
  const handleVideoError = () => {
    const item = itemsRef.current.find(i => i.id === activeRef.current);
    const at = pendingSeek.current ?? now();
    // The built-in engine couldn't open it: fall back to conversion for this video.
    // A hiccup (the engine restarting, a stray error while reopening) gets one more try in mpv first.
    if (item && engineRef.current === 'mpv') {
      if (mpvRetried.current.has(item.id)) mpvBlocked.current.add(item.id); else mpvRetried.current.add(item.id);
      void startLive(item.id, at, playAfterLoad.current || !videoRef.current?.paused); return;
    }
    if (item?.native && window.videe?.liveSource) {
      if (engineRef.current === 'direct' && !triedLive.current && engineChoice(item.id) !== 'direct') { triedLive.current = true; void switchEngine('live', t('Converting video for playback')); return; }
      if (engineRef.current === 'live' && recoveries.current < 2) { recoveries.current++; void startLive(item.id, at, playAfterLoad.current || !videoRef.current?.paused); return; }
    }
    setLoading(false); setPlaying(false); setError(t('This video format is not supported by this player.'));
  };
  const handleTimeUpdate = () => {
    if (pendingSeek.current !== null) return;
    const at = now();
    if (stopAt.current !== null && at >= stopAt.current) { stopAt.current = null; videoRef.current?.pause(); if (engineRef.current === 'live') playAfterLoad.current = false; return; }
    if (looping && ab.a !== null && ab.b !== null && at >= ab.b) { seek(ab.a); if (engineRef.current === 'live') playAfterLoad.current = true; return; }
    if (previewEdits && segmentsRef.current.length) {
      const kept = normalizeSegments(segmentsRef.current, durationRef.current);
      if (!kept.some(s => at >= s.start - 0.02 && at < s.end)) {
        const next = kept.find(s => s.start > at - 0.02);
        if (next) { seek(next.start); if (engineRef.current === 'live') playAfterLoad.current = true; }
        else { videoRef.current?.pause(); if (engineRef.current === 'live') playAfterLoad.current = false; setPreviewEdits(false); }
        return;
      }
    }
    if (Math.abs(at - lastPositionPaint.current) >= .25) { lastPositionPaint.current = at; setPosition(at); }
    if (performance.now() - lastSave.current > 15000) saveProgress();
  };
  mediaHandlers.current = { loadedmetadata: loaded, timeupdate: handleTimeUpdate, ended: handleEnded, error: handleVideoError, play: () => setPlaying(true), pause: () => { setPlaying(false); saveProgress(); }, waiting: () => setLoading(true), playing: () => setLoading(false), canplay: () => setLoading(false) };
  const shiftCues = (event: React.SyntheticEvent<HTMLTrackElement>) => {
    const offset = engineRef.current === 'live' ? liveOffset.current : 0;
    const track = event.currentTarget.track;
    if (!offset || !track?.cues) return;
    for (const cue of Array.from(track.cues)) {
      if (cue.endTime - offset <= 0) { track.removeCue(cue); continue; }
      cue.startTime = Math.max(0, cue.startTime - offset); cue.endTime -= offset;
    }
  };
  const persistLoop = (range: {a:number;b:number}) => { if(activeId) updateItem(activeId,{loopA:range.a,loopB:range.b}); };
  const applyLoop = (a: number, b: number) => {
    const range = clipLoop(a, b, duration);
    if (!range) { notify(t('Set a loop at least 0.25 seconds long.')); return null; }
    setAb(range); persistLoop(range); return range;
  };
  const toggleLoop = () => {
    if (looping) { setLooping(false); return; }
    setLooping(true);
    const stored = itemsRef.current.find(i => i.id === activeId);
    const saved = clipLoop(stored?.loopA ?? ab.a ?? NaN, stored?.loopB ?? ab.b ?? NaN, duration);
    if (saved) { setAb(saved); seek(saved.a); }
    else setAb({ a: null, b: null });
  };
  const onSeekBar = (value: number) => {
    if (looping && (ab.a === null || ab.b === null)) {
      if (ab.a === null) { setAb({ a: value, b: null }); seek(value); return; }
      const range = applyLoop(ab.a, value);
      if (range) seek(range.a);
      return;
    }
    seek(value);
  };
  const importSubtitle = async (file?: File) => { if(!file) return; try { if(file.size > 5*1024*1024) throw new Error('Choose a subtitle file smaller than 5 MB.'); const text = toVtt(await file.text()); setSubtitle({url:URL.createObjectURL(new Blob([text],{type:'text/vtt'})),name:file.name}); setCaptions(true); } catch(e) { notify(errorText(e, 'Could not load subtitles.')); } };
  const convert = async () => {
    if(!active?.native || !window.videe) return;
    const id = active.id; const at = pendingSeek.current ?? now(); const play = !!videoRef.current && !videoRef.current.paused;
    setJobKind('convert'); setConversion(0); setConversionTotal(analysisRef.current?.info.duration || duration);
    try {
      const src = await window.videe.convertVideo(id);
      if (activeRef.current !== id) return;
      rememberEngine(id); engineRef.current = 'direct'; liveOffset.current = 0; setEngine('direct');
      const refreshed = await window.videe.analyzeVideo(id).catch(() => null); analysisRef.current = refreshed; setAnalysis(refreshed);
      seekOnLoad.current = at; playAfterLoad.current = play; setError(''); setSource(src); setLoading(true);
      notify(t('Playback copy ready. Seeking is now instant.'));
    } catch(e) { notify(errorText(e, 'Could not convert this video.')); }
    finally { setConversion(null); setJobKind('convert'); }
  };
  const removePlaybackCopy = async () => {
    if (!active?.native || !window.videe?.useOriginal) return;
    const id = active.id;
    try { await window.videe.useOriginal(id); rememberEngine(id); const refreshed = await window.videe.analyzeVideo(id).catch(() => null); analysisRef.current = refreshed; setAnalysis(refreshed); await switchEngine(refreshed?.plan.mode === 'direct' ? 'direct' : 'live'); rememberEngine(id); }
    catch (e) { notify(errorText(e, 'Could not remove the playback copy.')); }
  };
  const removeFromLibrary = async (ids: string[], quiet = false) => {
    const unique = [...new Set(ids)].filter(id => itemsRef.current.some(item => item.id === id));
    if (!unique.length) { if (!quiet) setDeleteIds(null); return false; }
    try {
      for (const id of unique) {
        const item = itemsRef.current.find(current => current.id === id);
        if (item?.native) await window.videe?.forgetVideo(id);
        await removeItem(id);
        const url = urls.current.get(id);
        if (url) { URL.revokeObjectURL(url); urls.current.delete(id); }
      }
      if (activeRef.current && unique.includes(activeRef.current)) {
        ++openSequence.current;
        videoRef.current?.pause();
        setActiveId(null); activeRef.current = null; setSource(''); setError(''); setLoading(false); setPosition(0); setDuration(0); setSubtitle(null); setEditing(false);
      }
      const next = itemsRef.current.filter(item => !unique.includes(item.id));
      itemsRef.current = next;
      setItems(next);
      setSelected(current => current.filter(id => !unique.includes(id)));
      saveCollections(collectionsRef.current.map(collection => ({ ...collection, ids: collection.ids.filter(id => !unique.includes(id)) })));
      if (!quiet) setDeleteIds(null);
      return true;
    } catch { if (!quiet) notify(t('Could not remove this video. Cancel any active conversion first.')); return false; }
  };
  const removeFromLibraryRef = useRef(removeFromLibrary); removeFromLibraryRef.current = removeFromLibrary;
  // Desktop: videos whose file was moved, renamed or deleted leave the library on their own. The check
  // runs at launch, whenever the window comes back to the front, and when the player closes. The video
  // on screen is left alone, and so are videos on a drive that isn't connected.
  const pruneRunning = useRef(false); const pruneAt = useRef(0);
  useEffect(() => {
    if (!ready || !window.videe?.missingVideos) return;
    const prune = async (force = false) => {
      if (pruneRunning.current || (!force && Date.now() - pruneAt.current < 3000)) return;
      const ids = itemsRef.current.filter(item => item.native && item.id !== activeRef.current).map(item => item.id);
      if (!ids.length) return;
      pruneRunning.current = true; pruneAt.current = Date.now();
      try {
        const missing = (await window.videe!.missingVideos!(ids)).filter(id => id !== activeRef.current);
        if (missing.length && await removeFromLibraryRef.current(missing, true)) notify(missing.length === 1 ? t('Removed a video from the library because its file was moved or deleted.') : t('Removed {count} videos from the library because their files were moved or deleted.', { count: missing.length }));
      } catch { /* Try again next time. */ }
      finally { pruneRunning.current = false; }
    };
    void prune(true);
    const onFocus = () => { void prune(); };
    const onVisible = () => { if (document.visibilityState === 'visible') void prune(); };
    window.addEventListener('focus', onFocus); document.addEventListener('visibilitychange', onVisible);
    return () => { window.removeEventListener('focus', onFocus); document.removeEventListener('visibilitychange', onVisible); };
  }, [ready, activeId, notify]);
  const confirmDelete = async () => { if (deleteIds?.length) await removeFromLibrary(deleteIds); };
  const deleteCollection = async (collection: Collection) => {
    if (collection.kind === 'folder') await removeFromLibrary(collection.ids);
    saveCollections(collectionsRef.current.filter(current => current.id !== collection.id));
    setScope(current => current === collection.id ? '' : current);
  };
  const currentCollection = collections.find(c=>c.id===scope);
  const playlistOrder = currentCollection?.kind==='playlist' ? currentCollection : undefined;
  const activeSortKey = sortKey(scope, view, !!playlistOrder);
  const activeSort = (activeSortKey && folderSort[activeSortKey]) || { sort: prefs.sort, dir: prefs.sortDir };
  const filtered = useMemo(() => items
    .filter(item => (!scope || collections.find(c=>c.id===scope)?.ids.includes(item.id)) && (view !== 'favorites' || item.favorite) && (view !== 'continue' || (item.position > 0 && item.position < item.duration - 2)) && matchesQuery(item.name, query))
    .sort((a,b) => playlistOrder ? playlistOrder.ids.indexOf(a.id)-playlistOrder.ids.indexOf(b.id) : compareMedia(a,b,activeSort.sort,activeSort.dir)), [items,view,query,activeSort.sort,activeSort.dir,scope,collections,playlistOrder]);
  visibleIds.current = filtered.map(i=>i.id);
  const counts = useMemo(() => ({
    all: items.length,
    continue: items.filter(item => item.position > 0 && item.position < item.duration - 2).length,
    favorites: items.filter(item => item.favorite).length,
    collections: Object.fromEntries(collections.map(c => [c.id, c.ids.filter(id => items.some(item => item.id === id)).length])),
  }), [items, collections]);
  const folderOf = useMemo(() => { const map = new Map<string,string>(); for (const c of collections) if (c.kind === 'folder') for (const id of c.ids) map.set(id, c.name); return map; }, [collections]);
  const totals = useMemo(() => ({ duration: filtered.reduce((sum, item) => sum + (item.duration || 0), 0), size: filtered.reduce((sum, item) => sum + (item.size || 0), 0) }), [filtered]);
  const index = queue.current.indexOf(activeId || '');
  const info = items.find(item => item.id === infoId);
  const nativeShell = Boolean(window.videe) || Capacitor.isNativePlatform();
  const siteHref = import.meta.env.DEV ? '/site.html' : '/';
  const destinations = [{id:'all' as View, label:t('All videos'), short:t('All'), icon:Film}, {id:'continue' as View,label:t('Continue watching'),short:t('Continue'),icon:Clock3}, {id:'favorites' as View,label:t('Favorites'),short:t('Favorites'),icon:Heart}];
  const folders = collections.filter(c => c.kind === 'folder');
  const sortLabel = t({recent: 'Recently played', name: 'Name', duration: 'Duration', size: 'Size'}[activeSort.sort]);
  const persistSort = (next: {sort: LibrarySort; dir: string}) => {
    if (!activeSortKey) return;
    const dir = next.dir === 'asc' ? 'asc' as const : 'desc' as const;
    const map = {...folderSort, [activeSortKey]: { sort: next.sort, dir }};
    setFolderSort(map);
    try { writeFolderSort(map); } catch { notify(t('Could not save sort order.')); }
    if (!scope) setPrefs({...prefs, sort: next.sort, sortDir: dir});
  };
  const chooseSort = (sort: LibrarySort) => persistSort({ sort, dir: activeSort.sort === sort ? activeSort.dir : DEFAULT_DIR[sort] });
  const toggleSort = (sort: LibrarySort) => persistSort(nextSortPref(activeSort, sort));
  const pickingLoop = looping && (ab.a===null || ab.b===null);
  const range = looping ? ab : {a:null,b:null};
  const rangeStartPct = duration && range.a!==null ? (range.a/duration)*100 : 0;
  const rangeEndPct = !duration || range.b===null ? 100 : (range.b/duration)*100;
  const clearFilters = () => { setQuery(''); setViewSlide('in'); setScope(''); setView('all'); };
  const viewOrder: View[] = ['all', 'continue', 'favorites'];
  const selectView = (next: View) => {
    if (next === view) {setViewSlide('in');setScope('');return;}
    setViewSlide(viewOrder.indexOf(next) > viewOrder.indexOf(view) ? 'fwd' : 'back');
    setView(next); setScope('');
  };
  const openScope = (id: string) => { setViewSlide('in'); setScope(id); setView('all'); setQuery(''); };
  const setLayout = (layout: Preferences['layout']) => {
    if (layout === prefs.layout) return;
    setViewSlide(layout);
    setPrefs({...prefs, layout});
  };
  const minimizePlayer = async () => {
    if (document.fullscreenElement) await document.exitFullscreen();
    saveProgress(); setItems(itemsRef.current); setControlsLocked(false); setEditing(false);
    setVideoZoom(1); setVideoPan({x:0,y:0}); setMinimized(true); setViewSlide('in');
  };
  // Library keys: Ctrl/⌘+F or / to search, Ctrl/⌘+A to select everything shown, Delete to remove the
  // selection (asks first), Esc to clear it.
  const libraryKeys = useRef<(e: KeyboardEvent) => void>(() => {});
  libraryKeys.current = e => {
    if (watching || e.defaultPrevented || e.altKey || modal || tourOpen || creating || deleteIds || infoId || document.querySelector('dialog[open]')) return;
    const mod = e.ctrlKey || e.metaKey; const key = e.key.toLowerCase();
    const search = document.querySelector<HTMLInputElement>('.search-box input');
    if (search && ((mod && key === 'f' && !e.shiftKey) || (e.key === '/' && !mod && !ownsKey(e)))) { e.preventDefault(); search.focus(); search.select(); return; }
    if (ownsKey(e)) return;
    if (mod && key === 'a' && !e.shiftKey && filtered.length) { e.preventDefault(); setSelected(filtered.map(item => item.id)); return; }
    if (mod) return;
    if ((e.key === 'Delete' || (e.key === 'Backspace' && window.videe?.platform === 'darwin')) && selected.length) { e.preventDefault(); setDeleteIds(selected.slice()); return; }
    if (e.key === 'Escape' && selected.length) { e.preventDefault(); setSelected([]); }
  };
  useEffect(() => { const handler = (e: KeyboardEvent) => libraryKeys.current(e); document.addEventListener('keydown', handler); return () => document.removeEventListener('keydown', handler); }, []);
  const goBackRef = useRef(() => {}); goBackRef.current = () => { if (activeRef.current && !minimized) void minimizePlayer(); };
  // The mouse's Back button (and Windows' browser-back command) returns from the player to the library.
  useEffect(() => {
    const back = (event: MouseEvent) => { if (event.button !== 3 || !watching || controlsLocked || modal || document.querySelector('dialog[open]')) return; event.preventDefault(); goBackRef.current(); };
    window.addEventListener('mouseup', back);
    return () => window.removeEventListener('mouseup', back);
  }, [watching, controlsLocked, modal]);
  const closePlayer = () => {
    if(conversion !== null) { notify(t('Cancel the current video task before returning to the library.')); return; }
    saveProgress(); videoRef.current?.pause(); ++openSequence.current; window.clearTimeout(liveSeekTimer.current); pendingSeek.current = null;
    if (engineRef.current === 'live') void window.videe?.stopLive?.();
    engineRef.current = 'direct'; liveOffset.current = 0; setEngine('direct');
    activeRef.current = null; setMinimized(false); setItems(itemsRef.current); setActiveId(null); setSource(''); setError(''); setLoading(false); setPlaying(false); setSubtitle(null); setEmbeddedTracks([]); setViewSlide('in'); setEditing(false);
  };
  const dropOnFolder = (id: string, ids: string[]) => {
    const target = collectionsRef.current.find(c => c.id === id);
    if (relocate(ids, id)) notify(target ? t(ids.length === 1 ? 'Moved 1 video to {folder}.' : 'Moved {n} videos to {folder}.', { n: ids.length, folder: target.name }) : t(ids.length === 1 ? 'Removed 1 video from folders.' : 'Removed {n} videos from folders.', { n: ids.length }));
  };
  // Stable card actions: rows re-render only when their own video changes.
  const cardActions = useRef<CardActions>(null!);
  cardActions.current = {
    open: (item, resume = false) => void openItem(item, resume, resume),
    select: (id, checked, rangeSelect) => {
      const order = visibleIds.current;
      if (rangeSelect && lastChecked.current && order.includes(lastChecked.current)) {
        const [from, to] = [order.indexOf(lastChecked.current), order.indexOf(id)].sort((a, b) => a - b);
        const span = order.slice(from, to + 1);
        setSelected(current => checked ? [...new Set([...current, ...span])] : current.filter(value => !span.includes(value)));
      } else setSelected(current => checked ? [...new Set([...current, id])] : current.filter(value => value !== id));
      lastChecked.current = id;
    },
    favorite: id => { const item = itemsRef.current.find(i => i.id === id); if (item) updateItem(id, {favorite: !item.favorite}); },
    info: id => setInfoId(id),
    reset: id => { updateItem(id, {position: 0, lastPlayed: 0}); notify(t('Watch history reset.')); },
    move: (ids, dest) => { relocate(ids, dest); },
    remove: id => setDeleteIds([id]),
    rename: id => setRenamingId(id),
    commitRename: (id, name) => { setRenamingId(current => current === id ? null : current); if (name !== null) renameItem(id, name); },
    reveal: window.videe?.revealVideo ? id => void window.videe?.revealVideo(id) : undefined,
    dragIds: id => selectedRef.current.includes(id) ? selectedRef.current.slice() : [id],
    openFolder: id => openScope(id),
    dropOnFolder,
  };
  useEffect(() => {
    const root = document.documentElement;
    root.dataset.theme = prefs.theme;
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
    const syncMotion = () => { root.dataset.motion = prefs.motion && !reducedMotion.matches ? 'on' : 'off'; };
    syncMotion();
    reducedMotion.addEventListener('change', syncMotion);
    const syncDark = () => {
      const dark = prefs.theme === 'dark' || (prefs.theme === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches);
      root.classList.toggle('dark', dark);
    };
    syncDark();
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    media.addEventListener('change', syncDark);
    return () => { media.removeEventListener('change', syncDark); reducedMotion.removeEventListener('change', syncMotion); };
  }, [prefs.theme, prefs.motion]);
  const timeText = (seconds: number) => prefs.timecode ? timecode(seconds, fps) : timeLabel(seconds);
  const engineLabel = engine === 'live' && !source.startsWith('blob:') ? t('Smooth playback') : analysis?.converted === 'edited' ? t('Edited copy') : '';
  const jobPercent = conversion !== null && conversionTotal ? Math.min(100, conversion / conversionTotal * 100) : 0;
  const blockingJob = conversion !== null && jobKind !== 'export';
  const turnFit = rotationFit(spin, frameBox, videoDims);
  const locationName = currentCollection ? currentCollection.name : view === 'continue' ? t('Continue watching') : view === 'favorites' ? t('Favorites') : t('All videos');
  const LocationIcon = currentCollection ? (currentCollection.kind === 'playlist' ? ListVideo : Folder) : Layers;
  const showFolders = !scope && view === 'all' && !query && folders.length > 0;
  const hoverFrame = hover && filmstrip.length ? filmstrip[Math.min(filmstrip.length - 1, Math.floor(hover.pct / 100 * filmstrip.length))] : null;
  return <div className={`app-shell ${watching ? 'watching' : 'browsing'} ${window.videe?.platform === 'darwin' ? 'native-mac' : ''}`}
    onDragEnter={e => { e.preventDefault(); if(controlsLocked)return; if(e.dataTransfer.types.includes('Files')) { dragDepth.current++; setDragging(true); } }}
    onDragOver={e => e.preventDefault()}
    onDragLeave={e => { e.preventDefault(); if(--dragDepth.current <= 0) { dragDepth.current=0; setDragging(false); } }}
    onDrop={e => { e.preventDefault(); dragDepth.current=0; setDragging(false); if (e.dataTransfer.files.length) void importFiles(Array.from(e.dataTransfer.files), null, true); }}>
    <a className="skip-link" href="#main">{t('Skip to content')}</a>
    <input ref={fileRef} className="file-input" type="file" accept="video/*,.mkv,.avi,.divx,.wmv,.asf,.flv,.f4v,.mpeg,.mpg,.m2ts,.mts,.ts,.3gp,.3g2,.ogv,.vob,.mxf,.dv,.hevc,.av1,.rm,.rmvb" multiple hidden onChange={e => { void importFiles(Array.from(e.target.files || []), 'files'); e.target.value=''; }}/>
    <input ref={bindFolderInput} className="folder-input" type="file" multiple hidden onChange={e => { const files = Array.from(e.target.files || []); e.target.value=''; if(!files.length) { notify(t('No videos in this folder.')); return; } void importFiles(files, 'folder'); }}/>
    <input ref={subtitleRef} type="file" accept=".srt,.vtt" hidden onChange={e => { void importSubtitle(e.target.files?.[0]); e.target.value=''; }}/>

    <header className="app-header" inert={controlsLocked}>
      {watching ? <div className="player-heading"><IconButton icon={ArrowLeft} label={t('Back to library')} onClick={() => void minimizePlayer()}/><h1 title={active.name}>{active.name.replace(/\.[^.]+$/, '')}</h1>{engineLabel && <button type="button" className={`engine-badge ${engine}`} onClick={() => setModal('playback')} title={t('Playback details')}><Zap size={13} aria-hidden="true"/>{engineLabel}</button>}</div>
        : <div className="brand"><img src="./icon.png" width="30" height="30" alt=""/><span>Videe</span></div>}
      <div className="header-actions">
        {!watching && <><button className="icon-button header-open-video" aria-label={t('Open video')} title={t('Open video')} disabled={busy || !ready} onClick={() => void pickFiles()}>{busy && busySource === 'files' ? <Loader2 size={18} className="spin" aria-hidden="true"/> : <Upload size={18} strokeWidth={1.8} aria-hidden="true"/>}</button><button className="icon-button header-open" aria-label={t('Open folder')} title={t('Open folder')} disabled={busy || !ready} onClick={() => void pickFolder()}>{busy && busySource === 'folder' ? <Loader2 size={18} className="spin" aria-hidden="true"/> : <FolderOpen size={18} strokeWidth={1.8} aria-hidden="true"/>}</button></>}
        {watching && <IconButton icon={Scissors} label={editing ? t('Close editor') : t('Edit video')} active={editing} disabled={!duration || !!error} onClick={toggleEditor}/>}
        {!watching && <IconButton icon={CircleHelp} label={t('Quick guide')} className="header-help" onClick={() => setModal('guide')}/>}
        <IconButton icon={Settings2} label={t('Settings')} className="header-settings" onClick={() => setModal('settings')}/>
      </div>
    </header>

    {!watching && <Sidebar view={view} scope={scope} counts={counts} collections={collections} collapsed={prefs.sidebar === 'collapsed'} onView={selectView} onScope={openScope} onCreate={kind => { setCreating(kind); setNewName(''); }} onDropIds={dropOnFolder} onRename={renameCollection} onToggle={() => setPrefs({...prefs, sidebar: prefs.sidebar === 'collapsed' ? 'expanded' : 'collapsed'})}/>}
    <main id="main" tabIndex={-1} className={editing && watching ? 'editing' : undefined}>
      {active && <section className={`player-view${minimized ? ' mini-player' : ''}`} aria-label={minimized ? t('Mini player') : t('Video player')}>
        <div className="player-stage" ref={stageRef} data-chrome={chrome || controlsLocked || editing || moreOpen ? 'on' : 'off'} onPointerMove={() => revealChrome()} onPointerLeave={event => { if (event.pointerType === 'mouse') leaveChrome(); }}>
          <div className="video-surface" ref={surfaceRef} inert={controlsLocked}>
            {source && engine === 'mpv' && <div ref={mpvSurface} className="mpv-surface" onClick={handleVideoClick as unknown as React.MouseEventHandler<HTMLDivElement>} onDoubleClick={handleVideoDoubleClick as unknown as React.MouseEventHandler<HTMLDivElement>}/>}
            {source && engine !== 'mpv' && <video key={source} ref={videoRef} src={source} playsInline preload={engine === 'live' ? 'auto' : 'metadata'} muted={muted} loop={prefs.repeat==='one' && !(looping && ab.b!==null) && engine === 'direct'} data-zoomed={videoZoom>1?'' : undefined} data-turning={turning?'':undefined} style={{transform:`translate(${videoPan.x}px, ${videoPan.y}px) scale(${videoZoom}) rotate(${spin}deg) scale(${turnFit})`}} onClick={handleVideoClick} onDoubleClick={handleVideoDoubleClick} onWheel={handleVideoWheel} onPointerDown={startVideoPan} onPointerMove={moveVideoPan} onPointerUp={endVideoPan} onPointerCancel={endVideoPan} onLoadedMetadata={loaded} onPlay={()=>setPlaying(true)} onPause={()=>{setPlaying(false);saveProgress();}} onWaiting={()=>setLoading(true)} onPlaying={()=>setLoading(false)} onCanPlay={()=>setLoading(false)} onTimeUpdate={handleTimeUpdate} onEnded={handleEnded} onError={handleVideoError}>{subtitle?.url && <track key={subtitle.url} kind="subtitles" src={subtitle.url} srcLang="ja" label={subtitle.name} default onLoad={shiftCues}/>}</video>}
            {loading && !error && !blockingJob && <div className="loading-overlay" role="status"><Loader2 size={28} className="spin"/><span className="sr-only">{t('Loading…')}</span></div>}
            {blockingJob && !error && <div className="cut-progress" role="status"><Loader2 size={28} className="spin"/><span>{t('Creating playback copy')} · {conversionTotal ? `${Math.round(jobPercent)}%` : timeLabel(conversion ?? 0)}</span><progress className="job-progress" max={100} value={jobPercent}/><button className="secondary-button" onClick={() => void window.videe?.cancelConversion()}>{t('Cancel')}</button></div>}
            {osd && <div className="player-osd" role="status" aria-live="polite">{osd}</div>}
            {error && <div className="player-error"><Film size={28} aria-hidden="true"/><h2>{t('Can’t play')}</h2>
              <p>{active.native ? t('Convert to a supported format.') : t('This format isn’t supported.')}</p>
              {active.native && (conversion !== null ? <><span className="conversion-status"><Loader2 size={16} className="spin"/>{t('Converting')} · {timeLabel(conversion)}</span><button className="secondary-button" onClick={() => void window.videe?.cancelConversion()}>{t('Cancel')}</button></>
                : <button className="primary-button" onClick={() => void convert()}>{t('Convert & play')}</button>)}
              <details className="error-details"><summary>{t('Details')}</summary><p>{error}</p></details>
            </div>}
          </div>
          {minimized && <div className="mini-controls">
            <span className="mini-title" title={active.name}>{active.name.replace(/\.[^.]+$/, '')}</span>
            <IconButton icon={playing ? Pause : Play} label={playing ? t('Pause') : t('Play')} className="mini-play" onClick={togglePlay}/>
            <IconButton icon={Maximize} label={t('Restore player')} onClick={()=>setMinimized(false)}/>
            <IconButton icon={X} label={t('Close player')} onClick={closePlayer}/>
          </div>}
          <div className="player-controls" data-more={moreOpen ? '' : undefined} onMouseDown={event => { if ((event.target as HTMLElement).closest('button')) event.preventDefault(); }} onPointerEnter={() => revealChrome(true)} onPointerLeave={() => revealChrome()} onFocusCapture={() => revealChrome(true)}>
            <div className="seek-bar" data-loop={looping?'':undefined} data-live={engine === 'live' ? '' : undefined} inert={controlsLocked||undefined} style={{'--progress':`${duration ? position/duration*100 : 0}%`,'--loop-a':`${rangeStartPct}%`,'--loop-b':`${rangeEndPct}%`} as React.CSSProperties}
              onPointerEnter={() => loadFilmstrip()}
              onPointerMove={e => { if (!duration) return; const rect = e.currentTarget.getBoundingClientRect(); const pct = Math.max(0, Math.min(100, (e.clientX - rect.left) / rect.width * 100)); setHover({ t: pct / 100 * duration, pct }); }}
              onPointerLeave={() => setHover(null)}>
              <input className="seek-play" aria-label={pickingLoop ? (ab.a===null ? t('Loop start') : t('Loop end')) : t('Playback position')} type="range" min="0" max={duration || 1} step="0.1" value={position} aria-valuetext={t('{position} of {duration}', { position: timeLabel(position), duration: timeLabel(duration) })} disabled={!duration || !!error} onChange={e => onSeekBar(Number(e.target.value))}/>
              {looping && range.a!==null && <input className="seek-a" aria-label={t('Loop start')} type="range" min="0" max={duration || 1} step="0.1" value={range.a} disabled={!duration || !!error} onChange={e => ab.b===null ? setAb({a:Number(e.target.value),b:null}) : applyLoop(Number(e.target.value), ab.b)}/>}
              {looping && range.b!==null && <input className="seek-b" aria-label={t('Loop end')} type="range" min="0" max={duration || 1} step="0.1" value={range.b} disabled={!duration || !!error} onChange={e => applyLoop(ab.a!, Number(e.target.value))}/>}
              {segments.length > 0 && <span className="seek-segments" aria-hidden="true">{normalizeSegments(segments, duration).map(s => <span key={`${s.start}-${s.end}`} style={{left:`${s.start / (duration || 1) * 100}%`, width:`${(s.end - s.start) / (duration || 1) * 100}%`}}/>)}</span>}
              {hover && <span className="seek-hover" style={{left:`${hover.pct}%`}} aria-hidden="true">{hoverFrame && <img src={hoverFrame} alt=""/>}<span>{timeText(hover.t)}</span></span>}
            </div>
            <div className="control-row">
              <div className="transport" inert={controlsLocked||undefined}>
                <IconButton icon={playing ? Pause : Play} label={playing ? t('Pause') : t('Play')} className="transport-play" disabled={!source || !!error} onClick={togglePlay}/>
                <IconButton icon={Rewind} label={t('Back 10 seconds')} disabled={!!error} onClick={() => seek((pendingSeek.current ?? position)-10)}/>
                <IconButton icon={FastForward} label={t('Forward 10 seconds')} disabled={!!error} onClick={() => seek((pendingSeek.current ?? position)+10)}/>
                {index > 0 && <IconButton icon={SkipBack} label={t('Previous video')} onClick={() => nextVideo(-1)}/>}{index < queue.current.length-1 && <IconButton icon={SkipForward} label={t('Next video')} onClick={() => nextVideo(1)}/>}
                <button type="button" className="time-label" title={t('Show remaining time')} onClick={() => setPrefs({...prefs, timeDisplay: prefs.timeDisplay === 'remaining' ? 'elapsed' : 'remaining'})}>{prefs.timeDisplay === 'remaining' ? `−${timeText(Math.max(0, duration - position))}` : timeText(position)}<span> / {timeText(duration)}</span></button>
              </div>
              <div className="playback-options" ref={playbackOptionsRef}>
                <IconButton icon={controlsLocked ? LockKeyhole : LockKeyholeOpen} label={controlsLocked ? t('Unlock controls') : t('Lock controls')} active={controlsLocked} disabled={blockingJob} className="lock-toggle" onClick={()=>{setControlsLocked(locked=>!locked);setChrome(true);}}/>
                <div className="playback-more" id="playback-more" inert={controlsLocked||undefined} onClick={event => { const button = (event.target as HTMLElement).closest('button'); if (button && !button.closest('.zoom-control') && (!button.hasAttribute('aria-pressed') || button.classList.contains('more-lock'))) setMoreOpen(false); }}>
                  <IconButton icon={controlsLocked ? LockKeyhole : LockKeyholeOpen} label={controlsLocked ? t('Unlock controls') : t('Lock controls')} active={controlsLocked} disabled={blockingJob} className="more-lock" onClick={()=>{setControlsLocked(locked=>!locked);setChrome(true);}}/>
                  <IconButton icon={LoopRangeIcon} label={t('Loop')} active={looping} disabled={!duration || !!error || blockingJob} onClick={toggleLoop}/>
                  <IconButton icon={prefs.repeat==='one'?Repeat1:Repeat} label={prefs.repeat==='off'?t('Repeat: Off'):prefs.repeat==='one'?t('Repeat: One'):t('Repeat: All')} active={prefs.repeat!=='off'} onClick={()=>setPrefs({...prefs,repeat:prefs.repeat==='off'?'one':prefs.repeat==='one'?'all':'off'})}/>
                  <div className="volume-control" onWheel={e => { if (!e.deltaY) return; setMuted(false); setPrefs(p => { const volume = Math.max(0, Math.min(1, Math.round((p.volume + (e.deltaY < 0 ? 0.05 : -0.05)) * 100) / 100)); showOsd(t('Volume {n}%', { n: Math.round(volume * 100) })); return { ...p, volume }; }); }}><IconButton icon={muted || prefs.volume===0 ? VolumeX : Volume2} label={muted ? t('Unmute') : t('Mute')} onClick={() => setMuted(!muted)}/><input type="range" aria-label={t('Volume')} title={`${Math.round((muted ? 0 : prefs.volume) * 100)}%`} min="0" max="1" step="0.01" value={muted ? 0 : prefs.volume} style={{'--progress':`${(muted ? 0 : prefs.volume) * 100}%`} as React.CSSProperties} onChange={e => { setMuted(false); setPrefs({...prefs,volume:Number(e.target.value)}); }}/></div>
                  <label className="speed-control"><span>{t('Speed')}</span><select className="speed-select" aria-label={t('Playback speed')} value={prefs.speed} onChange={e => setPrefs({...prefs,speed:Number(e.target.value)})}>{SPEEDS.map(speed => <option key={speed} value={speed}>{speed}×</option>)}</select></label>
                  <button aria-label={t('Subtitles')} title={t('Subtitles')} className={`icon-button caption-button ${subtitle && captions ? 'active' : ''}`} onClick={() => setModal('subtitles')}><Captions size={18} aria-hidden="true"/></button>
                  <IconButton icon={Camera} label={t('Save frame')} disabled={!source || !!error} onClick={() => void snapshot()}/>
                  <IconButton icon={Info} label={t('Playback details')} onClick={() => setModal('playback')}/>
                  <IconButton icon={PictureInPicture2} label={t('Picture in Picture')} onClick={() => void pictureInPicture()}/>
                  <IconButton icon={RotateCw} label={t('Rotate video')} className="rotate-button" disabled={!source || !!error} onClick={rotateVideo}/>
                  <div className="zoom-control" role="group" aria-label={t('Video zoom')}>
                    <IconButton icon={ZoomOut} label={t('Zoom out')} disabled={!source || !!error || videoZoom <= 1} onClick={() => zoomVideo(-1)}/>
                    <button type="button" className="zoom-level" aria-label={t('Reset zoom')} title={t('Reset zoom')} disabled={!source || !!error || videoZoom === 1} onClick={resetVideoView}>{Math.round(videoZoom * 100)}%</button>
                    <IconButton icon={ZoomIn} label={t('Zoom in')} disabled={!source || !!error || videoZoom >= ZOOM_STEPS[ZOOM_STEPS.length - 1]} onClick={() => zoomVideo(1)}/>
                  </div>
                </div>
                <IconButton icon={isFullscreen ? Minimize : Maximize} label={isFullscreen ? t('Exit full screen') : t('Full screen')} onClick={() => void fullscreen()}/>
                <button type="button" className="icon-button more-toggle" aria-label={t('More controls')} title={t('More controls')} aria-haspopup="true" aria-expanded={moreOpen} aria-controls="playback-more" onClick={() => setMoreOpen(open => !open)}><Ellipsis size={18} strokeWidth={1.8} aria-hidden="true"/></button>
              </div>
            </div>
          </div>
        </div>
        {editing && !minimized && <EditorPanel duration={duration} position={position} fps={fps} native={!!active.native && !!window.videe?.exportVideo} segments={segments} selected={selectedSegment} filmstrip={filmstrip} preview={previewEdits} snap={snap} canUndo={past.current.length > 0} canRedo={future.current.length > 0}
          job={conversion !== null && jobKind === 'export' ? {seconds: conversion, total: conversionTotal} : null}
          onSeek={t => seek(t)} onChange={next => { dragBase.current ??= segmentsRef.current; segmentsRef.current = next; setSegments(next); }} onCommit={next => { if (next) commitSegments(next); else if (dragBase.current) { commitSegments(segmentsRef.current, dragBase.current); } dragBase.current = null; }} onSelect={setSelectedSegment}
          onMarkIn={markIn} onMarkOut={markOut} onSplit={splitAtPlayhead} onDelete={deleteSegment} onPlaySegment={playSegment}
          onUndo={undo} onRedo={redo} onReset={() => { commitSegments([]); setSelectedSegment(null); setPreviewEdits(false); }} onTogglePreview={() => setPreviewEdits(value => !value)} onToggleSnap={() => setSnap(value => !value)}
          onExport={() => setModal('export')} onCancelJob={() => void window.videe?.cancelConversion()} onClose={() => setEditing(false)}/>}
      </section>}
      {!watching && <section className="library-section" aria-label={t('Library')}>
        <div className="library-header">
          <div className="library-title"><h1 className="sr-only">{t('Library')}</h1><p className="library-location"><LocationIcon size={16} aria-hidden="true"/>{scope && <><button type="button" className="crumb" onClick={clearFilters}>{t('Library')}</button><ChevronRight size={14} aria-hidden="true"/></>}{currentCollection ? (renamingTitle === currentCollection.id ? <InlineName className="location-name-input" style={{width: titleWidth.current || undefined}} value={currentCollection.name} maxLength={80} label={currentCollection.kind === 'playlist' ? t('Rename playlist') : t('Rename folder')} returnFocus={() => document.querySelector<HTMLElement>('.location-name')} onCommit={name => { renameCollection(currentCollection.id, name); setRenamingTitle(''); }} onCancel={() => setRenamingTitle('')}/> : <button type="button" className="location-name" title={currentCollection.kind === 'playlist' ? t('Rename playlist') : t('Rename folder')} onClick={event => { titleWidth.current = event.currentTarget.offsetWidth; setRenamingTitle(currentCollection.id); }}><span>{locationName}</span><Pencil size={14} aria-hidden="true"/></button>) : <span>{locationName}</span>}</p><p className="library-count" role="status">{t(filtered.length===1?'1 video':'{n} videos', { n: filtered.length })}{totals.duration > 0 ? ` · ${durationLabel(totals.duration)}` : ''}{totals.size > 0 ? ` · ${sizeLabel(totals.size)}` : ''}</p></div>
          {(items.length > 0 || collections.length > 0) && <div className="library-organization"><Organization items={items} collections={collections} save={saveCollections} selected={selected} select={setSelected} scope={scope==='unfiled'?'':scope} setScope={value=>openScope(value==='unfiled'?'':value)} rename={batchRename} onDeleteCollection={deleteCollection}/></div>}
          <nav className="library-tabs" aria-label={t('Browse videos')} data-selected={scope?undefined:view}><span className="tab-pill" aria-hidden="true"/>{destinations.map(({id,label,short,icon:Icon})=><button key={id} aria-label={label} title={label} className={view===id&&!scope?'selected':''} aria-pressed={view===id&&!scope} onClick={()=>selectView(id)}><Icon size={18} aria-hidden="true"/><span className="tab-label" aria-hidden="true">{short}</span></button>)}</nav>
          <div className="search-box"><Search size={16} aria-hidden="true"/><input type="search" inputMode="search" name="video-search" autoComplete="off" spellCheck={false} aria-label={t('Search videos')} placeholder={t('Search…')} value={query} onChange={e => setQuery(e.target.value)}/>{query && <button aria-label={t('Clear search')} onClick={() => setQuery('')}><X size={15} aria-hidden="true"/></button>}</div>
        </div>

        {showFolders && <section className="folder-overview" aria-label={t('Folders')}>
          <button type="button" className="section-toggle" aria-expanded={foldersOpen} onClick={() => setFoldersOpen(open => { try { localStorage.setItem('videe-folders-open', String(!open)); } catch { /* Preference only. */ } return !open; })}>{foldersOpen ? <ChevronDown size={15} aria-hidden="true"/> : <ChevronRight size={15} aria-hidden="true"/>}{t('Folders')}<small>{folders.length}</small></button>
          {foldersOpen && <div className={`folder-grid ${prefs.layout}`}>{folders.map(folder => <FolderCard key={folder.id} folder={folder} items={items} layout={prefs.layout} actions={cardActions}/>)}</div>}
        </section>}
        {playlistOrder&&<button className="secondary-button playlist-play" disabled={!filtered.length} onClick={()=>void openItem(filtered[0],true)}><Play size={15} aria-hidden="true"/>{t('Play playlist')}</button>}
        <div className="library-toolbar">{(filtered.length > 0 || playlistOrder) && <div className="library-selection">{selected.length > 0 ? <span className="selection-status">{t('{n} selected', { n: selected.length })}</span> : playlistOrder ? <span className="selection-status">{t('Playlist order')}</span> : showFolders ? <span className="selection-status section-label">{t('Videos')}</span> : null}{filtered.length > 0 && (selected.length === filtered.length ? <button type="button" className="secondary-button" onClick={()=>setSelected([])}>{t('Clear')}</button> : <button type="button" className="secondary-button" onClick={()=>setSelected(filtered.map(item=>item.id))}>{t('Select all')}</button>)}{selected.length > 0 && folders.length > 0 && <ChoiceMenu label={t('Move to')} trigger={<><Folder size={19} aria-hidden="true"/><span>{t('Move to')}</span></>} value="" options={[...(selected.some(id=>folders.some(folder=>folder.ids.includes(id)))?[{value:'library',label:t('Remove from folder'),icon:<Folder size={17}/>}]:[]),...folders.map(folder=>({value:folder.id,label:folder.name,icon:<Folder size={17}/>}))]} onChange={value=>relocate(selected, value==='library'?'':value)}/>}{selected.length > 0 && <button type="button" className="secondary-button collection-delete-action" onClick={()=>setDeleteIds(selected.slice())}><Trash2 size={16} aria-hidden="true"/>{t('Remove from library')}</button>}</div>}{items.length > 0 && <div className="library-view-options">{prefs.layout==='grid'&&<ChoiceMenu label={t('Sort by')} trigger={<><ArrowDownWideNarrow size={19} aria-hidden="true"/><span>{sortLabel}</span></>} value={activeSort.sort} disabled={!!playlistOrder} options={[{value:'recent',label:t('Recently played')},{value:'name',label:t('Name')},{value:'duration',label:t('Duration')},{value:'size',label:t('Size')}]} onChange={value=>chooseSort(value as LibrarySort)}/>}<div className="layout-switch" data-layout={prefs.layout}><span className="layout-pill" aria-hidden="true"/><IconButton icon={LayoutGrid} label={t('Grid view')} active={prefs.layout==='grid'} onClick={()=>setLayout('grid')}/><IconButton icon={List} label={t('List view')} active={prefs.layout==='list'} onClick={()=>setLayout('list')}/></div></div>}</div>
        {filtered.length > 0 ? <div key={`${view}-${scope}-${prefs.layout}`} data-slide={viewSlide} className={`video-grid ${prefs.layout==='list'?'video-list':''}${selected.length ? ' selecting' : ''}`}>
          {prefs.layout==='list'&&<div className="video-list-head">{SORT_COLUMNS.map(column => <button key={column.id} type="button" className={`list-sort list-sort-${column.id}`} disabled={!!playlistOrder} aria-sort={!playlistOrder && activeSort.sort===column.id ? (activeSort.dir==='asc'?'ascending':'descending') : 'none'} onClick={()=>toggleSort(column.id)}><span>{t(column.label)}</span>{!playlistOrder && activeSort.sort===column.id ? (activeSort.dir==='asc'?<ArrowUp size={12} aria-hidden="true"/>:<ArrowDown size={12} aria-hidden="true"/>) : null}</button>)}<span className="list-actions" aria-hidden="true"/></div>}
          {filtered.map(item => <VideoCard key={item.id} item={item} layout={prefs.layout} renaming={renamingId === item.id} selected={selected.includes(item.id)} playing={item.id === activeId} folderName={!scope ? folderOf.get(item.id) || '' : ''} folders={folders} language={prefs.language} actions={cardActions}/>)}</div> : <div className={`no-results${ready && items.length===0 && !query && view==='all' && !scope ? ' empty-library' : ''}`}>{!ready ? <span className="sr-only">{t('Loading…')}</span> : items.length===0 && !query && view==='all' && !scope ? <><h2 className="sr-only">{t('No videos')}</h2><div className="empty-actions"><button type="button" className="primary-button" onClick={() => void pickFiles()}><Upload size={16} aria-hidden="true"/>{t('Choose videos')}</button><button type="button" className="secondary-button" onClick={() => void pickFolder()}><FolderOpen size={16} aria-hidden="true"/>{t('Choose a folder')}</button></div></> : <><Search size={30} aria-hidden="true"/><h2>{query ? t('No videos found') : view==='continue' ? t('Nothing to continue') : scope?t('Empty collection'):t('No favorites')}</h2>{scope && !query && <p className="empty-hint">{currentCollection?.kind === 'playlist' ? t('Drag videos onto this playlist in the sidebar.') : t('Drag videos onto this folder in the sidebar.')}</p>}<button className="secondary-button" onClick={query ? ()=>setQuery('') : clearFilters}>{query ? t('Reset search') : t('Show all videos')}</button></>}</div>}
      </section>}
    </main>

    <div className="drop-overlay" data-active={dragging ? '' : undefined} aria-hidden={!dragging}><Upload size={36} aria-hidden="true"/><span>{t('Drop to watch')}</span></div>
    {toast && <div className="toast" role="status" aria-live="polite"><span>{toast.text}</span>{toast.action && <button type="button" className="toast-action" onClick={() => { toast.action?.run(); setToast(null); }}>{toast.action.label}</button>}<button aria-label={t('Dismiss notification')} onClick={() => setToast(null)}><X size={16} aria-hidden="true"/></button></div>}
    {modal === 'settings' && <Modal title={t('Settings')} onClose={() => setModal(null)}>
      <section className="settings-section" aria-label={t('Display')}><h3>{t('Display')}</h3><div className="settings-group">
      <label className="setting-row"><span>{t('Language')}{getLanguage() === 'ja' ? null : <small lang="ja">言語</small>}</span><select aria-label={t('Language')} value={prefs.language} onChange={e=>setPrefs({...prefs,language:e.target.value as Preferences['language']})}>{LANGUAGES.map(option => <option key={option.value} value={option.value} lang={option.value}>{option.label}</option>)}</select></label>
      <label className="setting-row"><span>{t('Appearance')}</span><select aria-label={t('Appearance')} value={prefs.theme} onChange={e=>setPrefs({...prefs,theme:e.target.value as Preferences['theme']})}><option value="system">{t('System')}</option><option value="light">{t('Light')}</option><option value="dark">{t('Dark')}</option></select></label>
      <label className="setting-row"><span>{t('Animations')}</span><input type="checkbox" role="switch" aria-label={t('Animations')} checked={prefs.motion} onChange={e => setPrefs({...prefs,motion:e.target.checked})}/></label>
      <label className="setting-row"><span>{t('Show frames in time')}</span><input type="checkbox" role="switch" aria-label={t('Show frames in time')} checked={prefs.timecode} onChange={e => setPrefs({...prefs,timecode:e.target.checked})}/></label>
      </div></section><section className="settings-section" aria-label={t('Playback')}><h3>{t('Playback')}</h3><div className="settings-group">
      <label className="setting-row"><span>{t('Resume playback')}</span><input type="checkbox" role="switch" aria-label={t('Resume playback')} checked={prefs.resume} onChange={e => setPrefs({...prefs,resume:e.target.checked})}/></label>
      <label className="setting-row"><span>{t('Autoplay')}</span><input type="checkbox" role="switch" aria-label={t('Autoplay')} checked={prefs.autoplay} onChange={e => setPrefs({...prefs,autoplay:e.target.checked})}/></label>
      <label className="setting-row"><span>{t('Autoplay next')}</span><input type="checkbox" role="switch" aria-label={t('Autoplay next')} checked={prefs.autoAdvance} onChange={e=>setPrefs({...prefs,autoAdvance:e.target.checked})}/></label>
      <label className="setting-row"><span>{t('Repeat')}</span><select aria-label={t('Repeat')} value={prefs.repeat} onChange={e=>setPrefs({...prefs,repeat:e.target.value as Preferences['repeat']})}><option value="off">{t('Off')}</option><option value="one">{t('Repeat one')}</option><option value="all">{t('Repeat all')}</option></select></label>
      {window.videe && <>
        <label className="setting-row"><span>{t('Smooth playback')}<small>{t('Converts unusual codecs, interlaced and stuttering videos on the fly.')}</small></span><select aria-label={t('Smooth playback')} value={prefs.smooth} onChange={e=>setPrefs({...prefs,smooth:e.target.value as Preferences['smooth']})}><option value="auto">{t('Automatic')}</option><option value="off">{t('Original only')}</option></select></label>
        <label className="setting-row"><span>{t('Hardware acceleration')}<small>{t('Use the GPU to decode and convert video.')}</small></span><input type="checkbox" role="switch" aria-label={t('Hardware acceleration')} checked={prefs.hardware} onChange={e => setPrefs({...prefs,hardware:e.target.checked})}/></label>
        <div className="setting-row"><span>{t('Playback copies')}<small>{cacheBytes === null ? t('Checking…') : cacheBytes ? t('{size} used', { size: sizeLabel(cacheBytes) }) : t('None')}</small></span><button className="secondary-button" disabled={!cacheBytes} onClick={() => void window.videe?.clearCache().then(result => { setCacheBytes(0); notify(t('Freed {size}.', { size: sizeLabel(result.freed) })); }).catch(() => notify(t('Could not clear playback copies.')))}>{t('Clear')}</button></div>
      </>}
      </div></section>
      {window.videe && <section className="settings-section" aria-label={t('Video diagnostics')}><h3>{t('Video diagnostics')}</h3><div className="settings-group"><div className="setting-row"><span>{t('Video decoding')}<small>{gpuStatus ? gpuStatusLabel(gpuStatus.videoDecode) : t('Checking graphics support…')}</small></span><button className="secondary-button" disabled={gpuLoading} onClick={() => void refreshGpuStatus()}>{gpuLoading ? t('Checking…') : t('Refresh')}</button></div>{gpuStatus && <div className="diagnostic-details"><span>{t('GPU compositing: {status}', { status: gpuStatusLabel(gpuStatus.gpuCompositing) })}</span><span>{t('Rasterization: {status}', { status: gpuStatusLabel(gpuStatus.rasterization) })}</span>{gpuStatus.encoder && <span>{t('Conversion engine: {name}', { name: ENCODER_NAMES[gpuStatus.encoder] || gpuStatus.encoder })}</span>}</div>}</div>{window.videe.platform === 'win32' && <p className="setting-note">{t('If video decoding falls back to software, update the graphics driver or select the high-performance GPU in Windows.')}</p>}</section>}
      <SecuritySettings/>
      <section className="settings-section" aria-label={t('About')}><h3>{t('About')}</h3><div className="settings-group">
        <div className="setting-row app-about"><img src="./icon.png" width="40" height="40" alt=""/><div><strong translate="no">Videe</strong><span>{t('Version {version}', { version: appPackage.version })}</span></div></div>
        <button type="button" className="setting-row setting-link" onClick={() => setModal('guide')}><span><span className="setting-link-label"><BookOpen size={16} aria-hidden="true"/>{t('Quick guide')}</span><small>{currentEdition() === 'mac' ? t('Illustrated steps for Mac · ⌘?') : currentEdition() === 'ios' ? t('Illustrated steps for iPhone and iPad') : t('Illustrated steps for Windows · F1')}</small></span><ChevronRight size={16} aria-hidden="true"/></button>
        <button type="button" className="setting-row setting-link" onClick={startTour}><span><span className="setting-link-label"><Sparkles size={16} aria-hidden="true"/>{t('Take the tour')}</span><small>{t('Key settings and where things are')}</small></span><ChevronRight size={16} aria-hidden="true"/></button>
        {!nativeShell && <a className="setting-row setting-link" href={siteHref}><span>{t('Get the app')}</span><ChevronRight size={16} aria-hidden="true"/></a>}
        <details className="setting-disclosure help-details"><summary><span>{t('Shortcuts')}</span><ChevronRight size={16} aria-hidden="true"/></summary><div className="shortcuts">{([['Play / pause',['space','K']],['Seek',['left','right','J','L']],['Back / forward 1 minute',['⇧','left','right']],['Volume',['up','down']],['Jump',['0–9']],['Start / end',['Home','End']],['Speed',['[',']']],['Frame',[',','.']],['Previous / next video',['P','N']],['Rotate video',['R']],['Full screen',['F']],['Mute',['M']],['Subtitles',['C']],['Save frame',['⇧','S']],['Editor',['E']],['Mark in / out',['I','O']],['Split',['S']],['Undo',['⌘/Ctrl','Z']],['Rename',['F2']],['Search',['⌘/Ctrl','F']],['Select all',['⌘/Ctrl','A']],['Back to library',['esc']]] as const).map(([label,keys]) => <div key={label}><span>{t(label)}</span><span className="shortcut-keys"><ShortcutKeys keys={[...keys]}/></span></div>)}</div></details>
      </div></section>
    </Modal>}
    {modal === 'guide' && <QuickGuide version={appPackage.version} onClose={() => setModal(null)} onStartTour={startTour}/>}
    {tourOpen && <ProductTour prefs={prefs} setPrefs={setPrefs} desktop={!!window.videe} onOpenGuide={() => { closeTour(); setModal('guide'); }} onClose={closeTour}/>}
    {modal === 'export' && active && <ExportDialog native={!!active.native && !!window.videe?.exportVideo} appHref={nativeShell ? undefined : siteHref} duration={duration} segments={segments} sourceHeight={analysis?.info.video?.height || 0} rotation={quarterTurn(active.rotation)} onClose={() => setModal(null)} onExport={options => void runExport(options)}/>}
    {modal === 'playback' && active && <Modal title={t('Playback details')} onClose={() => setModal(null)}>
      <p className="delete-filename">{active.name}</p>
      {analysis ? <>
        <dl className="info-list">
          <div><dt>{t('Playback')}</dt><dd>{engine === 'mpv' ? t('Direct') : engine === 'live' ? `${t('Smooth playback')} · ${ENCODER_NAMES[gpuStatus?.encoder || ''] || t('live conversion')}` : analysis.converted === 'optimized' ? t('Playback copy') : analysis.converted === 'edited' ? t('Edited copy') : t('Direct')}</dd></div>
          <div><dt>{t('Format')}</dt><dd>{codecLabel(analysis.info) || '—'}</dd></div>
          {analysis.info.video && <div><dt>{t('Video')}</dt><dd>{codecName(analysis.info.video.codec)}{analysis.info.video.profile ? ` (${analysis.info.video.profile})` : ''} · {analysis.info.video.width}×{analysis.info.video.height} · {analysis.info.video.pixFmt || '—'}</dd></div>}
          {analysis.info.audio[0] && <div><dt>{t('Audio')}</dt><dd>{codecName(analysis.info.audio[0].codec)} · {analysis.info.audio[0].channels || '—'}{analysis.info.audio[0].sampleRate ? ` · ${analysis.info.audio[0].sampleRate / 1000} kHz` : ''}</dd></div>}
          {analysis.info.bitrate > 0 && <div><dt>{t('Bitrate')}</dt><dd>{(analysis.info.bitrate / 1e6).toFixed(1)} Mb/s</dd></div>}
          {frameStats && <div><dt>{t('Dropped frames')}</dt><dd>{t('{dropped} of {total}', { dropped: frameStats.dropped, total: frameStats.total })}{frameStats.total ? ` (${(frameStats.dropped / frameStats.total * 100).toFixed(1)}%)` : ''}</dd></div>}
          {gpuStatus && <div><dt>{t('GPU decoding')}</dt><dd>{gpuStatusLabel(gpuStatus.videoDecode)}</dd></div>}
        </dl>
        {analysis.plan.reasons.length > 0 && <ul className="plan-reasons">{analysis.plan.reasons.map(reason => <li key={reason}>{t(reason)}</li>)}</ul>}
        <div className="playback-actions">
          {engine === 'direct' && !analysis.converted && <button type="button" className="secondary-button" onClick={() => { setModal(null); void switchEngine('live', t('Smooth playback on')); }}><Zap size={15} aria-hidden="true"/>{t('Use smooth playback')}</button>}
          {engine === 'live' && <button type="button" className="secondary-button" onClick={() => { setModal(null); void switchEngine('direct', t('Playing original')); }}>{t('Play original')}</button>}
          {!analysis.converted && analysis.plan.mode !== 'remux' && <button type="button" className="secondary-button" disabled={conversion !== null} onClick={() => { setModal(null); void convert(); }}>{t('Create playback copy')}</button>}
          {analysis.converted === 'optimized' && <button type="button" className="secondary-button" onClick={() => { setModal(null); void removePlaybackCopy(); }}>{t('Remove playback copy')}</button>}
        </div>
      </> : active.native ? <p className="subtle-text">{t('Reading file details…')}</p> : <>
        <dl className="info-list">
          <div><dt>{t('Resolution')}</dt><dd>{videoRef.current?.videoWidth ? `${videoRef.current.videoWidth}×${videoRef.current.videoHeight}` : '—'}</dd></div>
          <div><dt>{t('Duration')}</dt><dd>{duration > 0 ? timeLabel(duration) : '—'}</dd></div>
          <div><dt>{t('Speed')}</dt><dd>{prefs.speed}×</dd></div>
          <div><dt>{t('File size')}</dt><dd>{active.size ? sizeLabel(active.size) : '—'}</dd></div>
          <div><dt>{t('Playback')}</dt><dd>{t('Direct')}</dd></div>
        </dl>
        <p className="subtle-text playback-note">{t('Codec, bitrate and dropped-frame details are available in the Videe desktop app.')}</p>
      </>}
    </Modal>}
    {modal === 'subtitles' && <Modal title={t('Subtitles')} onClose={() => setModal(null)}>
      {(subtitle || embeddedTracks.length > 0) && <label className="setting-row"><span>{t('Show subtitles')}</span><input type="checkbox" role="switch" checked={captions} onChange={e => setCaptions(e.target.checked)}/></label>}
      {embeddedTracks.length > 0 && <div className="subtitle-tracks" role="group" aria-label={t('Embedded subtitles')}>{embeddedTracks.map(track => <button key={track.index} type="button" className="secondary-button" aria-pressed={subtitle?.name===track.label} onClick={() => { if (activeId) void applyEmbedded(activeId, track.index, track.label, openSequence.current); }}>{t(track.label)}</button>)}</div>}
      {subtitle?.name && <p className="subtitle-filename">{t(subtitle.name)}</p>}
      <button className="secondary-button subtitle-import" onClick={() => subtitleRef.current?.click()}><FolderOpen size={17}/>{subtitle?.url ? t('Replace subtitles') : t('Open subtitles')}</button>
      {!subtitle && !embeddedTracks.length && <p className="subtle-text">{t('No embedded subtitles. Open a .srt or .vtt file.')}</p>}
    </Modal>}
    {creating && <Modal title={creating === 'folder' ? t('New folder') : t('New playlist')} onClose={() => setCreating(null)}>
      <form className="create-form" onSubmit={e => { e.preventDefault(); createCollection(creating, newName); }}>
        <label>{creating === 'folder' ? t('Folder name') : t('Playlist name')}<input autoFocus value={newName} maxLength={80} onChange={e => setNewName(e.target.value)}/></label>
        {selected.length > 0 && <p className="subtle-text">{t(selected.length === 1 ? 'The selected video will be added.' : 'The {n} selected videos will be added.', { n: selected.length })}</p>}
        <div className="modal-actions"><button type="button" className="secondary-button" onClick={() => setCreating(null)}>{t('Cancel')}</button><button type="submit" className="primary-button" disabled={!newName.trim()}>{t('Create')}</button></div>
      </form>
    </Modal>}
    {info && (() => {
      const progress = info.position > 0 && info.duration > 0 && info.position < info.duration - 2 ? `${timeLabel(info.position)} / ${timeLabel(info.duration)} · ${t('{time} left', { time: timeLabel(info.duration - info.position) })}` : info.lastPlayed > 0 ? t('Watched') : t('Not started');
      const date = (time: number) => new Intl.DateTimeFormat(locale(), { dateStyle: 'medium' }).format(time);
      const rows: [string, string][] = [
        ['Duration', info.duration ? timeLabel(info.duration) : '—'],
        ['Size', sizeLabel(info.size)],
        ['Format', extension(info.originalName || info.name) || '—'],
        ['Progress', progress],
        ['Last played', info.lastPlayed ? date(info.lastPlayed) : '—'],
        ['Added', date(info.added)],
        ...(folderOf.get(info.id) ? [['Folder', folderOf.get(info.id)!] as [string, string]] : []),
        ['Favorite', info.favorite ? t('Yes') : t('No')],
        ['Location', info.native ? t('File on this computer') : t('Library')],
      ];
      const heroResumable = info.position > 0 && info.duration > 0 && info.position < info.duration - 2;
      return <Modal title={t('Video info')} onClose={()=>{setInfoId(null);setInfoRenaming(false);}}>
        {info.thumbnail && <div className="info-hero"><img className="info-hero-backdrop" src={info.thumbnail} alt=""/><img src={info.thumbnail} alt=""/>
          {info.duration > 0 && <span className="info-hero-time">{timeLabel(info.duration)}</span>}
          {heroResumable && <span className="info-hero-progress" style={{width:`${Math.min(100, info.position / info.duration * 100)}%`}}/>}
          <button type="button" className="info-hero-play" tabIndex={-1} aria-hidden="true" onClick={() => { setInfoId(null); cardActions.current.open(info, heroResumable); }}><span><Play size={24} fill="currentColor"/></span></button>
        </div>}
        {infoRenaming ? <InlineName className="info-name-input" value={info.name} keepExtension label={t('Rename video')} returnFocus={() => document.querySelector<HTMLElement>('.info-name')} onCommit={name => { setInfoRenaming(false); renameItem(info.id, name); }} onCancel={() => setInfoRenaming(false)}/> : <button type="button" className="info-name" title={t('Rename video')} onClick={() => setInfoRenaming(true)}><span>{info.name}</span><Pencil size={14} aria-hidden="true"/></button>}
        <dl className="info-list video-info-list">{rows.map(([label, value]) => <div key={label}><dt>{t(label)}</dt><dd title={value}>{value}</dd></div>)}</dl>
        <div className="info-actions">
          {(() => { const resumable = info.position > 0 && info.duration > 0 && info.position < info.duration - 2; return <button type="button" className="secondary-button" aria-label={resumable ? t('Resume {name}', {name: info.name}) : t('Play {name}', {name: info.name})} onClick={() => { setInfoId(null); cardActions.current.open(info, resumable); }}><Play size={15} aria-hidden="true"/>{resumable ? t('Resume') : t('Play')}</button>; })()}
          <button type="button" className="secondary-button" aria-pressed={info.favorite} onClick={() => cardActions.current.favorite(info.id)}><Heart size={15} fill={info.favorite ? 'currentColor' : 'none'} aria-hidden="true"/>{info.favorite ? t('Unfavorite') : t('Add to favorites')}</button>
          {info.native && window.videe?.revealVideo && <button type="button" className="secondary-button" onClick={() => void window.videe?.revealVideo(info.id)}><FolderOpen size={15} aria-hidden="true"/>{t('Show in folder')}</button>}
          <button type="button" className="secondary-button" aria-label={t('Reset watch history')} disabled={!info.position && !info.lastPlayed} onClick={() => cardActions.current.reset(info.id)}><RotateCcw size={15} aria-hidden="true"/>{t('Reset')}</button>
          {folders.length > 0 && <label className="info-move"><Folder size={15} aria-hidden="true"/><span className="sr-only">{t('Move to')}</span><select aria-label={t('Move to folder')} value={folders.find(folder => folder.ids.includes(info.id))?.id || ''} onChange={e => cardActions.current.move([info.id], e.target.value)}><option value="">{t('No folder')}</option>{folders.map(folder => <option key={folder.id} value={folder.id}>{folder.name}</option>)}</select></label>}
          <button type="button" className="secondary-button collection-delete-action" onClick={() => { setInfoId(null); cardActions.current.remove(info.id); }}><Trash2 size={15} aria-hidden="true"/>{t('Remove from library')}</button>
        </div>
      </Modal>;
    })()}
    {deleteIds && deleteIds.length > 0 && <Modal title={t('Remove from library')} onClose={() => setDeleteIds(null)}><p className="delete-filename">{deleteIds.length === 1 ? (items.find(item => item.id === deleteIds[0])?.name || t('This video')) : t('{n} videos', { n: deleteIds.length })}</p><p className="subtle-text">{deleteIds.length === 1 ? t('The original file stays.') : t('Original files stay.')}</p><div className="modal-actions"><button className="secondary-button" onClick={() => setDeleteIds(null)}>{t('Cancel')}</button><button className="danger-button" onClick={() => void confirmDelete()}>{t('Remove')}</button></div></Modal>}
  </div>;
}
