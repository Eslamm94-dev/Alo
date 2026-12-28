import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { CallSession } from '../lib/call';
import { decodeSignal } from '../lib/signaling';
import { clearHistory, loadHistory, loadSettings, saveName, saveSettings, sessionIdentity, Settings } from '../lib/store';
import { features, isIOS } from '../lib/features';
import { cleanName } from '../lib/signaling';
import { Icon } from './icons';
import { appUrl, CodeIn, CodeOut, copyText, Header, Steps } from './common';
import { CallScreen, formatDuration } from './Call';
import { NetworkFields, QualityFields } from './SettingsPanel';

type Page = 'home' | 'start' | 'join' | 'history' | 'settings' | 'privacy' | 'invite';

export default function App() {
  const [identity, setIdentity] = useState(sessionIdentity);
  const [settings, setSettings] = useState<Settings>(loadSettings);
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const nameRef = useRef(identity.name);
  nameRef.current = cleanName(identity.name) || 'Guest';

  const [call] = useState(() => new CallSession(() => settingsRef.current, () => nameRef.current));
  const state = useSyncExternalStore(call.subscribe, call.snapshot);

  const [page, setPage] = useState<Page>('home');
  const [offerIn, setOfferIn] = useState('');
  const [answerIn, setAnswerIn] = useState('');
  const [inputError, setInputError] = useState('');
  const [banner, setBanner] = useState('');
  const [host, setHost] = useState('');

  const updateSettings = useCallback(
    (patch: Partial<Settings>) => {
      const next = { ...settingsRef.current, ...patch };
      settingsRef.current = next;
      saveSettings(next);
      setSettings(next);
      void call.applyQuality();
    },
    [call],
  );

  // ── audio playback ──
  const audio = useRef<HTMLAudioElement>(null);
  const [blocked, setBlocked] = useState(false);
  const [outputs, setOutputs] = useState<MediaDeviceInfo[]>([]);
  const [outputId, setOutputId] = useState('default');
  const remoteAudioIds = call.remoteAudio.getTracks().map((t) => t.id).join();
  const playAudio = useCallback(() => {
    audio.current
      ?.play()
      .then(() => setBlocked(false))
      .catch((e) => e.name === 'NotAllowedError' && setBlocked(true));
  }, []);
  useEffect(() => {
    const el = audio.current!;
    if (!remoteAudioIds) {
      el.srcObject = null;
      setBlocked(false);
      return;
    }
    el.srcObject = new MediaStream(call.remoteAudio.getTracks());
    playAudio();
  }, [remoteAudioIds, call, playAudio]);
  useEffect(() => {
    if (state.phase !== 'connected' || !features.audioOutput) return;
    navigator.mediaDevices?.enumerateDevices().then((d) => setOutputs(d.filter((x) => x.kind === 'audiooutput' && x.deviceId)));
  }, [state.phase]);
  const chooseOutput = async (id: string) => {
    try {
      await (audio.current as any).setSinkId(id === 'default' ? '' : id);
      setOutputId(id);
    } catch {
      /* the device disappeared */
    }
  };

  // ── links: #c=<code> and #invite=<name> ──
  useEffect(() => {
    const read = () => {
      const hash = location.hash.slice(1);
      if (!hash) return;
      history.replaceState(null, '', location.pathname + location.search);
      if (hash.startsWith('invite')) {
        setHost(cleanName(new URLSearchParams(hash).get('invite') ?? ''));
        setPage('invite');
      } else if (hash.startsWith('c=')) {
        const code = hash.slice(2);
        try {
          const signal = decodeSignal(code);
          if (signal.kind === 'offer' && !call.active) {
            call.reset();
            setOfferIn(code);
            setPage('join');
          } else {
            setBanner(
              signal.kind === 'answer'
                ? 'That is an answer code. Copy it and paste it in the tab where you started the call.'
                : 'Finish your current call before joining another.',
            );
          }
        } catch (e) {
          setBanner((e as Error).message);
        }
      }
    };
    read();
    window.addEventListener('hashchange', read);
    return () => window.removeEventListener('hashchange', read);
  }, [call]);

  // Warn before leaving mid-setup: a reload destroys the pending connection.
  useEffect(() => {
    if (!call.active) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [state.phase, call]);

  // ── PWA install ──
  const [installer, setInstaller] = useState<any>(null);
  useEffect(() => {
    const save = (e: Event) => {
      e.preventDefault();
      setInstaller(e);
    };
    window.addEventListener('beforeinstallprompt', save);
    return () => window.removeEventListener('beforeinstallprompt', save);
  }, []);

  const go = (p: Page) => {
    setInputError('');
    setBanner('');
    if (!call.active) call.reset();
    setPage(p);
  };
  const leave = () => {
    call.hangUp();
    call.reset();
    setAnswerIn('');
    setOfferIn('');
    setInputError('');
    setPage('home');
  };

  const start = (withMic = true) => {
    playAudio(); // unlock playback while we still have the tap
    setAnswerIn('');
    setInputError('');
    setPage('start');
    void call.startCall(withMic);
  };
  const join = (withMic = true) => {
    playAudio();
    setInputError('');
    call.joinCall(offerIn, withMic).catch((e) => setInputError(e.message));
  };
  const connect = () => {
    playAudio();
    setInputError('');
    call.acceptAnswer(answerIn).catch((e) => setInputError(e.message));
  };

  const setName = (name: string) => {
    setIdentity({ ...identity, name });
    saveName(identity.id, name);
  };

  const inCall = state.phase === 'connected' || state.phase === 'reconnecting';
  const stunNote = state.code && (
    <p className="fine">
      {state.candidateTypes.includes('srflx')
        ? 'This code can try to connect across networks. Strict firewalls can still block it.'
        : 'This code is best for two devices on the same Wi-Fi. For different networks, enable optional STUN in Settings on both devices, then start again.'}
    </p>
  );

  function content() {
    if (!features.webrtc || !features.media) {
      return (
        <main className="page">
          <h1 className="logo">alo<i>.</i></h1>
          <div className="card glass">
            <h2>This browser can’t make calls</h2>
            <p>Open alo over HTTPS in a current version of Safari, Chrome, Edge or Firefox. Browsers built into messaging apps often don’t work.</p>
          </div>
        </main>
      );
    }
    if (inCall) {
      return <CallScreen call={call} state={state} settings={settings} onSettings={updateSettings} outputs={outputs} outputId={outputId} onOutput={chooseOutput} />;
    }
    if (state.phase === 'ended') {
      const failed = !state.connectedAt && state.endReason.startsWith('A direct');
      return (
        <main className="page center">
          <div className="card glass">
            <h2>{failed ? 'Couldn’t connect' : 'Call ended'}</h2>
            <p>{state.endReason}</p>
            {state.connectedAt > 0 && <p className="big">{formatDuration(Math.round((state.endedAt - state.connectedAt) / 1000))}</p>}
            <button className="btn primary wide" onClick={() => { leave(); if (state.role === 'caller') start(); else setPage('join'); }}>
              {state.role === 'caller' ? 'Start a new call' : 'Enter a new invite code'}
            </button>
            {failed && <button className="btn wide" onClick={() => { leave(); setPage('settings'); }}>Open Settings</button>}
            <button className="btn ghost wide" onClick={leave}>Home</button>
          </div>
        </main>
      );
    }

    if (page === 'start') {
      return (
        <main className="page">
          <Header title="Start a call" onBack={leave} />
          <Steps labels={['Send invite', 'Enter answer', 'Talk']} current={state.phase === 'connecting' ? 2 : answerIn ? 1 : 0} />
          {state.phase === 'preparing' && <Waiting text="Allow the microphone if asked. Preparing your invite…" />}
          {state.phase === 'idle' && state.error && (
            <Problem message={state.error} onRetry={() => start()} onSkip={() => start(false)} />
          )}
          {state.phase === 'awaiting-answer' && (
            <>
              <section className="card glass">
                <h2>1. Send this invite</h2>
                <p>Send it to one person through any chat app. Keep this screen open: closing or reloading it cancels the invite.</p>
                <CodeOut code={state.code} kind="invite" />
                {stunNote}
              </section>
              <section className="card glass">
                <h2>2. Enter their answer</h2>
                <p>They will send back an answer code. Put it here.</p>
                <CodeIn value={answerIn} onChange={(v) => { setAnswerIn(v); setInputError(''); }} label="Answer code" error={inputError} />
                <button className="btn primary wide" onClick={connect} disabled={!answerIn.trim()}>Connect</button>
              </section>
              <button className="btn ghost wide" onClick={leave}>Cancel call</button>
            </>
          )}
          {state.phase === 'connecting' && <Waiting text="Connecting directly to the other person…" onCancel={leave} />}
        </main>
      );
    }

    if (page === 'join') {
      return (
        <main className="page">
          <Header title="Join a call" onBack={leave} />
          <Steps labels={['Enter invite', 'Send answer', 'Talk']} current={state.phase === 'awaiting-peer' ? 1 : 0} />
          {state.phase === 'idle' && (
            <section className="card glass">
              <h2>Enter the invite</h2>
              <p>Paste the code or link the caller sent you.</p>
              <CodeIn value={offerIn} onChange={(v) => { setOfferIn(v); setInputError(''); }} label="Invite code" error={inputError} />
              <button className="btn primary wide" onClick={() => join()} disabled={!offerIn.trim()}>Create my answer</button>
              {state.error && <Problem message={state.error} onRetry={() => join()} onSkip={() => join(false)} />}
            </section>
          )}
          {state.phase === 'preparing' && <Waiting text="Allow the microphone if asked. Preparing your answer…" />}
          {state.phase === 'awaiting-peer' && (
            <>
              <section className="card glass">
                <h2>Send this back to {state.peerName}</h2>
                <p>The call starts by itself once they enter it. Keep this screen open.</p>
                <CodeOut code={state.code} kind="answer" />
                {stunNote}
              </section>
              <Waiting text={`Waiting for ${state.peerName} to enter your answer…`} onCancel={leave} />
            </>
          )}
        </main>
      );
    }

    if (page === 'history') return <HistoryPage onBack={() => go('home')} />;

    if (page === 'settings') {
      return (
        <main className="page">
          <Header title="Settings" onBack={() => go('home')} />
          <section className="card glass">
            <h2>Quality</h2>
            <QualityFields settings={settings} onChange={updateSettings} />
          </section>
          <section className="card glass">
            <h2>Connection</h2>
            <NetworkFields settings={settings} onChange={updateSettings} />
          </section>
          <section className="card glass">
            <h2>Install</h2>
            {installer ? (
              <button className="btn wide" onClick={async () => { await installer.prompt(); setInstaller(null); }}>Install alo</button>
            ) : (
              <p>{isIOS ? 'In Safari, tap Share, then “Add to Home Screen”.' : 'If your browser supports installing, use “Install app” or “Add to Home screen” in its menu.'}</p>
            )}
            <p className="muted">Installing does not let calls reach you while alo is closed. There are no incoming-call notifications.</p>
          </section>
        </main>
      );
    }

    if (page === 'privacy') {
      return (
        <main className="page">
          <Header title="Privacy & how it works" onBack={() => go('home')} />
          <section className="card glass prose">
            <h2>Private by design</h2>
            <ul>
              <li>Audio and video travel directly between the two browsers, encrypted by WebRTC (DTLS-SRTP).</li>
              <li>No accounts, contacts, analytics, recording or server-side processing.</li>
              <li>Settings and call history stay in this browser.</li>
              <li>Encryption protects data in transit. The app running in your browser can still access your microphone and camera, so only use a copy of alo you trust.</li>
              <li>The host of this website (GitHub Pages) can see that you loaded the page.</li>
            </ul>
            <h2>Connection codes</h2>
            <ul>
              <li>A code contains your display name, network addresses (which can include your IP address) and keys for one call. Send it only to the person you want to call.</li>
              <li>Send it over a channel you trust. Someone who can change your codes could intercept the call.</li>
              <li>Every call needs a new invite and a new answer.</li>
            </ul>
            <h2>Limits</h2>
            <ul>
              <li>alo has no server, so it cannot ring anyone, show who is online or queue callers. Contact the person yourself and be there to exchange codes.</li>
              <li>A session ID is only a label. It cannot be used to find you.</li>
              <li>There is no TURN relay. Some networks, strict NATs and firewalls will block calls, and setup is slower than in a typical calling app.</li>
              <li>Changing networks mid-call may require new codes.</li>
            </ul>
          </section>
        </main>
      );
    }

    if (page === 'invite') {
      return (
        <main className="page">
          <Header title="Invitation" onBack={() => go('home')} />
          <section className="card glass prose">
            <h2>{host ? `${host} invited you to use alo` : 'You’ve been invited to alo'}</h2>
            <p>This link only opens the app. It does not call anyone or tell them you are here.</p>
            <ol>
              <li>Message {host || 'the person who sent this'} and agree on a time.</li>
              <li>They tap “Start a call” and send you a fresh invite code.</li>
              <li>You tap “Join a call”, paste it, and send back your answer code.</li>
            </ol>
            <button className="btn primary wide" onClick={() => go('join')}>I have an invite code</button>
          </section>
        </main>
      );
    }

    return <Home name={identity.name} id={identity.id} onName={setName} onStart={() => start()} go={go} />;
  }

  return (
    <>
      {banner && (
        <div className="banner glass" role="status">
          <span>{banner}</span>
          <button className="btn small" onClick={() => setBanner('')}>OK</button>
        </div>
      )}
      {content()}
      <audio ref={audio} autoPlay />
      {blocked && inCall && (
        <button className="btn primary hear" onClick={playAudio}>
          <Icon name="speaker" size={18} /> Tap to hear {state.peerName}
        </button>
      )}
    </>
  );
}

function Home(props: { name: string; id: string; onName: (n: string) => void; onStart: () => void; go: (p: Page) => void }) {
  const [copied, setCopied] = useState('');
  const copy = async (what: string, text: string) => {
    if (await copyText(text)) setCopied(what);
    setTimeout(() => setCopied(''), 2000);
  };
  return (
    <main className="page home">
      <div className="hero">
        <h1 className="logo">alo<i>.</i></h1>
        <p>Direct, private calls between two browsers.</p>
      </div>
      <button className="action primary" onClick={props.onStart}>
        <Icon name="phone" size={26} />
        <span><b>Start a call</b><small>Create an invite and send it</small></span>
      </button>
      <button className="action glass" onClick={() => props.go('join')}>
        <Icon name="join" size={26} />
        <span><b>Join a call</b><small>I received an invite code</small></span>
      </button>
      <section className="card glass">
        <label className="field">
          <span>Your name for this session</span>
          <input type="text" value={props.name} maxLength={30} onChange={(e) => props.onName(e.target.value)} />
        </label>
        <div className="row between">
          <span className="muted">Session ID <code>{props.id}</code></span>
          <button className="btn small" onClick={() => copy('id', props.id)}>{copied === 'id' ? 'Copied' : 'Copy'}</button>
        </div>
        <p className="fine">This ID is only a label. It can’t be used to find or call you.</p>
        <button className="btn wide" onClick={() => copy('link', `${appUrl()}#invite=${encodeURIComponent(cleanName(props.name))}`)}>
          <Icon name="share" size={18} /> {copied === 'link' ? 'Link copied' : 'Copy “how to call me” link'}
        </button>
      </section>
      <nav className="links">
        <button onClick={() => props.go('history')}><Icon name="history" /> History</button>
        <button onClick={() => props.go('settings')}><Icon name="sliders" /> Settings</button>
        <button onClick={() => props.go('privacy')}><Icon name="shield" /> Privacy</button>
      </nav>
    </main>
  );
}

function HistoryPage({ onBack }: { onBack: () => void }) {
  const [items, setItems] = useState(loadHistory);
  return (
    <main className="page">
      <Header title="Call history" onBack={onBack} />
      {!items.length && <p className="muted empty">No calls yet. History stays on this device.</p>}
      {items.length > 0 && (
        <>
          <ul className="card glass history">
            {items.map((h) => (
              <li key={h.id + h.date}>
                <Icon name={h.type === 'video' ? 'video' : 'phone'} />
                <div>
                  <b>{h.name}</b>
                  <small>{new Date(h.date).toLocaleString('en', { dateStyle: 'medium', timeStyle: 'short' })}</small>
                </div>
                <div className="end">
                  <span>{h.duration ? formatDuration(h.duration) : '—'}</span>
                  <small>{h.type === 'video' ? 'Video' : 'Voice'} · {h.status}</small>
                </div>
              </li>
            ))}
          </ul>
          <button className="btn ghost wide" onClick={() => { if (confirm('Clear all call history?')) { clearHistory(); setItems([]); } }}>Clear history</button>
        </>
      )}
    </main>
  );
}

function Waiting({ text, onCancel }: { text: string; onCancel?: () => void }) {
  return (
    <div className="waiting" role="status">
      <span className="spinner" />
      <p>{text}</p>
      {onCancel && <button className="btn ghost" onClick={onCancel}>Cancel</button>}
    </div>
  );
}

function Problem({ message, onRetry, onSkip }: { message: string; onRetry: () => void; onSkip: () => void }) {
  const mic = /microphone/i.test(message);
  return (
    <div className="card glass problem" role="alert">
      <p>{message}</p>
      <button className="btn primary wide" onClick={onRetry}>Try again</button>
      {mic && <button className="btn wide" onClick={onSkip}>Continue without microphone</button>}
    </div>
  );
}
