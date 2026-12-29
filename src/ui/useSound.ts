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
  // iOS only lets audio start from a tap, so prepare the Web Audio context during one.
  const primed = useRef<AudioContext | null>(null);
  const prime = useCallback(() => {
    if (!isIOS || !features.audioOutput) return;
    if (!primed.current || primed.current.state === 'closed') primed.current = new AudioContext();
    void primed.current.resume().catch(() => {});
  }, []);
  const [needsTap, setNeedsTap] = useState(false);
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
    primed.current = null;
    setNeedsTap(false);
    setSelected('');
    setError('');
    const el = audio.current as any;
    if (el?.sinkId) el.setSinkId('').catch(() => {});
  }, [inCall, audio]);

  const choose = async (route: SoundRoute, automatic = false) => {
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
        const added = isIOS && !relay.current;
        try {
          if (added) {
            // iOS ignores setSinkId() on a WebRTC stream, so route it through Web Audio first.
            const context = primed.current && primed.current.state !== 'closed' ? primed.current : new AudioContext();
            // resume() can stay pending without a tap, so do not wait for it indefinitely.
            await Promise.race([context.resume(), new Promise((r) => setTimeout(r, 1000))]);
            if (context.state !== 'running') throw new Error('audio needs a tap');
            relay.current = { context, out: context.createMediaStreamDestination() };
            el.srcObject = playable();
          } else {
            await relay.current?.context.resume();
          }
          await el.setSinkId(route.deviceId);
          await el.play();
        } catch (e) {
          // Never leave the call silent: go back to normal playback.
          if (added) {
            relay.current?.source?.disconnect();
            relay.current = null;
            el.srcObject = playable();
            await el.play().catch(() => {});
          }
          throw e;
        }
      }
      setSelected(route.id);
      setNeedsTap(false);
    } catch {
      if (automatic) setNeedsTap(true);
      else setError(`Could not switch to ${route.label}.`);
    }
    setBusy(false);
    void refresh();
  };

  // Start each call on the phone's earpiece, unless a headset is connected. If the browser
  // refuses to switch without a tap (possible on iPhone), offer a one-tap button instead.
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
      const earpiece = list.find((r) => r.label === 'Phone earpiece' && (r.via === 'mic' || isIOS));
      const headset = list.some((r) => /bluetooth|headset|headphone|airpods|usb/i.test(r.label));
      if (earpiece && !headset) void chooseRef.current(earpiece, true);
    });
  }, [inCall, trackIds, refresh]);

  const earpiece = routes.find((r) => r.label === 'Phone earpiece');

  return { prime, earpieceTap: needsTap ? earpiece : undefined, listed, busy, routes, selected, error, choose, playable, trackIds, refresh };
}

export type Sound = ReturnType<typeof useSound>;
