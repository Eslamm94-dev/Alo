/**
 * Where call audio can be sent. Browsers differ a lot here:
 * - Android Chrome lists the loudspeaker, earpiece and headsets as *microphones*; opening one
 *   moves both directions of the call to it.
 * - Desktop browsers and iOS 26+ expose audio outputs for setSinkId().
 * - Anything else cannot be switched by a web page.
 */
export interface SoundRoute {
  id: string;
  label: string;
  via: 'mic' | 'output';
  deviceId: string;
}

const ANDROID: [RegExp, string][] = [
  [/^speakerphone$/i, 'Loudspeaker'],
  [/^headset earpiece$/i, 'Phone earpiece'],
  [/^bluetooth headset$/i, 'Bluetooth'],
  [/^wired headset$/i, 'Wired headset'],
  [/^usb audio/i, 'USB audio'],
];

export function soundRoutes(devices: Pick<MediaDeviceInfo, 'kind' | 'label' | 'deviceId'>[], env: { ios: boolean; canSetOutput: boolean }): SoundRoute[] {
  const android = devices.flatMap((d): SoundRoute[] => {
    const match = d.kind === 'audioinput' && ANDROID.find(([re]) => re.test(d.label));
    return match ? [{ id: `mic:${d.deviceId}`, label: match[1], via: 'mic', deviceId: d.deviceId }] : [];
  });
  if (android.length) return android;
  if (!env.canSetOutput) return [];

  const outputs = devices.filter((d) => d.kind === 'audiooutput' && d.deviceId);
  const routes: SoundRoute[] = outputs.map((d, i) => ({
    id: `out:${d.deviceId}`,
    label: /receiver|earpiece/i.test(d.label) ? 'Phone earpiece' : d.label || `Speaker ${i + 1}`,
    via: 'output',
    deviceId: d.deviceId,
  }));
  // On iOS the empty output id means the default loudspeaker.
  if (env.ios && routes.length && !routes.some((r) => /^speaker|loud/i.test(r.label))) {
    routes.unshift({ id: 'out:', label: 'Loudspeaker', via: 'output', deviceId: '' });
  }
  return routes;
}
