import { useEffect, useRef, useState } from 'react';
import { CallSession, CallState } from '../lib/call';
import { Settings } from '../lib/store';
import { features } from '../lib/features';
import { Icon, IconName } from './icons';
import { Modal } from './common';
import { QualityFields } from './SettingsPanel';

export const formatDuration = (sec: number) => {
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = String(sec % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
};

function Video({ stream, className, mirrored }: { stream: MediaStream; className: string; mirrored?: boolean }) {
  const ref = useRef<HTMLVideoElement>(null);
  const ids = stream.getTracks().map((t) => t.id).join();
  useEffect(() => {
    const v = ref.current!;
    v.muted = true; // sound is played by the dedicated audio element
    v.srcObject = new MediaStream(stream.getTracks());
    v.play().catch(() => {});
  }, [stream, ids]);
  return <video ref={ref} className={`${className}${mirrored ? ' mirrored' : ''}`} autoPlay playsInline muted />;
}

function Control(props: { icon: IconName; label: string; onClick: () => void; active?: boolean; danger?: boolean; disabled?: boolean }) {
  return (
    <button className={`ctl${props.active ? ' active' : ''}${props.danger ? ' danger' : ''}`} onClick={props.onClick} disabled={props.disabled} aria-pressed={props.active}>
      <span>
        <Icon name={props.icon} size={24} />
      </span>
      <small>{props.label}</small>
    </button>
  );
}

export function CallScreen(props: {
  call: CallSession;
  state: CallState;
  settings: Settings;
  onSettings: (p: Partial<Settings>) => void;
  outputs: MediaDeviceInfo[];
  outputId: string;
  onOutput: (id: string) => void;
}) {
  const { call, state: s, settings } = props;
  const [now, setNow] = useState(Date.now());
  const [panel, setPanel] = useState<'' | 'quality' | 'speaker'>('');
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(t);
  }, []);

  const peer = s.peerName || 'Guest';
  const remoteVisible = (s.peer.video || s.peer.screen) && call.remoteVideo.getTracks().length > 0;
  const showVideo = remoteVisible || s.videoOn || s.sharing;
  const status =
    s.phase === 'reconnecting' ? (s.online ? 'Reconnecting…' : 'You are offline. Waiting for the network…') : formatDuration(Math.max(0, Math.floor((now - s.connectedAt) / 1000)));

  return (
    <main className={`call ${showVideo ? 'video-mode' : 'voice-mode'}`}>
      <div className="call-top">
        <span className={`pill ${s.phase === 'reconnecting' ? 'warn' : 'good'}`}>
          <i /> {s.phase === 'reconnecting' ? 'Connection interrupted' : 'Connected'}
        </span>
        <h1>{peer}</h1>
        <p data-testid="call-status">{status}</p>
      </div>

      <div className="stage">
        {remoteVisible ? (
          <Video stream={call.remoteVideo} className="remote" />
        ) : (
          <div className="identity">
            <div className="avatar">{peer.slice(0, 1).toUpperCase()}</div>
            {showVideo && <p className="muted">{peer}’s camera is off</p>}
          </div>
        )}
        {call.localStream && <Video stream={call.localStream} className={`local${s.sharing ? ' screen' : ''}`} mirrored={!s.sharing && s.facing === 'user'} />}
        <div className="badges">
          {s.peer.muted && <span className="pill">{peer} is muted</span>}
          {s.peer.screen && <span className="pill">{peer} is sharing their screen</span>}
          {s.sharing && <span className="pill good">You are sharing your screen</span>}
          {settings.lowData && <span className="pill">Low Data Mode</span>}
        </div>
      </div>

      {s.notice && <p className="notice" role="status">{s.notice}</p>}
      {s.phase === 'reconnecting' && (
        <div className="notice">
          <p>If it does not return within 30 seconds, the call ends and you will need to exchange new codes.</p>
          <button className="btn small" onClick={() => call.retry()}>Retry now</button>
        </div>
      )}

      <nav className="controls glass" aria-label="Call controls">
        <Control icon={s.muted || !s.hasMic ? 'micOff' : 'mic'} label={s.muted || !s.hasMic ? 'Unmute' : 'Mute'} active={s.muted || !s.hasMic} onClick={() => call.toggleMute()} />
        <Control icon={s.videoOn ? 'video' : 'videoOff'} label={s.videoOn ? 'Camera on' : 'Camera'} active={s.videoOn} disabled={s.videoBusy || s.sharing} onClick={() => call.setVideo(!s.videoOn)} />
        {s.videoOn && s.cameraCount > 1 && <Control icon="flip" label="Flip" disabled={s.videoBusy} onClick={() => call.switchCamera()} />}
        {features.screenShare ? (
          <Control icon="screen" label={s.sharing ? 'Stop share' : 'Share'} active={s.sharing} onClick={() => (s.sharing ? call.stopShare() : call.startShare())} />
        ) : (
          <Control icon="screen" label="No sharing" disabled onClick={() => {}} />
        )}
        {features.audioOutput && props.outputs.length > 1 && <Control icon="speaker" label="Speaker" onClick={() => setPanel('speaker')} />}
        <Control icon="sliders" label="Quality" onClick={() => setPanel('quality')} />
        <Control icon="end" label="End" danger onClick={() => call.hangUp()} />
      </nav>
      {!features.screenShare && <p className="fine">Screen sharing is not available in this browser. You can still watch a screen shared with you.</p>}

      {panel === 'quality' && (
        <Modal title="Quality" onClose={() => setPanel('')}>
          <QualityFields settings={settings} onChange={props.onSettings} />
        </Modal>
      )}
      {panel === 'speaker' && (
        <Modal title="Speaker" onClose={() => setPanel('')}>
          {props.outputs.map((d, i) => (
            <button key={d.deviceId} className={`btn wide${props.outputId === d.deviceId ? ' primary' : ''}`} onClick={() => props.onOutput(d.deviceId)}>
              {d.label || `Speaker ${i + 1}`}
            </button>
          ))}
        </Modal>
      )}
    </main>
  );
}
