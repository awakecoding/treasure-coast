import { ISLANDS, type GameState } from './simulation';

function validSave(value: unknown): value is GameState {
  if (!value || typeof value !== 'object') return false;
  const s = value as Record<string, unknown>;
  const point = (p: unknown): boolean => {
    if (!p || typeof p !== 'object') return false;
    const q = p as Record<string, unknown>;
    return typeof q.x === 'number' && Number.isFinite(q.x) && Math.abs(q.x) <= 100 &&
      typeof q.z === 'number' && Number.isFinite(q.z) && q.z >= -260 && q.z <= 50;
  };
  const ids = ISLANDS.map(i => i.id as string);
  if (s.version !== 1 || !['sea', 'land'].includes(String(s.mode)) || !point(s.position) || !point(s.boat) ||
      typeof s.heading !== 'number' || !Number.isFinite(s.heading) || typeof s.speed !== 'number' ||
      !Number.isFinite(s.speed) || s.speed < 0 || s.speed > 15 || typeof s.sailing !== 'boolean' ||
      typeof s.trim !== 'number' || !Number.isFinite(s.trim) || s.trim < 0 || s.trim > 1 ||
      s.sailing !== (s.trim > 0) ||
      !Array.isArray(s.found) || !s.found.every(id => ids.includes(id)) || new Set(s.found).size !== s.found.length ||
      typeof s.vaultFound !== 'boolean' || (s.vaultFound && s.found.length !== 3) ||
      typeof s.muted !== 'boolean' || typeof s.reducedMotion !== 'boolean') return false;
  if (s.landmarkReached !== undefined && typeof s.landmarkReached !== 'boolean') return false;
  if ((s.mode === 'sea' && (s.island !== null || s.landmarkReached)) ||
      (s.mode === 'land' && !ids.includes(String(s.island)))) return false;
  for (const key of ['cargo', 'bank', 'sailUpgrade', 'voyage']) {
    if (typeof s[key] !== 'number' || !Number.isFinite(s[key]) || (s[key] as number) < 0) return false;
  }
  if ('hull' in s || 'hullUpgrade' in s) {
    if ((s.hullUpgrade !== 0 && s.hullUpgrade !== 1) || typeof s.hull !== 'number' ||
        !Number.isFinite(s.hull) || s.hull < 0 || s.hull > 100 + 40 * s.hullUpgrade) return false;
  }
  return Number.isInteger(s.cargo) && Number.isInteger(s.bank) && [0, 1].includes(s.sailUpgrade as number) &&
    Number.isInteger(s.voyage) && (s.voyage as number) >= 1;
}

function restoreVoyage(save: GameState & { hull?: number; hullUpgrade?: number }): GameState {
  // Dropping the old purchase flag makes the refund a one-time migration.
  const { hull, hullUpgrade, ...state } = save;
  if (hullUpgrade) state.bank += 140;
  return state;
}

export class GameStore {
  private constructor(private readonly db: IDBDatabase) {}

  static open(): Promise<GameStore> {
    return new Promise((resolve, reject) => {
      const request = indexedDB.open('tidebound-treasure-coast-v1', 1);
      request.onupgradeneeded = () => request.result.createObjectStore('voyage');
      request.onerror = () => reject(request.error ?? new Error('Cannot open local storage'));
      request.onblocked = () => reject(new Error('Local storage is blocked by another tab'));
      request.onsuccess = () => resolve(new GameStore(request.result));
    });
  }

  read(): Promise<{ save: GameState | null; recovered: boolean; damaged: boolean }> {
    return new Promise((resolve, reject) => {
      const tx = this.db.transaction('voyage', 'readonly');
      const store = tx.objectStore('voyage');
      const current = store.get('current');
      const backup = store.get('backup');
      tx.oncomplete = () => {
        if (validSave(current.result)) resolve({ save: restoreVoyage(current.result), recovered: false, damaged: false });
        else if (validSave(backup.result)) resolve({ save: restoreVoyage(backup.result), recovered: true, damaged: false });
        else resolve({ save: null, recovered: false, damaged: current.result !== undefined || backup.result !== undefined });
      };
      tx.onerror = () => reject(tx.error ?? new Error('Cannot read local voyage'));
      tx.onabort = () => reject(tx.error ?? new Error('Reading the voyage was interrupted'));
    });
  }

  write(save: GameState): Promise<void> {
    if (!validSave(save)) return Promise.reject(new Error('Refusing to save invalid voyage data'));
    return new Promise((resolve, reject) => {
      const tx = this.db.transaction('voyage', 'readwrite');
      const store = tx.objectStore('voyage');
      const previous = store.get('current');
      previous.onsuccess = () => {
        if (validSave(previous.result)) store.put(previous.result, 'backup');
        store.put(save, 'current');
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('Cannot save local voyage'));
      tx.onabort = () => reject(tx.error ?? new Error('Saving the voyage was interrupted'));
    });
  }
}
