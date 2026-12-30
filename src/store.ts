export interface MediaItem { id: string; name: string; originalName?: string; size: number; type: string; added: number; duration: number; position: number; favorite: boolean; lastPlayed: number; loopA?: number; loopB?: number; thumbnail?: string; thumbnailVersion?: number; /** How the picture is turned for viewing, in degrees clockwise (0, 90, 180 or 270). The file itself is untouched. */ rotation?: number; blob?: Blob; native?: boolean; sessionUrl?: string; /** Playback engine the viewer picked for this file (smooth playback or original). */ engine?: 'direct' | 'live' }

// Media bytes are stored once. Library reads and progress updates only touch metadata.
const storedBlobs = new Set<string>();
const dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
  const request = indexedDB.open('videe-library', 3);
  request.onupgradeneeded = () => {
    const db = request.result;
    const videos = db.objectStoreNames.contains('videos')
      ? request.transaction!.objectStore('videos')
      : db.createObjectStore('videos', { keyPath: 'id' });
    db.createObjectStore('progress', { keyPath: 'id' });
    if (db.objectStoreNames.contains('media')) return;
    const media = db.createObjectStore('media', { keyPath: 'id' });
    const cursorRequest = videos.openCursor();
    cursorRequest.onsuccess = () => {
      const cursor = cursorRequest.result;
      if (!cursor) return;
      const { blob, sessionUrl, ...metadata } = cursor.value as MediaItem;
      if (blob) media.put({ id: metadata.id, blob });
      cursor.update(metadata);
      cursor.continue();
    };
  };
  request.onsuccess = () => {
    const db = request.result;
    db.onversionchange = () => db.close();
    resolve(db);
  };
  request.onerror = () => reject(request.error);
});
function completed(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () => reject(transaction.error || new Error('Storage transaction aborted'));
  });
}
export async function readLibrary(): Promise<MediaItem[]> {
  const db = await dbPromise;
  return new Promise((resolve, reject) => {
    const tx = db.transaction(['videos', 'progress']);
    const videos = tx.objectStore('videos').getAll();
    const progress = tx.objectStore('progress').getAll();
    tx.oncomplete = () => {
      const positions = new Map<string, number>(progress.result.map(row => [row.id, row.position]));
      resolve(videos.result.map(item => ({...item, position: positions.get(item.id) ?? item.position})));
    };
    tx.onerror = () => reject(tx.error);
  });
}
export async function readMediaBlob(id: string): Promise<Blob | undefined> {
  const db = await dbPromise;
  return new Promise((resolve, reject) => {
    const request = db.transaction('media').objectStore('media').get(id);
    request.onsuccess = () => resolve(request.result?.blob);
    request.onerror = () => reject(request.error);
  });
}
export async function saveItem(item: MediaItem): Promise<void> {
  const db = await dbPromise;
  const { blob, sessionUrl, ...metadata } = item;
  const writeBlob = !!blob && !storedBlobs.has(item.id);
  const transaction = db.transaction(writeBlob ? ['videos', 'media', 'progress'] : ['videos', 'progress'], 'readwrite');
  const done = completed(transaction);
  transaction.objectStore('videos').put(metadata);
  transaction.objectStore('progress').put({id: item.id, position: item.position});
  if (writeBlob) transaction.objectStore('media').put({ id: item.id, blob });
  await done;
  if (writeBlob) storedBlobs.add(item.id);
}
/** Save many new videos in one transaction, so importing a large folder doesn't wait on one commit per file. */
export async function saveItems(items: MediaItem[]): Promise<void> {
  if (!items.length) return;
  const db = await dbPromise;
  const transaction = db.transaction(['videos', 'progress'], 'readwrite');
  const done = completed(transaction);
  const videos = transaction.objectStore('videos'); const progress = transaction.objectStore('progress');
  for (const item of items) {
    const { blob, sessionUrl, ...metadata } = item;
    videos.put(metadata);
    progress.put({id: item.id, position: item.position});
  }
  await done;
}
export async function removeItem(id: string): Promise<void> {
  const db = await dbPromise;
  const transaction = db.transaction(['videos', 'media', 'progress'], 'readwrite');
  const done = completed(transaction);
  transaction.objectStore('videos').delete(id);
  transaction.objectStore('media').delete(id);
  transaction.objectStore('progress').delete(id);
  await done;
  storedBlobs.delete(id);
}

// Commit a rename batch atomically without rewriting video bytes.
export async function renameItems(names: Map<string,string>): Promise<void> {
  const db=await dbPromise; const transaction=db.transaction('videos','readwrite');const done=completed(transaction);const store=transaction.objectStore('videos');
  for(const [id,name] of names){const request=store.get(id);request.onsuccess=()=>{if(request.result)store.put({...request.result,originalName:request.result.originalName||request.result.name,name});};}
  await done;
}

// Playback checkpoints must never clone thumbnails or video bytes.
export async function savePosition(id: string, position: number): Promise<void> {
  const db = await dbPromise;
  const transaction = db.transaction('progress', 'readwrite');
  const done = completed(transaction);
  transaction.objectStore('progress').put({id, position});
  await done;
}
