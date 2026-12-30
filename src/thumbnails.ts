import {useEffect,useRef,useState} from 'react';
import {readMediaBlob,type MediaItem} from './store';
import {thumbnailBatch} from './thumbnail-queue.mjs';
export const THUMBNAIL_VERSION = 2;
export function needsThumbnail(item: Pick<MediaItem,'thumbnail'|'thumbnailVersion'>) {
  return !item.thumbnail || item.thumbnailVersion !== THUMBNAIL_VERSION;
}
export function needsPreview(item: Pick<MediaItem,'thumbnail'|'thumbnailVersion'|'duration'>) {
  return needsThumbnail(item) || !(item.duration > 0);
}
export function thumbnailSeekTime(duration: number) {
  if (!Number.isFinite(duration) || duration <= 0) return 0;
  return Math.min(1, duration / 10);
}
export function captureFrame(video:HTMLVideoElement):Pick<MediaItem,'thumbnail'|'thumbnailVersion'> {
  if(!video.videoWidth || !video.videoHeight) throw new Error('No decoded video frame');
  const canvas=document.createElement('canvas');
  // Capturing a 4K frame into a large JPEG blocks the renderer and can interrupt
  // playback. Library previews do not need more than a compact display-sized image.
  const scale=Math.min(1,640/Math.max(video.videoWidth,video.videoHeight));
  canvas.width=Math.max(1,Math.round(video.videoWidth*scale));
  canvas.height=Math.max(1,Math.round(video.videoHeight*scale));
  const context=canvas.getContext('2d')!;
  context.imageSmoothingEnabled=true;context.imageSmoothingQuality='high';
  context.drawImage(video,0,0,canvas.width,canvas.height);
  return {thumbnail:canvas.toDataURL('image/jpeg',.82),thumbnailVersion:THUMBNAIL_VERSION};
}
/** Turn an image (a data URL) clockwise by a quarter turn; resolves to a JPEG data URL. */
export function rotateImage(src: string, degrees: number): Promise<string> {
  const turn = ((Math.round(degrees / 90) * 90) % 360 + 360) % 360;
  if (!turn) return Promise.resolve(src);
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => {
      const sideways = turn % 180 !== 0;
      const canvas = document.createElement('canvas');
      canvas.width = sideways ? image.naturalHeight : image.naturalWidth;
      canvas.height = sideways ? image.naturalWidth : image.naturalHeight;
      const context = canvas.getContext('2d')!;
      context.translate(canvas.width / 2, canvas.height / 2); context.rotate(turn * Math.PI / 180);
      context.drawImage(image, -image.naturalWidth / 2, -image.naturalHeight / 2);
      resolve(canvas.toDataURL('image/jpeg', .82));
    };
    image.onerror = () => reject(new Error('Could not read the image'));
    image.src = src;
  });
}
function abortError() {
  return new DOMException('Aborted', 'AbortError');
}
function isAbort(error: unknown) {
  return error instanceof DOMException && error.name === 'AbortError';
}
function whenReady(video: HTMLVideoElement, event: string, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    if (signal.aborted) { reject(abortError()); return; }
    const stop = () => {
      video.removeEventListener(event, ok);
      video.removeEventListener('error', fail);
      signal.removeEventListener('abort', cancel);
    };
    const ok = () => { stop(); resolve(); };
    const fail = () => { stop(); reject(new Error('Unsupported video')); };
    const cancel = () => { stop(); reject(abortError()); };
    video.addEventListener(event, ok, { once: true });
    video.addEventListener('error', fail, { once: true });
    signal.addEventListener('abort', cancel, { once: true });
  });
}
function waitForFrame(video: HTMLVideoElement, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    let tries = 0;
    const stop = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', cancel);
    };
    const cancel = () => { stop(); reject(abortError()); };
    const timer = setTimeout(() => { stop(); reject(new Error('Thumbnail timeout')); }, 20000);
    signal.addEventListener('abort', cancel, { once: true });
    const probe = () => {
      if (signal.aborted) return;
      if (video.videoWidth && video.videoHeight) { stop(); resolve(); return; }
      if (++tries > 24) { stop(); reject(new Error('No decoded video frame')); return; }
      if (video.requestVideoFrameCallback) video.requestVideoFrameCallback(() => probe());
      else requestAnimationFrame(() => requestAnimationFrame(probe));
    };
    probe();
  });
}
async function waitForPaint(video: HTMLVideoElement, signal: AbortSignal) {
  if (video.readyState < 1) await whenReady(video, 'loadedmetadata', signal);
  const time = thumbnailSeekTime(video.duration);
  if (time && Math.abs(video.currentTime - time) >= 0.05) {
    const seeked = whenReady(video, 'seeked', signal);
    video.currentTime = time;
    await seeked;
  } else if (video.readyState < 2) {
    await whenReady(video, 'loadeddata', signal);
  }
  try {
    await video.play();
    video.pause();
  } catch { /* Muted offscreen playback can fail; a seeked frame may still be enough. */ }
  await waitForFrame(video, signal);
}
async function sourceFor(item: MediaItem) {
  if (item.native && window.videe) return { src: await window.videe.getSource(item.id), local: false };
  const blob = item.blob || await readMediaBlob(item.id);
  if (!blob) throw new Error('Missing video data');
  return { src: URL.createObjectURL(blob), local: true };
}
function attachCaptureVideo() {
  const video = document.createElement('video');
  video.muted = true;
  video.defaultMuted = true;
  video.playsInline = true;
  video.preload = 'auto';
  video.tabIndex = -1;
  video.setAttribute('playsinline', '');
  video.setAttribute('aria-hidden', 'true');
  Object.assign(video.style, { position: 'fixed', left: '0', top: '0', width: '2px', height: '2px', opacity: '0', pointerEvents: 'none' });
  document.body.append(video);
  return video;
}
/** Generates missing previews. `skip` is the file the player is using right now. */
export function useThumbnails(items:MediaItem[],paused:boolean,update:(id:string,data:Partial<MediaItem>)=>void,skip=''){
  const itemsRef = useRef(items);
  itemsRef.current = items;
  const attempted = useRef(new Set<string>());
  const running = useRef(new Map<string, AbortController>());
  const [, kick] = useState(0);
  const batchKey = paused ? '' : thumbnailBatch(items, { needs: needsPreview, skip, attempted: attempted.current, nativeFrames: !!window.videe?.thumbnail }).map(item => item.id).join('\n');
  // Jobs that left the batch (playback started, file removed) are cancelled; jobs still in it keep running.
  useEffect(() => {
    const wanted = new Set(batchKey ? batchKey.split('\n') : []);
    for (const [id, abort] of running.current) if (!wanted.has(id)) { abort.abort(); running.current.delete(id); }
    for (const id of wanted) {
      if (running.current.has(id)) continue;
      const item = itemsRef.current.find(entry => entry.id === id);
      if (!item) continue;
      const abort = new AbortController();
      running.current.set(id, abort);
      void generate(item, abort.signal, update).then(ok => {
        if (running.current.get(id) === abort) running.current.delete(id);
        if (!ok && !abort.signal.aborted) attempted.current.add(id);
        if (!abort.signal.aborted) kick(value => value + 1);
      });
    }
  }, [batchKey, update]);
  useEffect(() => () => { for (const abort of running.current.values()) abort.abort(); running.current.clear(); }, []);
}
/** Make one preview. Resolves false when the file can't produce one, so it isn't retried. */
async function generate(item: MediaItem, signal: AbortSignal, update: (id:string,data:Partial<MediaItem>)=>void): Promise<boolean> {
  // The desktop app reads frames with FFmpeg, so every format gets a preview,
  // including codecs the built-in decoder cannot show.
  if (item.native && window.videe?.thumbnail) {
    try {
      const frame = await window.videe.thumbnail(item.id);
      if (signal.aborted) return true;
      if (needsThumbnail(item)) update(item.id, { thumbnail: await rotateImage(frame.thumbnail, item.rotation || 0).catch(() => frame.thumbnail), thumbnailVersion: THUMBNAIL_VERSION, duration: frame.duration || item.duration });
      else if (frame.duration > 0) update(item.id, { duration: frame.duration });
      return true;
    } catch { if (signal.aborted) return true; }
  }
  let local = '';
  const video = attachCaptureVideo();
  try {
    const source = await sourceFor(item);
    if (signal.aborted) { if (source.local) URL.revokeObjectURL(source.src); return true; }
    local = source.local ? source.src : '';
    if (source.src.startsWith('videe:')) video.crossOrigin = 'anonymous';
    video.src = source.src;
    if (video.readyState < 1) await whenReady(video, 'loadedmetadata', signal);
    const duration = Number.isFinite(video.duration) ? video.duration : 0;
    if (signal.aborted) return true;
    if (needsThumbnail(item)) {
      await waitForPaint(video, signal);
      if (signal.aborted) return true;
      const frame = captureFrame(video);
      if (item.rotation && frame.thumbnail) frame.thumbnail = await rotateImage(frame.thumbnail, item.rotation).catch(() => frame.thumbnail);
      if (signal.aborted) return true;
      update(item.id, {...frame, duration});
    } else if (duration > 0) {
      update(item.id, { duration });
    }
    return true;
  } catch (error) {
    return signal.aborted || isAbort(error);
  } finally {
    video.removeAttribute('src');
    video.load();
    video.remove();
    if (local) URL.revokeObjectURL(local);
  }
}
