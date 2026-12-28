import { describe, expect, it } from 'vitest';
import { buildSdp, crc32, decodeSignal, encodeSignal, parseSdp, Signal } from '../src/lib/signaling';

const fingerprint = Array.from({ length: 32 }, (_, i) => (i * 7).toString(16).padStart(2, '0')).join(':').toUpperCase();
const signal: Signal = {
  kind: 'offer', callId: 'ABCD2345', name: 'Guest 4821 ✨', created: 1_800_000_000_000,
  ufrag: 'aB3+', pwd: 'abcdefghijklmnopqrstuv12', fingerprint, setup: 'actpass', mid: '0',
  candidates: [
    { foundation: '1', priority: 2122260223, address: '192.168.1.20', port: 50000, type: 'host' },
    { foundation: '2', priority: 1686052607, address: '2001:db8::1', port: 50001, type: 'srflx' },
  ],
};

describe('signaling codes', () => {
  it('round-trips', () => expect(decodeSignal(encodeSignal(signal), 'offer')).toEqual(signal));
  it('stays small enough for a QR code', () => expect(encodeSignal(signal).length).toBeLessThan(500));
  it('survives line breaks, surrounding text and links', () => {
    const code = encodeSignal(signal);
    const wrapped = code.replace(/(.{40})/g, '$1\n');
    for (const input of [`Here you go:\n${wrapped}\nthanks!`, `https://x.github.io/alo/#c=${code}`]) {
      expect(decodeSignal(input).callId).toBe('ABCD2345');
    }
  });
  it('rejects truncated, altered, wrong-kind, foreign and empty input', () => {
    const code = encodeSignal(signal);
    expect(() => decodeSignal(code.slice(0, -20))).toThrow(/incomplete|damaged/);
    expect(() => decodeSignal(code.replace(/.(?=\.[0-9a-f]{8}$)/, '_'))).toThrow(/damaged/);
    expect(() => decodeSignal(code, 'answer')).toThrow(/invite code/);
    expect(() => decodeSignal('ALO9.O.abc.00000000')).toThrow(/version/);
    expect(() => decodeSignal('hello')).toThrow(/No alo code/);
    expect(() => decodeSignal('  ')).toThrow(/first/);
  });
  it('blocks SDP injection even with a valid checksum', () => {
    const evil = encodeSignal({ ...signal, ufrag: 'abcd\r\na=evil' });
    expect(() => decodeSignal(evil)).toThrow(/invalid/);
    const body = 'ALO1.O.' + Buffer.from('{"a":1}').toString('base64url');
    expect(() => decodeSignal(`${body}.${crc32(body)}`)).toThrow(/invalid/);
  });
  it('rebuilds SDP that parses back to the same data', () => {
    const { kind, callId, name, created, ...info } = signal;
    const parsed = parseSdp(buildSdp(signal));
    expect(parsed.candidates).toHaveLength(2);
    expect(parsed.candidates[0].type).toBe('srflx'); // public routes are kept first
    expect({ ...parsed, candidates: [] }).toEqual({ ...info, candidates: [] });
  });
});
