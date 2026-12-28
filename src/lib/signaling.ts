/**
 * alo manual signaling format, version 1.
 *
 *   ALO1.<O|A>.<base64url(JSON payload)>.<crc32 hex>
 *
 * Instead of shipping a full SDP (several KB), the first negotiation carries only
 * what a data-channel connection needs: ICE credentials, the DTLS fingerprint and
 * ICE candidates. Audio and video are negotiated afterwards, inside the encrypted
 * data channel.
 */
export const PREFIX = 'ALO1';

export interface Signal {
  kind: 'offer' | 'answer';
  callId: string;
  name: string;
  created: number;
  ufrag: string;
  pwd: string;
  /** SHA-256 DTLS fingerprint, "AB:CD:..." */
  fingerprint: string;
  setup: 'actpass' | 'active' | 'passive';
  mid: string;
  candidates: Candidate[];
}

export interface Candidate {
  foundation: string;
  priority: number;
  address: string;
  port: number;
  type: 'host' | 'srflx' | 'prflx' | 'relay';
}

export class SignalError extends Error {}

const MAX_CANDIDATES = 10;

export function crc32(text: string): string {
  let crc = 0xffffffff;
  for (let i = 0; i < text.length; i++) {
    crc ^= text.charCodeAt(i);
    for (let k = 0; k < 8; k++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  return ((crc ^ 0xffffffff) >>> 0).toString(16).padStart(8, '0');
}

function b64url(bytes: Uint8Array): string {
  let s = '';
  bytes.forEach((b) => (s += String.fromCharCode(b)));
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function unb64url(text: string): Uint8Array {
  const s = atob(text.replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(s, (c) => c.charCodeAt(0));
}

export function parseSdp(sdp: string): Omit<Signal, 'kind' | 'callId' | 'name' | 'created'> {
  const get = (re: RegExp) => sdp.match(re)?.[1];
  const ufrag = get(/^a=ice-ufrag:(\S+)/m);
  const pwd = get(/^a=ice-pwd:(\S+)/m);
  const fingerprint = get(/^a=fingerprint:sha-256 (\S+)/im);
  const setup = get(/^a=setup:(actpass|active|passive)/m) as Signal['setup'] | undefined;
  const mid = get(/^a=mid:(\S+)/m) ?? '0';
  if (!ufrag || !pwd || !fingerprint || !setup) {
    throw new SignalError('This browser produced connection data that alo cannot read.');
  }

  const all: Candidate[] = [];
  for (const m of sdp.matchAll(/^a=candidate:(\S+) 1 (\S+) (\d+) (\S+) (\d+) typ (\S+)/gim)) {
    const [, foundation, transport, priority, address, port, type] = m;
    if (transport.toLowerCase() !== 'udp') continue;
    all.push({ foundation, priority: Number(priority), address, port: Number(port), type: type as Candidate['type'] });
  }
  // Keep the public (srflx/relay) candidates even when a device has many local interfaces.
  const rank = (c: Candidate) => (c.type === 'host' ? 1 : 0);
  const candidates = all.sort((a, b) => rank(a) - rank(b) || b.priority - a.priority).slice(0, MAX_CANDIDATES);
  return { ufrag, pwd, fingerprint: fingerprint.toUpperCase(), setup, mid, candidates };
}

export function buildSdp(s: Signal): string {
  const lines = [
    'v=0',
    'o=- 4611731400430051336 2 IN IP4 127.0.0.1',
    's=-',
    't=0 0',
    `a=group:BUNDLE ${s.mid}`,
    'a=msid-semantic: WMS',
    'm=application 9 UDP/DTLS/SCTP webrtc-datachannel',
    'c=IN IP4 0.0.0.0',
    ...s.candidates.map(
      (c) =>
        `a=candidate:${c.foundation} 1 udp ${c.priority} ${c.address} ${c.port} typ ${c.type}` +
        (c.type === 'host' ? '' : ' raddr 0.0.0.0 rport 0'),
    ),
    `a=ice-ufrag:${s.ufrag}`,
    `a=ice-pwd:${s.pwd}`,
    `a=fingerprint:sha-256 ${s.fingerprint}`,
    `a=setup:${s.setup}`,
    `a=mid:${s.mid}`,
    'a=sctp-port:5000',
    'a=max-message-size:262144',
  ];
  return lines.join('\r\n') + '\r\n';
}

const TYPES = ['host', 'srflx', 'prflx', 'relay'] as const;
const SETUPS = ['actpass', 'active', 'passive'] as const;

export function encodeSignal(s: Signal): string {
  const fp = Uint8Array.from(s.fingerprint.split(':'), (h) => parseInt(h, 16));
  const payload = [
    s.callId,
    s.name,
    Math.floor(s.created / 1000),
    s.ufrag,
    s.pwd,
    b64url(fp),
    SETUPS.indexOf(s.setup),
    s.mid,
    s.candidates.map((c) => [c.foundation, c.priority, c.address, c.port, TYPES.indexOf(c.type)]),
  ];
  const kind = s.kind === 'offer' ? 'O' : 'A';
  const body = `${PREFIX}.${kind}.${b64url(new TextEncoder().encode(JSON.stringify(payload)))}`;
  return `${body}.${crc32(body)}`;
}

/** Finds a code inside pasted text, which may include a link, a message or line breaks. */
export function extractCode(input: string): string {
  let text = input;
  try {
    text = decodeURIComponent(input);
  } catch {
    /* not URL encoded */
  }
  const start = text.indexOf('ALO');
  if (start < 0) throw new SignalError('No alo code found. A code starts with "ALO1."');
  const rest = text.slice(start);
  if (!rest.startsWith(PREFIX + '.')) {
    throw new SignalError('This code is from a different version of alo. Both people should reload the app.');
  }
  const m = rest.match(/^ALO1\.[OA]\.[A-Za-z0-9_\-\s]+\.\s*((?:[0-9a-f]\s*){8})/);
  if (!m) throw new SignalError('The code is incomplete. Copy the whole code and paste it again.');
  return m[0].replace(/\s+/g, '');
}

export function decodeSignal(input: string, expected?: Signal['kind']): Signal {
  if (!input.trim()) throw new SignalError('Paste the code first.');
  if (input.length > 20000) throw new SignalError('That text is too long to be an alo code.');
  const code = extractCode(input);
  const cut = code.lastIndexOf('.');
  const body = code.slice(0, cut);
  if (crc32(body) !== code.slice(cut + 1)) {
    throw new SignalError('The code is damaged or incomplete. Copy the whole code and paste it again.');
  }
  const [, k, data] = body.split('.');
  const kind: Signal['kind'] = k === 'O' ? 'offer' : 'answer';
  if (expected && kind !== expected) {
    throw new SignalError(
      expected === 'offer'
        ? 'This is an answer code. To join, you need the invite code from the person calling you.'
        : 'This is an invite code. Here you need the answer code the other person sends back.',
    );
  }

  let p: unknown;
  try {
    p = JSON.parse(new TextDecoder().decode(unb64url(data)));
  } catch {
    throw new SignalError('The code could not be read.');
  }
  // Every field ends up inside SDP, so validate strictly to block line injection.
  const bad = () => new SignalError('The code contains invalid connection data.');
  const str = (v: unknown, re: RegExp): string => {
    if (typeof v !== 'string' || !re.test(v)) throw bad();
    return v;
  };
  const int = (v: unknown, max: number): number => {
    if (!Number.isInteger(v) || (v as number) < 0 || (v as number) > max) throw bad();
    return v as number;
  };
  if (!Array.isArray(p) || p.length !== 9 || !Array.isArray(p[8]) || p[8].length > MAX_CANDIDATES) throw bad();
  if (typeof p[1] !== 'string') throw bad();
  const fp = unb64url(str(p[5], /^[A-Za-z0-9_-]{43}$/));

  return {
    kind,
    callId: str(p[0], /^[A-Z0-9]{8}$/),
    name: cleanName(p[1]) || 'Guest',
    created: int(p[2], 1e11) * 1000,
    ufrag: str(p[3], /^[A-Za-z0-9+/]{4,256}$/),
    pwd: str(p[4], /^[A-Za-z0-9+/]{22,256}$/),
    fingerprint: Array.from(fp, (b) => b.toString(16).padStart(2, '0')).join(':').toUpperCase(),
    setup: SETUPS[int(p[6], 2)],
    mid: str(p[7], /^[A-Za-z0-9_-]{1,16}$/),
    candidates: p[8].map((c: unknown) => {
      if (!Array.isArray(c)) throw bad();
      return {
        foundation: str(c[0], /^[A-Za-z0-9+/]{1,32}$/),
        priority: int(c[1], 0xffffffff),
        address: str(c[2], /^[A-Za-z0-9.:-]{2,80}$/),
        port: int(c[3], 65535),
        type: TYPES[int(c[4], 3)],
      };
    }),
  };
}

export function cleanName(name: string): string {
  // eslint-disable-next-line no-control-regex
  return name.replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, '').trim().slice(0, 30);
}
