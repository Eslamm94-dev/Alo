import { beforeEach, describe, expect, it } from 'vitest';
import { addHistory, clearHistory, DEFAULT_SETTINGS, loadHistory, loadSettings } from '../src/lib/store';
import { effectiveQuality } from '../src/lib/call';

beforeEach(() => {
  const m = new Map<string, string>();
  globalThis.localStorage = { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) } as Storage;
});

describe('local data', () => {
  it('defaults to the lowest quality with STUN on', () => {
    expect(loadSettings()).toMatchObject({ audio: 'lowest', resolution: 96, fps: 10, screen: 'lowest', stunEnabled: true });
  });
  it('adds, orders and clears history', () => {
    const e = { id: 'a', name: 'n', date: 1, duration: 5, type: 'voice', status: 'completed' } as const;
    addHistory(e);
    addHistory({ ...e, id: 'b' });
    expect(loadHistory().map((h) => h.id)).toEqual(['b', 'a']);
    clearHistory();
    expect(loadHistory()).toEqual([]);
  });
  it('Low Data Mode overrides without erasing choices', () => {
    const s = { ...DEFAULT_SETTINGS, resolution: 720 as const, lowData: true };
    expect(effectiveQuality(s).resolution).toBe(96);
    expect(effectiveQuality({ ...s, lowData: false }).resolution).toBe(720);
  });
});
