import { ReactNode, useEffect, useRef, useState } from 'react';
import QRCode from 'qrcode';
import jsQR from 'jsqr';
import { Icon } from './icons';
import { features } from '../lib/features';
import { mediaError } from '../lib/call';

export const appUrl = () => location.origin + location.pathname;

export function Header({ title, onBack }: { title: string; onBack: () => void }) {
  return (
    <header className="bar">
      <button className="icon-btn" onClick={onBack} aria-label="Back">
        <Icon name="back" />
      </button>
      <h1>{title}</h1>
      <span className="spacer" />
    </header>
  );
}

export function Steps({ labels, current }: { labels: string[]; current: number }) {
  return (
    <ol className="steps">
      {labels.map((l, i) => (
        <li key={l} className={i < current ? 'done' : i === current ? 'now' : ''} aria-current={i === current ? 'step' : undefined}>
          <span>{i < current ? <Icon name="check" size={14} /> : i + 1}</span>
          {l}
        </li>
      ))}
    </ol>
  );
}

export function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  useEffect(() => {
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', esc);
    return () => window.removeEventListener('keydown', esc);
  }, [onClose]);
  return (
    <div className="modal-back" onClick={onClose}>
      <div className="modal glass" role="dialog" aria-modal="true" aria-label={title} onClick={(e) => e.stopPropagation()}>
        <div className="row between">
          <h2>{title}</h2>
          <button className="btn small" onClick={onClose}>Done</button>
        </div>
        {children}
      </div>
    </div>
  );
}

export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand('copy');
    area.remove();
    return ok;
  }
}

export function Report({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  if (!text) return null;
  return (
    <details className="fine">
      <summary>Not connecting? Connection details</summary>
      <textarea className="code" readOnly rows={8} value={text} aria-label="Connection details" />
      <button className="btn small" onClick={async () => setCopied(await copyText(text))}>
        {copied ? 'Copied' : 'Copy details'}
      </button>
      <p>This has no IP addresses or call codes.</p>
    </details>
  );
}

/** Outgoing code: copy, share and QR. Invite codes travel as a link that opens alo. */
export function CodeOut({ code, kind }: { code: string; kind: 'invite' | 'answer' }) {
  const [copied, setCopied] = useState('');
  const [qr, setQr] = useState('');
  const [showQr, setShowQr] = useState(false);
  const link = `${appUrl()}#c=${code}`;

  useEffect(() => {
    setQr('');
    QRCode.toDataURL(kind === 'invite' ? link : code, { errorCorrectionLevel: 'L', margin: 3, width: 720 })
      .then(setQr)
      .catch(() => setQr('error'));
  }, [code, kind, link]);

  const copy = async (what: string, text: string) => {
    setCopied((await copyText(text)) ? what : 'failed');
    setTimeout(() => setCopied(''), 2500);
  };
  const share = () =>
    navigator
      .share({
        text:
          kind === 'invite'
            ? `Join my alo call. Open this link, then send me the answer code it gives you:\n${link}`
            : code,
      })
      .catch(() => {});

  return (
    <div className="stack">
      <textarea className="code" readOnly value={code} rows={4} aria-label={`Your ${kind} code`} data-testid="code-out" onFocus={(e) => e.target.select()} />
      <div className="grid2">
        <button className="btn primary" onClick={() => copy('code', code)}>
          <Icon name={copied === 'code' ? 'check' : 'copy'} size={18} />
          {copied === 'code' ? 'Copied' : 'Copy code'}
        </button>
        {features.share ? (
          <button className="btn" onClick={share}>
            <Icon name="share" size={18} /> Share
          </button>
        ) : (
          kind === 'invite' && (
            <button className="btn" onClick={() => copy('link', link)}>
              <Icon name="share" size={18} /> {copied === 'link' ? 'Copied' : 'Copy as link'}
            </button>
          )
        )}
        <button className="btn wide" onClick={() => setShowQr(true)}>
          <Icon name="qr" size={18} /> Show QR code
        </button>
      </div>
      {copied === 'failed' && <p className="error">Copy was blocked. Select the code above and copy it yourself.</p>}
      {showQr && (
        <Modal title="Scan this" onClose={() => setShowQr(false)}>
          {qr && qr !== 'error' ? <img className="qr" src={qr} alt={`QR code for your ${kind} code`} /> : <p>{qr ? 'This code is too large for a QR code. Use Copy instead.' : 'Drawing…'}</p>}
          <p className="muted">
            {kind === 'invite' ? 'Point the other phone’s camera at it, or use “Scan QR” inside alo.' : 'On the caller’s device, tap “Scan QR” and point the camera here.'}
          </p>
        </Modal>
      )}
    </div>
  );
}

/** Incoming code: type, paste or scan. */
export function CodeIn(props: { value: string; onChange: (v: string) => void; label: string; error: string }) {
  const [scan, setScan] = useState(false);
  const [note, setNote] = useState('');
  const paste = async () => {
    try {
      props.onChange(await navigator.clipboard.readText());
      setNote('');
    } catch {
      setNote('Paste was blocked. Press and hold inside the box, then choose Paste.');
    }
  };
  return (
    <div className="stack">
      <textarea
        className="code"
        rows={4}
        value={props.value}
        onChange={(e) => props.onChange(e.target.value)}
        placeholder="ALO1.…"
        aria-label={props.label}
        data-testid="code-in"
        spellCheck={false}
        autoCapitalize="off"
        autoCorrect="off"
      />
      <div className="grid2">
        {features.clipboardRead && (
          <button className="btn" onClick={paste}>
            <Icon name="copy" size={18} /> Paste
          </button>
        )}
        {features.media && (
          <button className="btn" onClick={() => setScan(true)}>
            <Icon name="qr" size={18} /> Scan QR
          </button>
        )}
      </div>
      {note && <p className="muted">{note}</p>}
      {props.error && <p className="error" role="alert">{props.error}</p>}
      {scan && (
        <Scanner
          onClose={() => setScan(false)}
          onResult={(text) => {
            props.onChange(text);
            setScan(false);
          }}
        />
      )}
    </div>
  );
}

function Scanner({ onResult, onClose }: { onResult: (s: string) => void; onClose: () => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const result = useRef(onResult);
  result.current = onResult;
  const [error, setError] = useState('');

  useEffect(() => {
    let stream: MediaStream | undefined;
    let timer = 0;
    let stopped = false;
    const canvas = document.createElement('canvas');
    const tick = () => {
      const v = video.current;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (v && ctx && v.videoWidth) {
        const scale = Math.min(1, 900 / v.videoWidth);
        canvas.width = v.videoWidth * scale;
        canvas.height = v.videoHeight * scale;
        ctx.drawImage(v, 0, 0, canvas.width, canvas.height);
        const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
        const found = jsQR(img.data, img.width, img.height);
        if (found?.data.includes('ALO')) return result.current(found.data);
      }
      timer = window.setTimeout(tick, 200);
    };
    navigator.mediaDevices
      .getUserMedia({ video: { facingMode: { ideal: 'environment' } } })
      .then(async (s) => {
        if (stopped) return s.getTracks().forEach((t) => t.stop());
        stream = s;
        video.current!.srcObject = s;
        await video.current!.play().catch(() => {});
        tick();
      })
      .catch((e) => setError(mediaError(e, 'camera')));
    return () => {
      stopped = true;
      clearTimeout(timer);
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, []);

  return (
    <Modal title="Scan QR code" onClose={onClose}>
      {error ? <p className="error">{error}</p> : <video ref={video} className="scanner" playsInline muted />}
      <p className="muted">The camera is only used to read the code.</p>
    </Modal>
  );
}
