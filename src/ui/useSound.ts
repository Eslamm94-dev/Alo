import { RefObject, useCallback, useEffect, useRef, useState } from 'react';
import { CallSession } from '../lib/call';
import { features, isIOS } from '../lib/features';
import { SoundRoute, soundRoutes } from '../lib/routes';

export function useSound(call: CallSession, audio: RefObject<HTMLAudioElement | null>, inCall: boolean) {
  const [routes, setRoutes] = useState<SoundRoute[]>([]);
  const [selected, setSelected] = useState('');
  const [listed, setListed] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const relay = useRef<{ context: AudioContext; out: MediaStreamAudioDestinationNode; source?: MediaStreamAudioSourceNode } | null>(null);
  const trackIds = call.remoteAudio.getTracks().map((t) => t.id).join();

  const refresh = useCallback(async () => {
    const devices = (await navigator.mediaDevices?.enumerateDevices().catch(() => [])) ?? [];
    setListed(devices.filter((d) => d.kind !== 'videoinput' && d.label).map((d) => `${d.kind === 'audioinput' ? 'in' : 'out'}: ${d.label}`));
    const next = soundRoutes(devices, { ios: isIOS, canSetOutput: features.audioOutput });
    setRoutes(next);
    return next;
  }, []);

  useEffect(() => {
    if (!inCall) return;
    void refresh();
    navigator.mediaDevices.addEventListener?.('devicechange', refresh);
    return () => navigator.mediaDevices.removeEventListener?.('devicechange', refresh);
  }, [inCall, refresh]);

  /** Returns the stream the <audio> element should play. */
  const playable = useCallback((): MediaStream => {
    const remote = new MediaStream(call.remoteAudio.getTracks());
    const r = relay.current;
    if (!r) return remote;
    r.source?.disconnect();
    r.source = undefined;
    if (remote.getTracks().length) {
      r.source = r.context.createMediaStreamSource(remote);
      r.source.connect(r.out);
    }
    return r.out.stream;
  }, [call]);

  // Forget the relay and the choice when the call is over.
  useEffect(() => {
    if (inCall) return;
    relay.current?.context.close().catch(() => {});
    relay.current = null;
    setSelected('');
    setError('');
    const el = audio.current as any;
    if (el?.sinkId) el.setSinkId('').catch(() => {});
  }, [inCall, audio]);

  const choose = async (route: SoundRoute) => {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      if (route.via === 'mic') {
        await call.useMicrophone(route.deviceId);
        // Restart playback so the sound is reopened on the new route.
        const el = audio.current!;
        el.srcObject = null;
        el.srcObject = playable();
        await el.play().catch(() => {});
      } else {
        const el = audio.current as any;
        if (isIOS && !relay.current) {
          // iOS ignores setSinkId() on a WebRTC stream, so route it through Web Audio first.
          const context = new AudioContext();
          relay.current = { context, out: context.createMediaStreamDestination() };
          el.srcObject = playable();
        }
        await relay.current?.context.resume();
        await el.setSinkId(route.deviceId);
        await el.play();
      }
      setSelected(route.id);
    } catch {
      setError(`Could not switch to ${route.label}.`);
    }
    setBusy(false);
    void refresh();
  };

  // Start each call on the phone's earpiece, unless a headset is connected. Only Android's
  // microphone-based routes can be switched reliably without a tap.
  const autoDone = useRef(false);
  const chooseRef = useRef(choose);
  chooseRef.current = choose;
  useEffect(() => {
    if (!inCall) {
      autoDone.current = false;
      return;
    }
    if (!trackIds || autoDone.current) return; // wait until audio is negotiated
    autoDone.current = true;
    void refresh().then((list) => {
      const earpiece = list.find((r) => r.via === 'mic' && r.label === 'Phone earpiece');
      const headset = list.some((r) => /bluetooth|headset|usb/i.test(r.label));
      if (earpiece && !headset) void chooseRef.current(earpiece);
    });
  }, [inCall, trackIds, refresh]);

  return { listed, busy, routes, selected, error, choose, playable, trackIds, refresh };
}

export type Sound = ReturnType<typeof useSound>;
