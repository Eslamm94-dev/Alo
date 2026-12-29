import { buildSdp, decodeSignal, encodeSignal, parseSdp, Signal, SignalError, cleanName } from './signaling';
import { addHistory, HistoryEntry, Level, randomId, Settings } from './store';
import { features } from './features';

export type Phase =
  | 'idle'
  | 'preparing' // permissions + ICE gathering
  | 'awaiting-answer' // caller shows invite code
  | 'awaiting-peer' // joiner shows answer code
  | 'connecting'
  | 'connected'
  | 'reconnecting'
  | 'ended';

export interface CallState {
  phase: Phase;
  role: 'caller' | 'joiner';
  code: string;
  peerName: string;
  error: string;
  notice: string;
  endReason: string;
  connectedAt: number;
  endedAt: number;
  candidateTypes: string[];
  connectionState: string;
  iceState: string;
  hasMic: boolean;
  muted: boolean;
  videoOn: boolean;
  videoBusy: boolean;
  facing: 'user' | 'environment';
  cameraCount: number;
  sharing: boolean;
  peer: { muted: boolean; video: boolean; screen: boolean };
  online: boolean;
  /** Connection report for troubleshooting. Contains route types, never IP addresses. */
  diag: string;
}

const initial = (): CallState => ({
  phase: 'idle', role: 'caller', code: '', peerName: '', error: '', notice: '', endReason: '',
  connectedAt: 0, endedAt: 0, candidateTypes: [], connectionState: 'new', iceState: 'new',
  hasMic: false, muted: false, videoOn: false, videoBusy: false, facing: 'user', cameraCount: 0,
  sharing: false, peer: { muted: false, video: false, screen: false }, online: true, diag: '',
});

type Message =
  | { t: 'hello'; name: string }
  | { t: 'sdp'; sdp: RTCSessionDescriptionInit }
  | { t: 'ice'; candidate: RTCIceCandidateInit }
  | { t: 'state'; muted: boolean; video: boolean; screen: boolean }
  | { t: 'bye' };

const AUDIO_BITRATE: Record<Level, number> = { lowest: 8_000, low: 16_000, medium: 32_000, high: 64_000 };
const SCREEN: Record<Level, { height: number; fps: number; bitrate: number }> = {
  lowest: { height: 360, fps: 3, bitrate: 150_000 },
  low: { height: 480, fps: 5, bitrate: 300_000 },
  medium: { height: 720, fps: 15, bitrate: 1_200_000 },
  high: { height: 1080, fps: 30, bitrate: 3_000_000 },
};
const VIDEO_BITRATE: Record<number, number> = { 96: 60_000, 144: 120_000, 240: 250_000, 360: 500_000, 480: 900_000, 720: 1_800_000 };

/** Low Data Mode overrides the chosen values only while the user keeps it on. */
export function effectiveQuality(s: Settings) {
  return s.lowData
    ? { audio: 'lowest' as Level, resolution: 96, fps: 10, screen: 'lowest' as Level }
    : { audio: s.audio, resolution: s.resolution as number, fps: s.fps as number, screen: s.screen };
}

export const GATHER_TIMEOUT = 8000;
const CONNECT_TIMEOUT = 90_000;
const RECONNECT_TIMEOUT = 30_000;

export class CallSession {
  state: CallState = initial();
  localStream: MediaStream | null = null;
  readonly remoteAudio = new MediaStream();
  readonly remoteVideo = new MediaStream();

  private pc: RTCPeerConnection | null = null;
  private channel: RTCDataChannel | null = null;
  private mic: MediaStreamTrack | null = null;
  private camera: MediaStreamTrack | null = null;
  private screen: MediaStreamTrack | null = null;
  private callId = '';
  private listeners = new Set<() => void>();
  private timers: Record<string, ReturnType<typeof setTimeout>> = {};
  private queue: Promise<unknown> = Promise.resolve();
  private usedVideo = false;
  private mine = '';
  private theirs = '';
  private recorded = false;
  /** Increments on every teardown so late async work from an old call is discarded. */
  private generation = 0;
  private wakeLock: { release(): Promise<void> } | null = null;

  constructor(private getSettings: () => Settings, private getName: () => string) {
    if (typeof window !== 'undefined') {
      window.addEventListener('online', () => this.set({ online: true }));
      window.addEventListener('offline', () => this.set({ online: false }));
      window.addEventListener('pagehide', (e) => {
        if (!e.persisted) this.send({ t: 'bye' });
      });
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible' && this.state.phase === 'connected') this.keepAwake();
      });
    }
  }

  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  };
  snapshot = () => this.state;
  private set(patch: Partial<CallState>) {
    this.state = { ...this.state, ...patch };
    this.listeners.forEach((l) => l());
  }

  get active() {
    return this.state.phase !== 'idle' && this.state.phase !== 'ended';
  }

  // ───────────────────────── setup ─────────────────────────

  async startCall(withMic = true): Promise<void> {
    if (this.active) return;
    const gen = this.begin('caller');
    try {
      if (withMic && !(await this.acquireMic(gen))) return;
      const pc = this.createPeer();
      this.attachChannel(pc.createDataChannel('alo', { ordered: true }));
      await pc.setLocalDescription(await pc.createOffer());
      await this.publish(pc, 'offer', gen);
    } catch (e) {
      if (gen === this.generation) this.fail(e);
    }
  }

  async joinCall(offerCode: string, withMic = true): Promise<void> {
    if (this.active) return;
    const offer = decodeSignal(offerCode, 'offer'); // throws before any permission prompt
    const gen = this.begin('joiner');
    this.callId = offer.callId;
    this.theirs = describeRoutes(offer.candidates);
    this.set({ peerName: offer.name });
    try {
      if (withMic && !(await this.acquireMic(gen))) return;
      const pc = this.createPeer();
      pc.ondatachannel = (e) => this.attachChannel(e.channel);
      await pc.setRemoteDescription({ type: 'offer', sdp: buildSdp(offer) });
      await pc.setLocalDescription(await pc.createAnswer());
      await this.publish(pc, 'answer', gen);
    } catch (e) {
      if (gen === this.generation) this.fail(e);
    }
  }

  /** Caller side: apply the answer code. Throws SignalError for bad input. */
  async acceptAnswer(answerCode: string): Promise<void> {
    const pc = this.pc;
    if (!pc || this.state.phase !== 'awaiting-answer') return;
    const answer = decodeSignal(answerCode, 'answer');
    if (answer.callId !== this.callId) {
      throw new SignalError('This answer belongs to a different call. Ask for an answer to your newest invite code.');
    }
    this.theirs = describeRoutes(answer.candidates);
    this.set({ phase: 'connecting', peerName: answer.name, error: '' });
    try {
      await pc.setRemoteDescription({ type: 'answer', sdp: buildSdp(answer) });
    } catch {
      this.set({ phase: 'awaiting-answer' });
      throw new SignalError('The browser rejected this answer code. Start a new call and try again.');
    }
    this.timer('connect', CONNECT_TIMEOUT, () => this.end('no-route'));
  }

  private begin(role: CallState['role']): number {
    this.teardown();
    this.callId = randomId();
    this.usedVideo = false;
    this.recorded = false;
    this.mine = this.theirs = '';
    this.state = { ...initial(), role, phase: 'preparing', online: navigator.onLine };
    this.set({});
    return this.generation;
  }

  private async acquireMic(gen: number): Promise<boolean> {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
      if (gen !== this.generation) {
        stream.getTracks().forEach((t) => t.stop());
        return false;
      }
      this.mic = stream.getAudioTracks()[0];
      this.mic.onended = () => this.set({ hasMic: false, muted: true, notice: 'The microphone stopped. Tap the mic button to restart it.' });
      this.set({ hasMic: true, muted: false });
      return true;
    } catch (e) {
      if (gen !== this.generation) return false;
      this.teardown();
      this.set({ phase: 'idle', error: mediaError(e, 'microphone') });
      return false;
    }
  }

  private createPeer(): RTCPeerConnection {
    const s = this.getSettings();
    const stun = s.stunEnabled && /^stuns?:[^\s]+$/i.test(s.stunUrl.trim());
    const pc = new RTCPeerConnection({
      iceServers: stun ? [{ urls: s.stunUrl.trim() }] : [],
      bundlePolicy: 'max-bundle',
    });
    this.pc = pc;
    pc.onconnectionstatechange = () => this.onConnectionState(pc);
    pc.oniceconnectionstatechange = () => this.set({ iceState: pc.iceConnectionState });
    pc.onicecandidate = (e) => {
      // Only used for ICE restarts, once the channel already exists.
      if (e.candidate && this.state.connectedAt) this.send({ t: 'ice', candidate: e.candidate.toJSON() });
    };
    pc.ontrack = (e) => {
      const target = e.track.kind === 'audio' ? this.remoteAudio : this.remoteVideo;
      target.getTracks().forEach((t) => t !== e.track && target.removeTrack(t));
      if (!target.getTracks().includes(e.track)) target.addTrack(e.track);
      this.set({});
    };
    return pc;
  }

  private async publish(pc: RTCPeerConnection, kind: Signal['kind'], gen: number): Promise<void> {
    await waitForIce(pc, GATHER_TIMEOUT);
    if (gen !== this.generation) return;
    const info = parseSdp(pc.localDescription!.sdp);
    if (!info.candidates.length) {
      throw new SignalError('No network route was found. Check that you are online (Wi-Fi or mobile data), then try again.');
    }
    this.mine = describeRoutes(info.candidates);
    this.watch(pc);
    const code = encodeSignal({ ...info, kind, callId: this.callId, name: this.getName(), created: Date.now() });
    this.set({
      code,
      candidateTypes: [...new Set(info.candidates.map((c) => c.type))],
      phase: kind === 'offer' ? 'awaiting-answer' : 'awaiting-peer',
    });
  }

  // ───────────────────────── connection ─────────────────────────

  /** Refreshes the connection report until the call connects. */
  private watch(pc: RTCPeerConnection) {
    const sample = async () => {
      if (pc !== this.pc || this.state.connectedAt) return;
      let sent = 0, answered = 0, received = 0, pairs = 0;
      try {
        (await pc.getStats()).forEach((r) => {
          if (r.type !== 'candidate-pair') return;
          pairs++;
          sent += r.requestsSent ?? 0;
          answered += r.responsesReceived ?? 0;
          received += r.requestsReceived ?? 0;
        });
      } catch {
        /* statistics are optional */
      }
      if (pc !== this.pc || this.state.connectedAt) return;
      const stun = this.getSettings().stunEnabled ? 'on' : 'off';
      this.set({
        diag: [
          `alo report (${this.state.role}), STUN ${stun}`,
          navigator.userAgent,
          `My routes: ${this.mine || 'none'}`,
          `Their routes: ${this.theirs || 'not received yet'}`,
          `ICE: ${pc.iceConnectionState}, connection: ${pc.connectionState}, channel: ${this.channel?.readyState ?? 'none'}`,
          `Checks: pairs ${pairs}, sent ${sent}, answered ${answered}, received ${received}`,
        ].join('\n'),
      });
      this.timer('watch', 2000, () => void sample());
    };
    void sample();
  }

  private attachChannel(channel: RTCDataChannel) {
    this.channel = channel;
    channel.onopen = () => {
      clearTimeout(this.timers.connect);
      this.send({ t: 'hello', name: this.getName() });
      this.set({ phase: 'connected', connectedAt: this.state.connectedAt || Date.now(), code: '' });
      this.keepAwake();
      if (this.state.role === 'caller') this.enqueue(() => this.offerMedia());
    };
    channel.onmessage = (e) => {
      let msg: Message;
      try {
        msg = JSON.parse(e.data);
      } catch {
        return;
      }
      this.enqueue(() => this.onMessage(msg));
    };
    channel.onclose = () => {
      if (this.channel === channel && this.active) this.end(this.state.connectedAt ? 'peer-left' : 'no-route');
    };
  }

  private enqueue(job: () => unknown) {
    const gen = this.generation;
    this.queue = this.queue
      .then(() => (gen === this.generation ? job() : undefined))
      .catch((e) => {
        console.error(e);
        this.set({ notice: 'Something went wrong while updating the call.' });
      });
  }

  private send(msg: Message) {
    if (this.channel?.readyState === 'open') this.channel.send(JSON.stringify(msg));
  }

  /** Caller creates exactly one audio and one video transceiver; later changes use replaceTrack. */
  private async offerMedia(iceRestart = false) {
    const pc = this.pc!;
    if (!pc.getTransceivers().length) {
      pc.addTransceiver(this.mic ?? 'audio', { direction: 'sendrecv' });
      pc.addTransceiver('video', { direction: 'sendrecv' });
    }
    await pc.setLocalDescription(await pc.createOffer({ iceRestart }));
    this.send({ t: 'sdp', sdp: pc.localDescription!.toJSON() });
  }

  private async onMessage(msg: Message) {
    const pc = this.pc;
    if (!pc) return;
    switch (msg.t) {
      case 'hello':
        this.set({ peerName: cleanName(String(msg.name)) || 'Guest' });
        break;
      case 'sdp':
        await pc.setRemoteDescription(msg.sdp);
        if (msg.sdp.type === 'offer') {
          for (const t of pc.getTransceivers()) {
            t.direction = 'sendrecv';
            const kind = t.receiver.track.kind;
            await t.sender.replaceTrack(kind === 'audio' ? this.mic : (this.screen ?? this.camera));
          }
          await pc.setLocalDescription(await pc.createAnswer());
          this.send({ t: 'sdp', sdp: pc.localDescription!.toJSON() });
        }
        await this.applyQuality();
        this.sendState();
        break;
      case 'ice':
        await pc.addIceCandidate(msg.candidate).catch(() => {});
        break;
      case 'state':
        this.set({ peer: { muted: !!msg.muted, video: !!msg.video, screen: !!msg.screen } });
        if (msg.video || msg.screen) this.usedVideo = true;
        break;
      case 'bye':
        this.end('peer-left');
        break;
    }
  }

  private onConnectionState(pc: RTCPeerConnection) {
    if (pc !== this.pc) return;
    const s = pc.connectionState;
    this.set({ connectionState: s });
    if (s === 'connected') {
      clearTimeout(this.timers.reconnect);
      if (this.state.phase === 'reconnecting') this.set({ phase: 'connected', notice: '' });
    } else if ((s === 'disconnected' || s === 'failed') && this.state.connectedAt) {
      if (this.state.phase !== 'reconnecting') {
        this.set({ phase: 'reconnecting' });
        this.timer('reconnect', RECONNECT_TIMEOUT, () => this.end('lost'));
      }
      if (s === 'failed') this.retry();
    } else if (s === 'failed' && this.state.phase === 'connecting') {
      this.end('no-route');
    }
    // While a joiner is still waiting for the caller to paste the answer, "failed" is not
    // final: checks from the caller can still arrive and revive the connection.
  }

  /** ICE restart through the data channel. It only succeeds if that channel can still deliver. */
  retry() {
    if (!this.pc || !this.state.connectedAt || !this.active) return;
    if (this.state.role === 'caller') {
      if (this.pc.signalingState === 'stable') this.enqueue(() => this.offerMedia(true));
    } else {
      this.set({ notice: 'Waiting for the network to come back…' });
    }
  }

  // ───────────────────────── media controls ─────────────────────────

  private sender(kind: 'audio' | 'video') {
    return this.pc?.getTransceivers().find((t) => t.receiver.track.kind === kind)?.sender;
  }

  private sendState() {
    this.send({ t: 'state', muted: this.state.muted || !this.state.hasMic, video: this.state.videoOn, screen: this.state.sharing });
  }

  async toggleMute() {
    if (!this.mic || this.mic.readyState === 'ended') {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        this.mic = stream.getAudioTracks()[0];
        await this.sender('audio')?.replaceTrack(this.mic);
        this.set({ hasMic: true, muted: false, notice: '' });
        await this.applyQuality();
      } catch (e) {
        this.set({ notice: mediaError(e, 'microphone') });
      }
    } else {
      const muted = !this.state.muted;
      this.mic.enabled = !muted;
      this.set({ muted });
    }
    this.sendState();
  }

  get micLabel() {
    return this.mic?.label ?? '';
  }

  /** Swaps the microphone, keeping mute state. On Android this also moves the call audio. */
  async useMicrophone(deviceId: string): Promise<void> {
    if (!this.active) return;
    const gen = this.generation;
    const open = (id?: string) =>
      navigator.mediaDevices.getUserMedia({
        audio: { ...(id ? { deviceId: { exact: id } } : {}), echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
    const previous = this.mic?.getSettings().deviceId;
    // Android only moves the audio route once the old input has been fully released,
    // so detach it from the call, stop it, and give the system a moment.
    if (this.mic) {
      this.mic.onended = null;
      await this.sender('audio')?.replaceTrack(null);
      this.mic.stop();
      await new Promise((r) => setTimeout(r, 500));
      if (gen !== this.generation) return;
    }
    let failure: unknown;
    const stream = await open(deviceId).catch((e) => {
      failure = e;
      return open(previous).catch(() => null);
    });
    if (gen !== this.generation) return void stream?.getTracks().forEach((t) => t.stop());
    this.mic = stream?.getAudioTracks()[0] ?? null;
    if (this.mic) {
      this.mic.enabled = !this.state.muted;
      this.mic.onended = () => this.set({ hasMic: false, muted: true, notice: 'The microphone stopped. Tap the mic button to restart it.' });
    }
    await this.sender('audio')?.replaceTrack(this.mic);
    this.set({ hasMic: !!this.mic });
    await this.applyQuality();
    this.sendState();
    if (failure) throw failure;
  }

  private async openCamera(facing: 'user' | 'environment', deviceId?: string) {
    const q = effectiveQuality(this.getSettings());
    const stream = await navigator.mediaDevices.getUserMedia({
      video: {
        ...(deviceId ? { deviceId: { exact: deviceId } } : { facingMode: { ideal: facing } }),
        width: { ideal: Math.round((q.resolution * 16) / 9) },
        height: { ideal: q.resolution },
        frameRate: { ideal: q.fps },
      },
    });
    return stream.getVideoTracks()[0];
  }

  private showLocal(track: MediaStreamTrack | null) {
    this.localStream = track ? new MediaStream([track]) : null;
  }

  private stopCamera() {
    if (this.camera) {
      this.camera.onended = null;
      this.camera.stop();
      this.camera = null;
    }
  }

  private async useCamera(track: MediaStreamTrack) {
    this.camera = track;
    this.usedVideo = true;
    track.onended = () => void this.setVideo(false);
    await this.sender('video')?.replaceTrack(track);
    this.showLocal(track);
  }

  async setVideo(on: boolean) {
    if (this.state.videoBusy || this.state.sharing || !this.active) return;
    const gen = this.generation;
    this.set({ videoBusy: true, notice: '' });
    try {
      if (on) {
        const track = await this.openCamera(this.state.facing);
        if (gen !== this.generation) return track.stop();
        await this.useCamera(track);
        const devices = await navigator.mediaDevices.enumerateDevices();
        this.set({ videoOn: true, cameraCount: devices.filter((d) => d.kind === 'videoinput').length });
        await this.applyQuality();
      } else {
        await this.sender('video')?.replaceTrack(null);
        this.stopCamera();
        this.showLocal(null);
        this.set({ videoOn: false });
      }
    } catch (e) {
      this.set({ notice: mediaError(e, 'camera') });
    } finally {
      if (gen === this.generation) {
        this.set({ videoBusy: false });
        this.sendState();
      }
    }
  }

  async switchCamera() {
    if (!this.camera || this.state.videoBusy || this.state.sharing) return;
    const gen = this.generation;
    this.set({ videoBusy: true });
    const oldId = this.camera.getSettings().deviceId;
    const facing = this.state.facing === 'user' ? 'environment' : 'user';
    try {
      const cams = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'videoinput');
      const mobileFacing = !!this.camera.getSettings().facingMode;
      const next = cams[(cams.findIndex((c) => c.deviceId === oldId) + 1) % cams.length];
      this.stopCamera(); // iOS cannot open two cameras at once
      let track: MediaStreamTrack;
      try {
        track = await this.openCamera(facing, mobileFacing ? undefined : next?.deviceId);
      } catch {
        track = await this.openCamera(this.state.facing, oldId);
        this.set({ notice: 'Could not switch cameras.' });
      }
      if (gen !== this.generation) return track.stop();
      await this.useCamera(track);
      this.set({ facing: track.getSettings().facingMode === 'environment' ? 'environment' : 'user' });
      await this.applyQuality();
    } catch (e) {
      this.set({ notice: mediaError(e, 'camera'), videoOn: false });
      this.showLocal(null);
    } finally {
      if (gen === this.generation) {
        this.set({ videoBusy: false });
        this.sendState();
      }
    }
  }

  private resumeCamera = false;

  async startShare() {
    if (!features.screenShare || this.state.sharing || !this.sender('video')) return;
    const gen = this.generation;
    try {
      const q = SCREEN[effectiveQuality(this.getSettings()).screen];
      const stream = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: { ideal: q.fps } }, audio: false });
      const track = stream.getVideoTracks()[0];
      if (gen !== this.generation) return track.stop();
      this.resumeCamera = this.state.videoOn;
      this.screen = track;
      track.onended = () => void this.stopShare(); // browser's own "Stop sharing" bar
      await this.sender('video')!.replaceTrack(track);
      this.stopCamera();
      this.showLocal(track);
      this.usedVideo = true;
      this.set({ sharing: true, videoOn: false, notice: '' });
      await this.applyQuality();
      this.sendState();
    } catch (e) {
      if ((e as DOMException).name !== 'NotAllowedError') this.set({ notice: 'Screen sharing could not start in this browser.' });
    }
  }

  async stopShare() {
    if (!this.screen) return;
    this.screen.onended = null;
    this.screen.stop();
    this.screen = null;
    await this.sender('video')?.replaceTrack(null);
    this.showLocal(null);
    this.set({ sharing: false });
    this.sendState();
    if (this.resumeCamera) await this.setVideo(true);
  }

  /** Applies only what the user selected. Browsers may still adapt to poor networks on their own. */
  async applyQuality() {
    const q = effectiveQuality(this.getSettings());
    const screenQ = SCREEN[q.screen];
    const audio = this.sender('audio');
    if (audio) await setEncoding(audio, { maxBitrate: AUDIO_BITRATE[q.audio] });
    const video = this.sender('video');
    const track = this.screen ?? this.camera;
    if (!video || !track) return;
    const target = this.screen ? screenQ.height : q.resolution;
    const fps = this.screen ? screenQ.fps : q.fps;
    if (!this.screen) {
      await track
        .applyConstraints({ width: { ideal: Math.round((target * 16) / 9) }, height: { ideal: target }, frameRate: { ideal: fps } })
        .catch(() => {});
    }
    const { width = 0, height = 0 } = track.getSettings();
    const short = Math.min(width, height) || target;
    await setEncoding(video, {
      maxBitrate: this.screen ? screenQ.bitrate : VIDEO_BITRATE[target],
      maxFramerate: fps,
      scaleResolutionDownBy: Math.max(1, short / target),
    });
  }

  // ───────────────────────── ending ─────────────────────────

  hangUp() {
    if (!this.active) return;
    this.send({ t: 'bye' });
    this.end(this.state.connectedAt ? 'you-left' : 'cancelled');
  }

  private end(reason: 'you-left' | 'peer-left' | 'cancelled' | 'no-route' | 'lost') {
    if (!this.active) return;
    const text = {
      'you-left': 'You ended the call.',
      'peer-left': `${this.state.peerName || 'The other person'} left the call.`,
      cancelled: 'Connection setup cancelled.',
      'no-route':
        'A direct connection could not be made. Your networks or firewalls may block it. Try putting both devices on the same Wi-Fi, or check that STUN is on in Settings on both devices, then start a new call with fresh codes.',
      lost: 'The connection was lost and could not be restored. Start a new call and exchange fresh codes.',
    }[reason];
    const status: HistoryEntry['status'] =
      reason === 'no-route' ? 'failed' : reason === 'lost' ? 'dropped' : this.state.connectedAt ? 'completed' : 'cancelled';
    this.record(status);
    const endedAt = Date.now();
    // Give a queued "bye" a moment to leave before closing the transport.
    this.teardown(reason === 'you-left' ? 250 : 0);
    this.set({ phase: 'ended', endReason: text, endedAt, code: '', sharing: false, videoOn: false });
  }

  private fail(e: unknown) {
    this.record('failed');
    this.teardown();
    const msg = e instanceof SignalError ? e.message : `The connection could not be set up (${(e as Error).message}).`;
    this.set({ phase: 'idle', error: msg, code: '' });
  }

  private record(status: HistoryEntry['status']) {
    if (this.recorded) return;
    this.recorded = true;
    const { connectedAt, peerName } = this.state;
    addHistory({
      id: this.callId,
      name: peerName || 'No answer',
      date: Date.now(),
      duration: connectedAt ? Math.round((Date.now() - connectedAt) / 1000) : 0,
      type: this.usedVideo ? 'video' : 'voice',
      status,
    });
  }

  reset() {
    this.teardown();
    this.state = initial();
    this.set({});
  }

  private teardown(closeDelay = 0) {
    this.generation++;
    Object.values(this.timers).forEach(clearTimeout);
    this.queue = Promise.resolve();
    this.stopCamera();
    for (const t of [this.mic, this.screen]) {
      if (t) {
        t.onended = null;
        t.stop();
      }
    }
    this.mic = this.screen = null;
    this.localStream = null;
    for (const s of [this.remoteAudio, this.remoteVideo]) s.getTracks().forEach((t) => s.removeTrack(t));
    const { pc, channel } = this;
    this.pc = this.channel = null;
    if (channel) channel.onopen = channel.onmessage = channel.onclose = null;
    if (pc) {
      pc.onconnectionstatechange = pc.oniceconnectionstatechange = pc.onicecandidate = pc.ontrack = pc.ondatachannel = null;
      if (closeDelay) setTimeout(() => pc.close(), closeDelay);
      else pc.close();
    }
    this.wakeLock?.release().catch(() => {});
    this.wakeLock = null;
  }

  private timer(key: string, ms: number, fn: () => void) {
    clearTimeout(this.timers[key]);
    this.timers[key] = setTimeout(fn, ms);
  }

  private async keepAwake() {
    try {
      this.wakeLock = await (navigator as any).wakeLock?.request('screen');
    } catch {
      /* optional */
    }
  }
}

async function setEncoding(sender: RTCRtpSender, values: RTCRtpEncodingParameters) {
  try {
    const p = sender.getParameters();
    if (!p.encodings?.length) return;
    Object.assign(p.encodings[0], values);
    await sender.setParameters(p);
  } catch {
    /* not supported by this browser */
  }
}

export function describeRoutes(list: { type: string; address: string }[]): string {
  const counts = new Map<string, number>();
  for (const c of list) {
    const form = c.address.endsWith('.local') ? 'hidden-local' : c.address.includes(':') ? 'IPv6' : 'IPv4';
    const key = `${c.type}/${form}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return [...counts].map(([k, n]) => `${k} x${n}`).join(', ');
}

/** Waits for all candidates, since a manual code cannot be updated after it is sent. */
export function waitForIce(pc: RTCPeerConnection, timeout: number): Promise<void> {
  return new Promise((resolve) => {
    if (pc.iceGatheringState === 'complete') return resolve();
    const done = () => {
      clearTimeout(t);
      pc.removeEventListener('icegatheringstatechange', check);
      resolve();
    };
    const check = () => pc.iceGatheringState === 'complete' && done();
    const t = setTimeout(done, timeout);
    pc.addEventListener('icegatheringstatechange', check);
  });
}

export function mediaError(e: unknown, device: 'microphone' | 'camera'): string {
  const name = (e as DOMException)?.name;
  if (name === 'NotAllowedError' || name === 'SecurityError') {
    return `Access to your ${device} is blocked. Allow it in your browser's site settings (on iPhone: tap "aA" or the page menu in Safari, then Website Settings), then try again.`;
  }
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return `No usable ${device} was found on this device.`;
  if (name === 'NotReadableError') return `Your ${device} is being used by another app. Close it and try again.`;
  if (!navigator.mediaDevices) return 'This browser cannot access media here. Open alo over HTTPS in Safari, Chrome, Edge or Firefox.';
  return `Your ${device} could not be started.`;
}
