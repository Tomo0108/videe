const { app, BrowserWindow, Menu, ipcMain, dialog, protocol, shell } = require('electron');
const i18n = require('./i18n.cjs');
const { basename, dirname, extname, isAbsolute, join } = require('node:path');
const { existsSync, readFileSync } = require('node:fs');
const { PassThrough, Readable } = require('node:stream');
const { mediaResponse } = require('./media-response.cjs');
const { MpvEngine } = require('./mpv.cjs');
const { collectVideoPaths, folderGroupName, openablePaths } = require('./folder.cjs');
const { missingVideoIds } = require('./missing.cjs');
const fs = require('node:fs/promises');
const { randomUUID } = require('node:crypto');
const { spawn } = require('node:child_process');
protocol.registerSchemesAsPrivileged([{ scheme: 'videe', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true } }]);
if (!app.isPackaged && process.env.VIDEE_TEST_USER_DATA) app.setPath('userData', process.env.VIDEE_TEST_USER_DATA);
// One Videe at a time: opening a file from Finder/Explorer while Videe runs hands it to the open window.
const primaryInstance = app.requestSingleInstanceLock();
// Windows: give the window the same AppUserModelID as the Start menu shortcut (build.appId),
// so the running app and a taskbar pin are one button and the pin points at the shortcut.
if (process.platform === 'win32') app.setAppUserModelId('app.videe.player');
if (!primaryInstance) app.quit();
let win, registry = {}, processJob, registryFile, cacheDir, liveJob;
let writeQueue = Promise.resolve();
// Embedded mpv (Windows): started on first use, one per window.
let mpv, mpvStarting;
const mpvEnabled = () => process.env.VIDEE_MPV !== '0' && MpvEngine.available();
function sendMpv(event) { if (win && !win.isDestroyed()) win.webContents.send('mpv-event', event); }
function mpvEngine() {
  if (mpv) return Promise.resolve(mpv);
  return (mpvStarting ||= (async () => {
    const engine = new MpvEngine(win, sendMpv);
    engine.onExit = () => { if (mpv === engine) mpv = undefined; };
    try { await engine.start(); } catch (error) { engine.destroy(); throw error; } finally { mpvStarting = undefined; }
    mpv = engine;
    return engine;
  })());
}
function stopMpv() { if (mpv) { mpv.destroy(); mpv = undefined; } }
let mediaModule;
const media = () => (mediaModule ||= import('../src/media.mjs'));
// Writes are coalesced: changes made while a write is waiting to start ride along with it,
// so analyzing a large folder writes the registry a handful of times instead of once per file.
let pendingWrite;
function persist() {
  if (pendingWrite) return pendingWrite;
  pendingWrite = writeQueue = writeQueue.catch(() => {}).then(async () => {
    pendingWrite = undefined;
    const tmp = registryFile + '.tmp'; await fs.writeFile(tmp, JSON.stringify(registry)); await fs.rename(tmp, registryFile);
  });
  return pendingWrite;
}
function ffmpegBinary() { return require('ffmpeg-static').replace('app.asar', 'app.asar.unpacked'); }
function ffmpegProbe(input) {
  return new Promise(resolve => {
    const child = spawn(ffmpegBinary(), ['-hide_banner', '-i', input], { windowsHide: true });
    let stderr = '';
    const timer = setTimeout(() => child.kill('SIGTERM'), 8000);
    child.stderr.on('data', data => { stderr = (stderr + data).slice(-20000); });
    child.on('error', () => { clearTimeout(timer); resolve(''); });
    child.on('close', () => { clearTimeout(timer); resolve(stderr); });
  });
}
function sendProgress(payload) { if (win && !win.isDestroyed()) win.webContents.send('conversion-progress', payload); }
/** Run one ffmpeg job as the active (cancellable) task. Progress reports seconds of output written. */
function runFfmpeg(id, args, { offset = 0, total = 0 } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(ffmpegBinary(), ['-hide_banner', '-nostdin', '-y', ...args.slice(0, -1), '-progress', 'pipe:1', args[args.length - 1]], { windowsHide: true });
    const job = processJob?.id === id ? processJob : { id, cancelled: false };
    job.child = child; processJob = job;
    let stderr = '';
    child.stderr.on('data', data => { stderr = (stderr + data).slice(-3000); });
    child.stdout.on('data', data => { const match = String(data).match(/out_time_us=(\d+)/); if (match) sendProgress({ id, seconds: offset + Number(match[1]) / 1e6, total }); });
    child.on('error', () => reject(new Error('Could not start the conversion engine.')));
    child.on('close', code => {
      if (job.cancelled) return reject(new Error('Cancelled.'));
      if (code !== 0) return reject(Object.assign(new Error('Conversion failed. Damaged or encrypted files cannot be processed.'), { detail: stderr }));
      resolve();
    });
  });
}
async function withJob(id, task) {
  if (processJob) throw new Error('Another video task is running.');
  processJob = { id, cancelled: false };
  try { return await task(); } finally { processJob = undefined; }
}
/** Write a cached MP4 for `id` that playback uses instead of the original. */
async function runEncode(id, args, kind = 'optimized', total = 0) {
  const output = join(cacheDir, `${id}.mp4`);
  const temp = join(cacheDir, `${id}.partial.mp4`);
  try { await runFfmpeg(id, [...args, '-movflags', '+faststart', temp], { total }); }
  catch (error) { await fs.rm(temp, { force: true }).catch(() => {}); throw error; }
  try {
    await fs.rename(temp, output); registry[id].converted = output; registry[id].convertedKind = kind; delete registry[id].probe; await persist();
    const stat = await fs.stat(output);
    return { src: `videe://media/${id}?converted=${Date.now()}`, size: stat.size };
  } catch { throw new Error('Could not save the converted video. Check available storage.'); }
}

// Hardware encoders are probed once with a tiny clip; the first one that works is used.
let encoderPromise;
function testEncoder(encoder) {
  return new Promise(resolve => {
    const child = spawn(ffmpegBinary(), ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=black:s=320x240:r=30:d=0.4', '-c:v', encoder, '-f', 'null', '-'], { windowsHide: true });
    const timer = setTimeout(() => child.kill('SIGKILL'), 8000);
    child.on('error', () => { clearTimeout(timer); resolve(false); });
    child.on('close', code => { clearTimeout(timer); resolve(code === 0); });
  });
}
let hevcEncoderPromise;
async function firstWorkingEncoder(candidates) {
  for (const encoder of candidates) if (await testEncoder(encoder)) return encoder;
  return '';
}
function hardwareEncoder(codec = 'h264') {
  if (codec === 'hevc') return (hevcEncoderPromise ||= firstWorkingEncoder(process.platform === 'darwin' ? ['hevc_videotoolbox'] : process.platform === 'win32' ? ['hevc_nvenc', 'hevc_qsv', 'hevc_amf'] : []));
  return (encoderPromise ||= firstWorkingEncoder(process.platform === 'darwin' ? ['h264_videotoolbox'] : process.platform === 'win32' ? ['h264_nvenc', 'h264_qsv', 'h264_amf'] : []));
}
async function probeKey(input) {
  const stat = await fs.stat(input);
  return { key: `${input}|${stat.size}|${stat.mtimeMs}`, size: stat.size };
}
// One probe per file at a time: a preview read waits for a probe that is already running.
// Opening a video never waits on a preview read (which also decodes a frame); it probes on its own.
const analyzing = new Map();
/** `read` optionally replaces the plain probe with an ffmpeg run that also does other work and returns its stderr. */
function analyze(id, read) {
  const running = analyzing.get(id);
  if (running) return running;
  if (read) return analyzeNow(id, read);
  const job = analyzeNow(id).finally(() => { if (analyzing.get(id) === job) analyzing.delete(id); });
  analyzing.set(id, job);
  return job;
}
async function analyzeNow(id, read = ffmpegProbe) {
  const entry = registry[id];
  if (!entry) throw new Error('Video not found.');
  const input = entry.converted || entry.path;
  const { key, size } = await probeKey(input);
  if (entry.probe?.key === key) return entry.probe.value;
  const { parseMediaInfo, playbackPlan, parseSubtitleStreams, inputSection } = await media();
  const text = inputSection(await read(input));
  const info = parseMediaInfo(text);
  // The original's subtitle list comes from the same probe, so opening a video doesn't run ffmpeg again for it.
  if (input === entry.path) entry.subs = { key, tracks: parseSubtitleStreams(text) };
  const known = !!(info.video || info.audio.length);
  const plan = known ? playbackPlan(info, { platform: process.platform }) : { mode: 'direct', reasons: [], audio: 'copy', deinterlace: false };
  const value = { info, plan, known, converted: entry.converted ? (entry.convertedKind || 'optimized') : '', size };
  entry.probe = { key, value };
  await persist();
  return value;
}

// Live playback: ffmpeg transcodes from any position straight into the player as fragmented MP4.
// Only the most recent stream handed to the renderer may run. Requests for older streams
// (players that were replaced while seeking, or Chromium retrying a broken stream with a
// byte range) are refused so they can't kill the stream that is playing now.
let liveToken = '', liveCounter = 0;
function stopLive() { if (liveJob) { liveJob.stopped = true; liveJob.child?.kill('SIGKILL'); liveJob = undefined; } }
/** Time of the keyframe a stream-copy from `start` begins at, or NaN when it can't be told. */
async function keyframeBefore(input, start) {
  const { keyframeProbeArgs, parseKeyframeProbe } = await media();
  return new Promise(resolve => {
    const child = spawn(ffmpegBinary(), keyframeProbeArgs(input, start), { windowsHide: true });
    let text = '';
    const timer = setTimeout(() => child.kill('SIGKILL'), 5000);
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', chunk => { text += chunk; });
    child.stderr.resume();
    child.on('error', () => { clearTimeout(timer); resolve(NaN); });
    child.on('close', () => { clearTimeout(timer); resolve(parseKeyframeProbe(text)); });
  });
}
async function liveResponse(request, id, start, hardware, token) {
  const entry = registry[id];
  if (!entry) return new Response('Not found', { status: 404 });
  const range = /^bytes=(\d+)-/.exec(request.headers.get('range') || '');
  if (token !== liveToken || (range && Number(range[1]) > 0)) return new Response('Stream replaced', { status: 410 });
  const input = entry.path;
  await fs.access(input);
  const { liveArgs, liveCopyArgs } = await media();
  const { value } = entry.probe || {};
  const info = value?.info || (await analyze(id)).info;
  const copy = new URL(request.url).searchParams.get('copy') === '1';
  const encoder = copy ? 'copy' : hardware ? (await hardwareEncoder()) || 'libx264' : 'libx264';
  // A newer seek may have arrived while the file was being checked.
  if (token !== liveToken || request.signal.aborted) return new Response('Stream replaced', { status: 410 });
  stopLive();
  const out = new PassThrough({ highWaterMark: 1 << 20 });
  const job = { id, token, stopped: false, child: undefined };
  liveJob = job;
  const run = encoder => {
    let sent = false;
    const child = spawn(ffmpegBinary(), encoder === 'copy' ? liveCopyArgs(input, start, info) : liveArgs(input, start, info, encoder), { windowsHide: true });
    job.child = child;
    child.stdout.on('data', chunk => { sent = true; if (!out.write(chunk)) { child.stdout.pause(); out.once('drain', () => child.stdout.resume()); } });
    child.stderr.resume();
    child.on('error', () => out.destroy(new Error('Could not start the playback engine.')));
    child.on('close', code => {
      if (job.stopped) { out.destroy(); return; }
      if (code !== 0 && !sent && encoder !== 'libx264' && encoder !== 'copy') { encoderPromise = Promise.resolve(''); run('libx264'); return; }
      out.end();
    });
  };
  run(encoder);
  const stop = () => { job.stopped = true; job.child?.kill('SIGKILL'); if (liveJob === job) liveJob = undefined; };
  request.signal.addEventListener('abort', stop, { once: true });
  out.on('close', () => request.signal.removeEventListener('abort', stop));
  return new Response(Readable.toWeb(out), { status: 200, headers: { 'Content-Type': 'video/mp4', 'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': '*' } });
}
function frameArgs(input, time, filter, codec) {
  return ['-hide_banner', '-nostdin', '-loglevel', 'error', ...(time > 0 ? ['-ss', Number(time).toFixed(3)] : []), '-i', input, '-map', '0:V:0?', '-frames:v', '1', ...(filter ? ['-vf', filter] : []), '-f', 'image2pipe', '-c:v', codec, ...(codec === 'mjpeg' ? ['-q:v', '5'] : []), 'pipe:1'];
}
/** Read one frame. With `withInfo`, ffmpeg also reports the file's streams so no separate probe is needed. */
function grabFrame(input, time, filter, codec = 'mjpeg', withInfo = false) {
  return new Promise((resolve, reject) => {
    const args = frameArgs(input, time, filter, codec);
    if (withInfo) args.splice(args.indexOf('-loglevel'), 2);
    const child = spawn(ffmpegBinary(), args, { windowsHide: true });
    const chunks = [];
    let stderr = '';
    const timer = setTimeout(() => child.kill('SIGKILL'), 15000);
    child.stdout.on('data', chunk => chunks.push(chunk));
    if (withInfo) child.stderr.on('data', data => { if (stderr.length < 200000) stderr += data; }); else child.stderr.resume();
    child.on('error', () => { clearTimeout(timer); reject(new Error('Could not read a frame.')); });
    child.on('close', code => {
      clearTimeout(timer);
      const data = Buffer.concat(chunks);
      if (withInfo) resolve({ data: code === 0 ? data : Buffer.alloc(0), stderr });
      else if (code === 0 && data.length) resolve(data); else reject(new Error('Could not read a frame.'));
    });
  });
}
/** Text subtitle tracks of the original file, from the cached probe when the file is unchanged. */
async function subtitleTracks(entry) {
  const input = entry.path;
  const { key } = await probeKey(input);
  if (entry.subs?.key === key) return entry.subs.tracks;
  const { parseSubtitleStreams } = await media();
  const tracks = parseSubtitleStreams(await ffmpegProbe(input));
  entry.subs = { key, tracks };
  void persist();
  return tracks;
}
function exportInput(entry) { return entry.converted && entry.convertedKind === 'edited' ? entry.converted : entry.path; }
function register(channel, handler) { ipcMain.handle(channel, async (event, ...args) => { if (!win || event.sender !== win.webContents || event.senderFrame !== win.webContents.mainFrame) throw new Error('Unauthorized'); return handler(...args); }); }
async function importPaths(filePaths) {
  if (!Array.isArray(filePaths) || filePaths.length > 1000 || filePaths.some(file => typeof file !== 'string' || !isAbsolute(file))) throw new Error('Invalid files');
  const collected = [];
  for (const file of filePaths) {
    if (collected.length >= 1000) break;
    let stat;
    try { stat = await fs.stat(file); } catch { continue; }
    if (stat.isDirectory()) collected.push(...await collectVideoPaths(file, { maxFiles: 1000 - collected.length }));
    else if (stat.isFile()) collected.push(file);
  }
  // Sizes are read in parallel; a large folder no longer waits on one disk round trip per file.
  const files = collected.slice(0, 1000);
  const stats = new Array(files.length);
  let next = 0;
  const worker = async () => { while (next < files.length) { const index = next++; try { stats[index] = await fs.stat(files[index]); } catch { stats[index] = null; } } };
  await Promise.all(Array.from({ length: Math.min(16, files.length) }, worker));
  const ids = new Map(Object.entries(registry).map(([id, entry]) => [entry.path, id]));
  const records = [];
  const added = Date.now();
  for (const [index, file] of files.entries()) {
    const stat = stats[index];
    if (!stat?.isFile()) continue;
    const id = ids.get(file) || randomUUID(); registry[id] ||= { path: file }; ids.set(file, id);
    records.push({ id, name: basename(file), size: stat.size, native: true, type: '', added, duration: 0, position: 0, favorite: false, lastPlayed: 0 });
  }
  await persist(); return records;
}
let languageFile = '';
/** Mac menu bar in the app language. Windows keeps Electron's hidden default menu and its shortcuts. */
function buildMenu() {
  if (process.platform !== 'darwin') return;
  const send = action => { if (win && !win.isDestroyed()) { showWindow(); win.webContents.send('menu-action', action); } };
  Menu.setApplicationMenu(Menu.buildFromTemplate(i18n.macMenuTemplate(send)));
}
// Windows: keep the title bar and its buttons, but leave out the icon and the app's name, which the
// page's own header already shows. The taskbar keeps both.
function hideCaption(target) {
  if (process.platform !== 'win32') return;
  try {
    const koffi = require('koffi');
    const setAttribute = koffi.load('uxtheme.dll').func('SetWindowThemeAttribute', 'int32', ['intptr_t', 'int', 'void *', 'uint32']);
    const handle = target.getNativeWindowHandle();
    const hwnd = handle.length >= 8 ? handle.readBigInt64LE(0) : BigInt(handle.readInt32LE(0));
    const options = Buffer.alloc(8);
    options.writeUInt32LE(3, 0); // WTNCA_NODRAWCAPTION | WTNCA_NODRAWICON
    options.writeUInt32LE(3, 4); // mask
    setAttribute(hwnd, 1 /* WTA_NONCLIENT */, options, 8);
  } catch (error) { console.warn('Could not hide the title bar caption', error); }
}
function createWindow() {
  win = new BrowserWindow({ ...(process.platform === 'darwin' ? { titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 20, y: 25 } } : {}), width: 1440, height: 940, minWidth: 800, minHeight: 640, title: 'Videe', backgroundColor: '#fafafa', icon: join(__dirname, '../dist/icon.png'), webPreferences: { preload: join(__dirname, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true } });
  hideCaption(win);
  win.setMenuBarVisibility(false);
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', event => event.preventDefault());
  win.webContents.on('did-start-loading', () => { rendererReady = false; });
  win.on('closed', () => { rendererReady = false; stopMpv(); });
  win.webContents.on('did-start-loading', () => { void mpv?.stop(); });
  // VIDEE_LANG=en|ja starts the player in that language (tests and screenshots use it).
  const lang = i18n.normalizeLanguage(process.env.VIDEE_LANG);
  if (process.argv.includes('--dev')) win.loadURL(`http://127.0.0.1:5173${lang ? `?lang=${lang}` : ''}`); else win.loadFile(playerHtml(), lang ? { query: { lang } } : undefined);
}
// Files opened from the OS ("Open with", default app, Dock/taskbar drop) wait here until the player is ready.
let openQueue = [], rendererReady = false;
function showWindow() {
  if (!win || win.isDestroyed()) { createWindow(); return; }
  if (win.isMinimized()) win.restore();
  win.show(); win.focus();
}
async function flushOpenQueue() {
  if (!rendererReady || !win || win.isDestroyed() || !openQueue.length) return;
  const files = openQueue.splice(0);
  try { const records = await importPaths(files); if (records.length) win.webContents.send('open-files', records); } catch { /* Unreadable files are skipped. */ }
}
function queueOpen(args) {
  const files = openablePaths(args);
  if (files.length) openQueue.push(...files);
  if (!app.isReady() || !registryFile) return;
  if (files.length || BrowserWindow.getAllWindows().length === 0) showWindow();
  void flushOpenQueue();
}
// macOS delivers files through open-file, which can fire before the app is ready.
app.on('open-file', (event, file) => { event.preventDefault(); queueOpen([file]); });
app.on('second-instance', (_event, argv) => { queueOpen(argv.slice(1)); showWindow(); });
if (process.platform !== 'darwin') queueOpen(process.argv.slice(1));
function playerHtml() {
  const dist = join(__dirname, '../dist');
  for (const name of ['app.html', 'index.html']) {
    const file = join(dist, name);
    if (!existsSync(file)) continue;
    const html = readFileSync(file, 'utf8');
    if (html.includes('/src/main.tsx') || /assets\/main-/.test(html)) return file;
  }
  return join(dist, 'index.html');
}
const EXPORT_EXTENSIONS = new Set(['mp4', 'mov', 'm4v', 'mkv', 'webm', 'ts', 'm2ts', 'mts', 'avi']);
app.whenReady().then(async () => {
  if (!primaryInstance) return;
  // Keep the runtime Dock icon consistent with the rounded icon embedded in the macOS app bundle.
  if (process.platform === 'darwin') app.dock?.setIcon(join(__dirname, '../dist/icons/icon-rounded.png'));
  registryFile = join(app.getPath('userData'), 'library.json'); cacheDir = join(app.getPath('userData'), 'converted');
  await fs.mkdir(cacheDir, { recursive: true });
  try { registry = JSON.parse(await fs.readFile(registryFile, 'utf8')); } catch { registry = {}; }
  // The language the player last chose, so the Mac menu is right before the player loads.
  languageFile = join(app.getPath('userData'), 'language.json');
  try { i18n.setLanguage(JSON.parse(await fs.readFile(languageFile, 'utf8')).language); } catch { /* First launch: Japanese. */ }
  i18n.setLanguage(process.env.VIDEE_LANG);
  buildMenu();
  protocol.handle('videe', async request => {
    const url = new URL(request.url); const id = url.pathname.slice(1); const entry = registry[id];
    if (url.hostname === 'live' && entry) {
      try { return await liveResponse(request, id, Number(url.searchParams.get('t')) || 0, url.searchParams.get('hw') !== '0', `${id}:${url.searchParams.get('n')}`); } catch { return new Response('File unavailable', { status: 404 }); }
    }
    if (url.hostname !== 'media' || !entry) return new Response('Not found', { status: 404 });
    try { return await mediaResponse(request, entry.converted || entry.path); } catch { return new Response('File unavailable', { status: 404 }); }
  });
  register('get-gpu-status', async () => {
    const status = await app.getGPUFeatureStatus();
    return {
      videoDecode: status.video_decode || 'unknown',
      gpuCompositing: status.gpu_compositing || 'unknown',
      rasterization: status.rasterization || 'unknown',
      encoder: await hardwareEncoder() || 'libx264',
    };
  });
  register('pick-files', async () => {
    const result = await dialog.showOpenDialog(win, { title: i18n.t('Open videos'), properties: ['openFile', 'multiSelections'], filters: [{ name: i18n.t('Videos'), extensions: ['mp4', 'm4v', 'mov', 'qt', 'webm', 'mkv', 'avi', 'divx', 'wmv', 'asf', 'flv', 'f4v', 'mpeg', 'mpg', 'm2ts', 'mts', 'ts', '3gp', '3g2', 'ogv', 'vob', 'mxf', 'dv', 'hevc', 'av1', 'rm', 'rmvb'] }] });
    if (result.canceled) return null;
    return importPaths(result.filePaths);
  });
  register('pick-folder', async () => {
    const result = await dialog.showOpenDialog(win, { title: i18n.t('Open folder'), properties: ['openDirectory'] });
    if (result.canceled || !result.filePaths[0]) return null;
    const dir = result.filePaths[0];
    const records = await importPaths([dir]);
    let name = '';
    try { if ((await fs.stat(dir)).isDirectory()) name = basename(dir); } catch { /* Missing paths are skipped by importPaths. */ }
    const grouped = new Map();
    for (const record of records) {
      const filePath = registry[record.id]?.path;
      const folder = filePath ? folderGroupName(dir, filePath) : name;
      if (!grouped.has(folder)) grouped.set(folder, []);
      grouped.get(folder).push(record.id);
    }
    return { name, records, folders: [...grouped].map(([folder, ids]) => ({ name: folder, ids })) };
  });
  register('import-paths', importPaths);
  register('take-opened-files', async () => { rendererReady = true; const files = openQueue.splice(0); return files.length ? importPaths(files) : []; });
  register('get-source', async id => { const entry = registry[id]; if (!entry) throw new Error('File not found. Please add it again.'); await fs.access(entry.converted || entry.path); return `videe://media/${id}`; });
  register('analyze-video', async id => analyze(id));
  register('live-source', async (id, start, hardware = true, repack = false) => {
    const entry = registry[id];
    if (!entry) throw new Error('File not found. Please add it again.');
    await fs.access(entry.path);
    const at = Math.max(0, Number(start) || 0);
    const n = `${Date.now()}-${++liveCounter}`; liveToken = `${id}:${n}`;
    // Videos whose picture the player can decode (HEVC, H.264, AV1… in MKV and the like) are only
    // repackaged, never re-encoded. The stream then starts at the keyframe before `start`; the page
    // is told where that is (k) and moves on to the exact time itself.
    const plan = entry.probe?.value?.plan;
    if (repack === true && plan?.mode === 'remux' && entry.probe.value.info?.video && !entry.converted) {
      const keyframe = at > 0 ? await keyframeBefore(entry.path, at) : 0;
      if (Number.isFinite(keyframe) && keyframe <= at + 0.001) {
        const k = Math.max(0, keyframe);
        return `videe://live/${id}?t=${at.toFixed(3)}&copy=1&k=${k.toFixed(3)}&n=${n}`;
      }
    }
    return `videe://live/${id}?t=${at.toFixed(3)}&hw=${hardware ? 1 : 0}&n=${n}`;
  });
  register('stop-live', () => { liveToken = ''; stopLive(); });
  register('mpv-available', () => mpvEnabled());
  register('mpv-open', async (id, options) => {
    const entry = registry[id];
    if (!entry) throw new Error('File not found. Please add it again.');
    const input = entry.converted && entry.convertedKind === 'edited' ? entry.converted : entry.path;
    await fs.access(input);
    stopLive();
    const engine = await mpvEngine();
    // Interlaced recordings (TV, camcorders) flicker and comb unless they're deinterlaced, as live conversion does.
    const interlaced = input === entry.path && !!entry.probe?.value?.info?.video?.interlaced;
    await engine.open(input, { ...(options && typeof options === 'object' ? options : {}), interlaced });
  });
  register('mpv-set', async (name, value) => { if (mpv) await mpv.set(String(name), value); });
  register('mpv-command', async (name, args) => { if (mpv) return mpv.command(String(name), args); });
  register('mpv-snapshot', () => mpv ? mpv.snapshot() : null);
  register('mpv-place', rect => {
    if (!mpv) return;
    const box = value => !!value && ['x', 'y', 'width', 'height'].every(key => Number.isFinite(value[key]));
    if (!box(rect)) { mpv.place(null); return; }
    const holes = Array.isArray(rect.holes) ? rect.holes.filter(box).slice(0, 8).map(h => ({ x: h.x, y: h.y, width: h.width, height: h.height, radius: Number.isFinite(h.radius) ? Math.max(0, Math.min(200, h.radius)) : 0 })) : [];
    mpv.place({ x: rect.x, y: rect.y, width: rect.width, height: rect.height, holes });
  });
  register('mpv-stop', async () => { await mpv?.stop(); });
  register('missing-videos', async ids => {
    if (!Array.isArray(ids) || ids.some(id => typeof id !== 'string')) throw new Error('Video not found.');
    // A video being converted or exported stays until that job ends.
    return missingVideoIds(registry, ids.filter(id => processJob?.id !== id));
  });
  register('forget-video', async id => { if (processJob?.id === id) throw new Error('Cancel the conversion before removing this video.'); if (liveJob?.id === id) stopLive(); const entry = registry[id]; if (entry?.converted) await fs.rm(entry.converted, { force: true }); delete registry[id]; await persist(); });
  register('set-language', async value => {
    if (!i18n.setLanguage(value)) return;
    buildMenu();
    await fs.writeFile(languageFile, JSON.stringify({ language: i18n.getLanguage() })).catch(() => {});
  });
  register('cancel-conversion', () => { if (processJob) { processJob.cancelled = true; processJob.child?.kill('SIGTERM'); } });
  register('convert-video', async id => {
    if (!registry[id]) throw new Error('Video not found.');
    stopLive();
    return withJob(id, async () => {
      await fs.access(ffmpegBinary());
      const result = await runEncode(id, ['-i', registry[id].path, '-map', '0:V:0', '-map', '0:a:0?', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p', '-vf', 'bwdif=mode=send_frame:deint=interlaced,scale=trunc(iw/2)*2:trunc(ih/2)*2', '-c:a', 'aac', '-b:a', '192k']);
      return result.src;
    });
  });
  register('use-original', async id => {
    const entry = registry[id];
    if (!entry?.converted) return;
    if (processJob?.id === id) throw new Error('Wait for the current task to finish.');
    await fs.rm(entry.converted, { force: true });
    delete entry.converted; delete entry.convertedKind; delete entry.probe; await persist();
  });
  register('thumbnail', async id => {
    const entry = registry[id];
    if (!entry) throw new Error('Video not found.');
    const input = entry.converted || entry.path;
    const filter = 'scale=640:640:force_original_aspect_ratio=decrease';
    const frameTime = duration => duration > 0 ? Math.min(1, duration / 10) : 0;
    // Not probed yet: one ffmpeg run reads the frame at 1 s and the stream layout together.
    // Files shorter than 10 s are read again at a tenth of their length, as before.
    let first;
    const { info } = await analyze(id, async file => { first = await grabFrame(file, 1, filter, 'mjpeg', true); return first.stderr; });
    if (!info.video) throw new Error('No video stream.');
    const data = first?.data.length && frameTime(info.duration) === 1 ? first.data : await grabFrame(input, frameTime(info.duration), filter);
    return { thumbnail: `data:image/jpeg;base64,${data.toString('base64')}`, duration: info.duration };
  });
  register('filmstrip', async (id, count = 16) => {
    const entry = registry[id];
    if (!entry) throw new Error('Video not found.');
    const input = entry.converted || entry.path;
    const { info } = await analyze(id);
    const frames = Math.max(1, Math.min(48, Math.round(count)));
    if (!info.video || !info.duration) return [];
    const results = new Array(frames).fill(null);
    let next = 0;
    const worker = async () => {
      while (next < frames) {
        const index = next++;
        const time = (index + 0.5) * info.duration / frames;
        try { results[index] = `data:image/jpeg;base64,${(await grabFrame(input, time, 'scale=-2:90')).toString('base64')}`; } catch { results[index] = null; }
      }
    };
    await Promise.all([worker(), worker(), worker()]);
    return results;
  });
  register('snapshot', async (id, time, rotation) => {
    const entry = registry[id];
    if (!entry) throw new Error('Video not found.');
    const input = entry.converted || entry.path;
    const { timecode, rotationFilter } = await media();
    const data = await grabFrame(input, Math.max(0, Number(time) || 0), rotationFilter(rotation), 'png');
    const stamp = timecode(time, 100).slice(0, 8).replace(/:/g, '-');
    const base = basename(entry.path, extname(entry.path));
    const result = await dialog.showSaveDialog(win, { title: i18n.t('Save frame'), defaultPath: join(app.getPath('pictures'), `${base} ${stamp}.png`), filters: [{ name: i18n.t('PNG image'), extensions: ['png'] }] });
    if (result.canceled || !result.filePath) return null;
    await fs.writeFile(result.filePath, data);
    return result.filePath;
  });
  register('export-video', async (id, options) => {
    const entry = registry[id];
    if (!entry) throw new Error('Video not found.');
    if (!options || typeof options !== 'object') throw new Error('Invalid export settings.');
    const input = exportInput(entry);
    await fs.access(ffmpegBinary());
    await fs.access(input);
    const lib = await media();
    const info = lib.parseMediaInfo(await ffmpegProbe(input));
    const duration = info.duration || Number(options.duration) || 0;
    const segments = lib.normalizeSegments(Array.isArray(options.segments) ? options.segments : [], duration);
    const keep = segments.length ? segments : [{ start: 0, end: duration }];
    const total = keep.reduce((sum, part) => sum + part.end - part.start, 0);
    if (!(total >= 0.25)) throw new Error('Keep at least 0.25 seconds of video.');
    const sourceExt = extname(entry.path).slice(1).toLowerCase();
    const apply = options.destination === 'apply';
    const copy = options.mode === 'copy' && (!apply || ['mp4', 'mov', 'm4v'].includes(sourceExt));
    const ext = copy && !apply && EXPORT_EXTENSIONS.has(sourceExt) ? sourceExt : 'mp4';
    let output;
    if (apply) output = join(cacheDir, `${id}.edited-${Date.now()}.${ext}`);
    else {
      const base = basename(entry.path, extname(entry.path));
      const result = await dialog.showSaveDialog(win, { title: i18n.t('Export video'), defaultPath: join(dirname(entry.path), `${base} (${i18n.t('edited')}).${ext}`), filters: [{ name: ext.toUpperCase(), extensions: [ext] }] });
      if (result.canceled || !result.filePath) return null;
      output = result.filePath;
    }
    if (output === entry.path) throw new Error('Choose a different file name. The original stays untouched.');
    stopLive();
    const temp = join(dirname(output), `.videe-${randomUUID()}.partial.${ext}`);
    const work = join(cacheDir, `export-${randomUUID()}`);
    try {
      await withJob(id, async () => {
        if (copy) {
          await fs.mkdir(work, { recursive: true });
          const parts = [];
          let offset = 0;
          for (const [index, part] of keep.entries()) {
            const file = join(work, `part-${index}.${ext}`);
            const args = lib.exportCopySegmentArgs(input, part, file, options.audio !== false).slice(3);
            await runFfmpeg(id, args, { offset, total });
            parts.push(file);
            offset += part.end - part.start;
          }
          if (parts.length === 1) await fs.rename(parts[0], temp);
          else {
            const list = join(work, 'list.txt');
            await fs.writeFile(list, lib.concatList(parts));
            await runFfmpeg(id, ['-f', 'concat', '-safe', '0', '-i', list, '-c', 'copy', ...(ext === 'mp4' || ext === 'mov' || ext === 'm4v' ? ['-movflags', '+faststart'] : []), temp], { offset: total, total });
          }
        } else {
          const codec = options.codec === 'hevc' ? 'hevc' : 'h264';
          const encoder = options.hardware ? await hardwareEncoder(codec) : '';
          const source = { duration, hasAudio: info.audio.length > 0, bitrate: info.bitrate };
          const encode = encoder => runFfmpeg(id, [...lib.exportEncodeArgs(input, { ...options, segments: keep, encoder }, source), '-movflags', '+faststart', temp], { total });
          try { await encode(encoder); }
          catch (error) {
            // A GPU that passed the tiny probe can still refuse a real video (size, profile): finish on the CPU.
            if (!encoder || (error instanceof Error && error.message === 'Cancelled.')) throw error;
            await encode('');
          }
        }
      });
      await fs.rename(temp, output);
    } catch (error) {
      await fs.rm(temp, { force: true }).catch(() => {});
      throw new Error(error instanceof Error && error.message === 'Cancelled.' ? 'Export cancelled.' : 'Export failed. Try re-encoding instead of a lossless copy.');
    } finally {
      await fs.rm(work, { recursive: true, force: true }).catch(() => {});
    }
    const stat = await fs.stat(output);
    if (apply) {
      const previous = entry.converted;
      entry.converted = output; entry.convertedKind = 'edited'; delete entry.probe; await persist();
      if (previous && previous !== output) await fs.rm(previous, { force: true }).catch(() => {});
      return { src: `videe://media/${id}?edited=${Date.now()}`, size: stat.size, path: '' };
    }
    const records = options.addToLibrary ? await importPaths([output]) : [];
    return { path: output, size: stat.size, record: records[0] || null };
  });
  register('reveal-file', async file => { if (typeof file === 'string' && isAbsolute(file)) shell.showItemInFolder(file); });
  register('reveal-video', async id => { const entry = registry[id]; if (entry?.path) shell.showItemInFolder(entry.path); });
  register('cache-info', async () => {
    let bytes = 0;
    for (const entry of Object.values(registry)) if (entry.converted && entry.convertedKind !== 'edited') { try { bytes += (await fs.stat(entry.converted)).size; } catch { /* Already removed. */ } }
    return { bytes };
  });
  register('clear-cache', async () => {
    let freed = 0;
    for (const [id, entry] of Object.entries(registry)) {
      if (!entry.converted || entry.convertedKind === 'edited' || processJob?.id === id) continue;
      try { freed += (await fs.stat(entry.converted)).size; } catch { /* Already removed. */ }
      await fs.rm(entry.converted, { force: true });
      delete entry.converted; delete entry.convertedKind; delete entry.probe;
    }
    await persist();
    return { freed };
  });
  register('list-subtitles', async id => {
    const entry = registry[id];
    if (!entry) throw new Error('Video not found.');
    return subtitleTracks(entry);
  });
  register('extract-subtitle', async (id, index) => {
    const entry = registry[id];
    if (!entry) throw new Error('Video not found.');
    if (!Number.isInteger(index) || index < 0 || index > 31) throw new Error('Subtitle track not found.');
    const input = entry.path;
    await fs.access(ffmpegBinary());
    const { toVtt } = await media();
    const tracks = await subtitleTracks(entry);
    if (!tracks.some(track => track.index === index)) throw new Error('Subtitle track not found.');
    const text = await new Promise((resolve, reject) => {
      const child = spawn(ffmpegBinary(), ['-hide_banner', '-nostdin', '-i', input, '-map', `0:s:${index}`, '-f', 'webvtt', 'pipe:1'], { windowsHide: true });
      const chunks = [];
      let stderr = '';
      const timer = setTimeout(() => child.kill('SIGTERM'), 20000);
      child.stdout.on('data', data => { chunks.push(data); if (chunks.reduce((sum, chunk) => sum + chunk.length, 0) > 5 * 1024 * 1024) child.kill('SIGTERM'); });
      child.stderr.on('data', data => { stderr = (stderr + data).slice(-3000); });
      child.on('error', () => { clearTimeout(timer); reject(new Error('Could not read embedded subtitles.')); });
      child.on('close', code => {
        clearTimeout(timer);
        if (code !== 0) return reject(new Error('Could not read embedded subtitles.'));
        resolve(Buffer.concat(chunks).toString('utf8'));
      });
    });
    if (!text.trim()) throw new Error('Could not read embedded subtitles.');
    return toVtt(text);
  });
  createWindow();
  // Warm up hardware encoder detection so the first live playback starts immediately.
  setTimeout(() => { void hardwareEncoder(); }, 1500);
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});
app.on('before-quit', () => { processJob?.child?.kill('SIGTERM'); stopLive(); stopMpv(); });
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
