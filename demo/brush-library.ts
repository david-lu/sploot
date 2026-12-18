import { builtInBrushes, type BrushMask, type BrushPreset } from '../src';
import type { Imports } from './brush-import';

type Entry = { id?: number } & ({ brush: BrushPreset } | { texture: BrushMask });
export const library: Entry[] = [];

// Keep the potentially large library outside localStorage. Only the selected
// tips, including their masks, go into scene presets and settings files.
function openLibrary(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open('sploot.brushes', 1);
    req.onupgradeneeded = () => req.result.createObjectStore('items', { keyPath: 'id', autoIncrement: true });
    req.onerror = () => reject(req.error);
    req.onsuccess = () => resolve(req.result);
  });
}

const db = openLibrary().catch(() => null);
export const libraryReady = db.then(database => {
  if (!database) return false;
  return new Promise<boolean>(resolve => {
    const request = database.transaction('items').objectStore('items').getAll();
    request.onsuccess = () => { library.push(...request.result); resolve(true); };
    request.onerror = () => resolve(false);
  });
});

export async function addBrushes(batch: Pick<Imports, 'brushes' | 'textures'>) {
  const entries: Entry[] = [...batch.brushes.map(brush => ({ brush })), ...batch.textures.map(texture => ({ texture }))];
  const database = await db;
  await libraryReady;
  // The editor uses names for selection and Reset. ABR libraries often
  // reuse a name across folders, and a user can re-import the same pack.
  const names = new Set(builtInBrushes.map(b => b.name));
  const patterns = new Set<string>();
  for (const e of library) {
    if ('brush' in e) names.add(e.brush.name);
    else patterns.add(e.texture.name);
  }
  for (const e of entries) {
    const item = 'brush' in e ? e.brush : e.texture;
    const taken = 'brush' in e ? names : patterns;
    const base = item.name;
    for (let i = 2; taken.has(item.name); i++) item.name = base + ' (' + i + ')';
    taken.add(item.name);
  }
  library.push(...entries);
  if (!database) return false;
  return new Promise<boolean>(resolve => {
    const tx = database.transaction('items', 'readwrite');
    const store = tx.objectStore('items');
    for (const entry of entries) {
      const request = store.add(entry);
      request.onsuccess = () => { entry.id = Number(request.result); };
    }
    tx.oncomplete = () => resolve(true);
    tx.onabort = () => { for (const e of entries) delete e.id; resolve(false); };
  });
}

export async function removeItem(item: BrushPreset | BrushMask) {
  const entry = library.find(e => ('brush' in e ? e.brush : e.texture) === item);
  if (!entry) return;
  const database = await db;
  if (entry.id && database) {
    await new Promise<void>((resolve, reject) => {
      const tx = database.transaction('items', 'readwrite');
      tx.objectStore('items').delete(entry.id!);
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error);
    });
  }
  library.splice(library.indexOf(entry), 1);
}
