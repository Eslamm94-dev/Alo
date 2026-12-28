import { describe, expect, it } from 'vitest';
import { soundRoutes } from '../src/lib/routes';

const d = (kind: MediaDeviceKind, label: string, deviceId: string) => ({ kind, label, deviceId });

describe('sound routes', () => {
  it('uses Android communication devices', () => {
    const list = [d('audioinput', 'Default', 'default'), d('audioinput', 'Speakerphone', 'a'), d('audioinput', 'Headset earpiece', 'b'), d('audioinput', 'Bluetooth headset', 'c')];
    const r = soundRoutes(list, { ios: false, canSetOutput: false });
    expect(r.map((x) => x.label)).toEqual(['Loudspeaker', 'Phone earpiece', 'Bluetooth']);
    expect(r.every((x) => x.via === 'mic')).toBe(true);
  });
  it('lists iOS outputs with a loudspeaker choice', () => {
    const r = soundRoutes([d('audiooutput', 'Receiver', 'r')], { ios: true, canSetOutput: true });
    expect(r.map((x) => x.label)).toEqual(['Loudspeaker', 'Phone earpiece']);
  });
  it('offers nothing when the browser cannot switch', () => {
    expect(soundRoutes([d('audiooutput', 'X', 'x')], { ios: true, canSetOutput: false })).toEqual([]);
    expect(soundRoutes([], { ios: false, canSetOutput: true })).toEqual([]);
  });
});
