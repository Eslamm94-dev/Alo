export type Level = 'lowest' | 'low' | 'medium' | 'high';
export type Resolution = 96 | 144 | 240 | 360 | 480 | 720;
export type Fps = 10 | 15 | 24 | 30;

export interface Settings {
  audio: Level;
  resolution: Resolution;
  fps: Fps;
  screen: Level;
  lowData: boolean;
  stunEnabled: boolean;
  stunUrl: string;
}

export interface HistoryEntry {
  id: string;
  name: string;
  date: number;
  duration: number;
  type: 'voice' | 'video';
  status: 'completed' | 'cancelled' | 'failed' | 'dropped';
}

export const DEFAULT_SETTINGS: Settings = {
  audio: 'lowest',
  resolution: 96,
  fps: 10,
  screen: 'lowest',
  lowData: false,
  stunEnabled: true,
  stunUrl: 'stun:stun.l.google.com:19302',
};

// Storage can be unavailable (private modes, blocked cookies), so every access is guarded.
function read<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}
function write(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* keep working without persistence */
  }
}

export const loadSettings = (): Settings => ({ ...DEFAULT_SETTINGS, ...read<Partial<Settings>>('alo.settings.v3', {}) });
export const saveSettings = (s: Settings) => write('alo.settings.v3', s);

export const loadHistory = (): HistoryEntry[] => {
  const h = read<unknown>('alo.history', []);
  return Array.isArray(h) ? (h as HistoryEntry[]) : [];
};
export const addHistory = (e: HistoryEntry) => write('alo.history', [e, ...loadHistory()].slice(0, 100));
export const clearHistory = () => write('alo.history', []);

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export function randomId(length = 8): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(length)), (b) => ALPHABET[b % ALPHABET.length]).join('');
}

/** Name and ID live only for this tab session. */
export function sessionIdentity(): { id: string; name: string } {
  const fallback = { id: randomId(), name: `Guest ${1000 + (crypto.getRandomValues(new Uint16Array(1))[0] % 9000)}` };
  try {
    const saved = sessionStorage.getItem('alo.identity');
    if (saved) return JSON.parse(saved);
    sessionStorage.setItem('alo.identity', JSON.stringify(fallback));
  } catch {
    /* ignore */
  }
  return fallback;
}
export function saveName(id: string, name: string): void {
  try {
    sessionStorage.setItem('alo.identity', JSON.stringify({ id, name }));
  } catch {
    /* ignore */
  }
}
