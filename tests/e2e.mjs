/**
 * Two isolated browser contexts make a real WebRTC call using Chrome's fake camera and microphone.
 * Run: npm run test:e2e   (set CHROME=/path/to/chrome if Chrome is not installed in the usual place)
 * This does NOT replace testing on real phones and real networks.
 */
import { chromium } from 'playwright';
import { preview } from 'vite';
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';

const server = await preview({ preview: { port: 4173, strictPort: true } });
const url = 'http://localhost:4173/';
const browser = await chromium.launch({
  ...(process.env.CHROME ? { executablePath: process.env.CHROME } : { channel: 'chrome' }),
  args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required', '--auto-accept-this-tab-capture'],
});
const shots = process.env.SHOTS;
if (shots) mkdirSync(shots, { recursive: true });
const errors = [];
const open = async (size, init, userAgent) => {
  const context = await browser.newContext({ userAgent, viewport: size, permissions: ['camera', 'microphone', 'clipboard-read', 'clipboard-write'] });
  const page = await context.newPage();
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  if (init) await page.addInitScript(init);
  // Record every peer connection so the test can inspect real media statistics.
  await page.addInitScript(() => {
    const Native = window.RTCPeerConnection;
    window.__pcs = [];
    window.RTCPeerConnection = class extends Native {
      constructor(c) { super(c); window.__pcs.push(this); }
    };
  });
  await page.addInitScript(() => localStorage.getItem('alo.settings.v3') ?? localStorage.setItem('alo.settings.v3', JSON.stringify({ stunEnabled: false })));
  await page.goto(url);
  return page;
};
const shot = async (page, name) => shots && (await page.waitForTimeout(350), await page.screenshot({ path: `${shots}/${name}.png` }));
const button = (p, name) => p.getByRole('button', { name, exact: true });
const step = (s) => console.log('✓', s);
const inbound = (page, kind) =>
  page.evaluate(async (kind) => {
    let bytes = 0, height = 0;
    (await window.__pcs.at(-1).getStats()).forEach((r) => {
      if (r.type === 'inbound-rtp' && r.kind === kind) { bytes += r.bytesReceived; height = r.frameHeight ?? height; }
    });
    return { bytes, height };
  }, kind);
const flowing = async (page, kind) => {
  const a = (await inbound(page, kind)).bytes;
  for (let i = 0; i < 40; i++) {
    await page.waitForTimeout(250);
    if ((await inbound(page, kind)).bytes > a) return true;
  }
  return false;
};

try {
  const host = await open({ width: 390, height: 844 });
  const guest = await open({ width: 390, height: 844 });
  await shot(host, '1-home');

  await host.getByRole('button', { name: /Start a call/ }).click();
  await host.getByTestId('code-out').waitFor({ timeout: 15000 });
  const offer = await host.getByTestId('code-out').inputValue();
  assert.match(offer, /^ALO1\.O\./);
  step(`offer generated (${offer.length} characters)`);
  await shot(host, '2-invite');

  await host.getByTestId('code-in').fill(offer);
  await button(host, 'Connect').click();
  await host.getByText(/This is an invite code/).waitFor();
  step('wrong code type is rejected');

  await guest.getByRole('button', { name: /Join a call/ }).click();
  await guest.getByTestId('code-in').fill(offer.slice(0, 60));
  await button(guest, 'Create my answer').click();
  await guest.getByText(/incomplete|damaged/).waitFor();
  step('incomplete code is rejected');
  await guest.getByTestId('code-in').fill(`Join me: ${url}#c=${offer}`);
  await button(guest, 'Create my answer').click();
  await guest.getByTestId('code-out').waitFor({ timeout: 15000 });
  const answer = await guest.getByTestId('code-out').inputValue();
  assert.match(answer, /^ALO1\.A\./);
  step('answer generated');
  await guest.getByText('Connection details').click();
  const report = await guest.getByLabel('Connection details').inputValue();
  assert.match(report, /Their routes: host/);
  assert.doesNotMatch(report, /\d+\.\d+\.\d+\.\d+(?![\d.]*[ )\/;])$/m);
  step('connection report is available to the joiner');
  await shot(guest, '3-answer');

  // People need time to send codes back and forth.
  await host.waitForTimeout(Number(process.env.DELAY ?? 3000));
  await host.getByTestId('code-in').fill(answer);
  await button(host, 'Connect').click();
  await host.getByText('Connected', { exact: true }).waitFor({ timeout: 20000 });
  await guest.getByText('Connected', { exact: true }).waitFor({ timeout: 20000 });
  step('peer connection established');
  assert.ok(await flowing(host, 'audio'), 'host receives audio');
  assert.ok(await flowing(guest, 'audio'), 'guest receives audio');
  step('audio flows in both directions');
  await shot(host, '4-voice');

  await button(host, 'Mute').click();
  await guest.getByText(/is muted/).waitFor();
  await button(host, 'Unmute').click();
  await guest.getByText(/is muted/).waitFor({ state: 'detached' });
  step('mute and unmute');

  // Android-style devices: the speaker choice swaps the microphone and keeps mute.
  await host.evaluate(() => {
    const md = navigator.mediaDevices;
    const list = md.enumerateDevices.bind(md);
    const gum = md.getUserMedia.bind(md);
    window.__asked = [];
    md.enumerateDevices = async () => [...(await list()),
      ...['Speakerphone', 'Headset earpiece', 'Bluetooth headset'].map((label) => ({ kind: 'audioinput', label, deviceId: label }))];
    md.getUserMedia = (c) => {
      if (c.audio?.deviceId) { window.__asked.push(c.audio.deviceId.exact); delete c.audio.deviceId; }
      return gum(c);
    };
  });
  await button(host, 'Mute').click();
  await button(host, 'Speaker').click();
  await button(host, 'Loudspeaker').click();
  await host.waitForFunction(() => document.querySelector('.modal [aria-pressed="true"]')?.textContent === 'Loudspeaker');
  await shot(host, '10-sound');
  await button(host, 'Done').click();
  assert.deepEqual(await host.evaluate(() => window.__asked), ['Speakerphone']);
  await button(host, 'Unmute').click();
  assert.ok(await flowing(guest, 'audio'), 'audio continues after switching');
  step('speaker choice switches the device, keeps mute and audio');

  await button(host, 'Camera').click();
  await button(guest, 'Camera').click();
  assert.ok(await flowing(guest, 'video'), 'guest receives video');
  assert.ok(await flowing(host, 'video'), 'host receives video');
  await guest.locator('video.remote').waitFor();
  await guest.waitForFunction(() => document.querySelector('video.remote')?.videoWidth > 0);
  step('video flows in both directions');
  await shot(guest, '5-video');

  const remote = guest.locator('.remote-wrap');
  await remote.click();
  assert.equal(await guest.locator('.remote-wrap.full').count(), 0, 'one tap does nothing');
  await guest.waitForTimeout(500);
  await remote.dblclick();
  await guest.locator('.remote-wrap.full').waitFor();
  const box = await remote.boundingBox();
  assert.deepEqual([box.width, box.height], [390, 844]);
  await shot(guest, '11-full');
  await guest.waitForTimeout(500);
  await remote.dblclick();
  await guest.locator('.remote-wrap.full').waitFor({ state: 'detached' });
  step('double-tap opens and closes full screen');

  await button(host, 'Quality').click();
  await button(host, '480p').click();
  await guest.waitForFunction(() => document.querySelector('video.remote').videoHeight > 180, null, { timeout: 20000 });
  await button(host, '144p').click();
  await button(host, 'Done').click();
  await guest.waitForFunction(() => document.querySelector('video.remote').videoHeight <= 180, null, { timeout: 20000 });
  step('manual resolution change reaches the other side');

  await button(host, 'Share').click();
  await guest.getByText(/is sharing their screen/).waitFor({ timeout: 10000 });
  assert.ok(await flowing(guest, 'video'), 'guest receives screen');
  step('screen sharing starts');
  await button(host, 'Stop share').click();
  await guest.getByText(/is sharing their screen/).waitFor({ state: 'detached' });
  await button(host, 'Camera on').waitFor();
  step('screen sharing stops and camera is restored');

  await button(host, 'Camera on').click();
  await button(host, 'Camera').waitFor();
  const counts = await host.evaluate(() => [window.__pcs.length, window.__pcs[0].getSenders().length]);
  assert.deepEqual(counts, [1, 2]);
  step('one connection, no duplicate senders');

  await button(host, 'End').click();
  await guest.getByText(/left the call/).waitFor({ timeout: 10000 });
  step('hang up is seen by the other side');
  await button(host, 'Home').click();
  await button(host, 'History').click();
  await host.getByText(/completed/).waitFor();
  step('history saved locally');
  await shot(host, '6-history');
  host.on('dialog', (d) => d.accept());
  await button(host, 'Clear history').click();
  await host.getByText('No calls yet').waitFor();
  step('history cleared');

  await button(host, 'Back').click();
  await button(host, 'Settings').click();
  await shot(host, '7-settings');

  // Permission denied
  const denied = await open({ width: 390, height: 844 }, () => {
    navigator.mediaDevices.getUserMedia = () => Promise.reject(new DOMException('no', 'NotAllowedError'));
  });
  await denied.getByRole('button', { name: /Start a call/ }).click();
  await denied.getByText(/microphone is blocked/).waitFor();
  await shot(denied, '8-denied');
  await button(denied, 'Continue without microphone').click();
  await denied.getByTestId('code-out').waitFor({ timeout: 15000 });
  step('denied microphone is explained and can be skipped');

  // Unsupported screen sharing
  const noShare = await open({ width: 1200, height: 800 }, () => {
    MediaDevices.prototype.getDisplayMedia = undefined;
  });
  const other = await open({ width: 1200, height: 800 }, () => {
    const md = navigator.mediaDevices;
    const list = md.enumerateDevices.bind(md);
    const gum = md.getUserMedia.bind(md);
    window.__asked = [];
    md.enumerateDevices = async () => [...(await list()),
      ...['Speakerphone', 'Headset earpiece'].map((label) => ({ kind: 'audioinput', label, deviceId: label }))];
    md.getUserMedia = (c) => {
      if (c.audio?.deviceId) { window.__asked.push(c.audio.deviceId.exact); delete c.audio.deviceId; }
      return gum(c);
    };
  });
  await noShare.getByRole('button', { name: /Start a call/ }).click();
  await noShare.getByTestId('code-out').waitFor({ timeout: 15000 });
  await other.goto(`${url}#c=${await noShare.getByTestId('code-out').inputValue()}`);
  await button(other, 'Create my answer').click();
  await other.getByTestId('code-out').waitFor({ timeout: 15000 });
  await noShare.getByTestId('code-in').fill(await other.getByTestId('code-out').inputValue());
  await button(noShare, 'Connect').click();
  await button(noShare, 'No sharing').waitFor({ timeout: 20000 });
  assert.ok(await button(noShare, 'No sharing').isDisabled());
  step('invitation link pre-fills join; unsupported sharing is disabled');
  await other.waitForFunction(() => window.__asked.includes('Headset earpiece'), null, { timeout: 10000 });
  assert.ok(await flowing(noShare, 'audio'), 'audio continues on the earpiece');
  step('call starts on the earpiece where the phone allows it');
  await shot(noShare, '9-desktop');
  await noShare.close();
  await other.getByText(/left the call/).waitFor({ timeout: 40000 });
  step('closing the tab ends the other side');

  // Simulated iPhone: the call moves to the receiver through the Web Audio relay.
  const iphone = await open({ width: 390, height: 844 }, () => {
    const md = navigator.mediaDevices;
    const list = md.enumerateDevices.bind(md);
    md.enumerateDevices = async () => [...(await list()).filter((d) => d.kind !== 'audiooutput'),
      { kind: 'audiooutput', label: 'Receiver', deviceId: 'rcv' }];
    window.__sinks = [];
    HTMLMediaElement.prototype.setSinkId = async function (id) { window.__sinks.push(id); };
  }, 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 Version/26.0 Mobile Safari/604.1');
  const friend = await open({ width: 390, height: 844 });
  await iphone.getByRole('button', { name: /Start a call/ }).click();
  await iphone.getByTestId('code-out').waitFor({ timeout: 15000 });
  await friend.goto(`${url}#c=${await iphone.getByTestId('code-out').inputValue()}`);
  await button(friend, 'Create my answer').click();
  await friend.getByTestId('code-out').waitFor({ timeout: 15000 });
  await iphone.getByTestId('code-in').fill(await friend.getByTestId('code-out').inputValue());
  await button(iphone, 'Connect').click();
  await iphone.waitForFunction(() => window.__sinks.includes('rcv'), null, { timeout: 20000 });
  assert.equal(await button(iphone, 'Use phone earpiece').count(), 0);
  step('simulated iPhone starts on the earpiece');

  // Offline app shell
  const off = await open({ width: 390, height: 844 });
  await off.evaluate(() => navigator.serviceWorker.ready);
  await off.context().setOffline(true);
  await off.reload();
  await off.getByRole('button', { name: /Start a call/ }).waitFor();
  step('app shell loads offline');

  assert.deepEqual(errors, []);
  console.log('\nAll end-to-end checks passed.');
} finally {
  await browser.close();
  await server.close();
}
