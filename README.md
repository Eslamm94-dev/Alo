# alo

Direct browser-to-browser voice calls, video calls and screen sharing, hosted entirely on GitHub Pages.
No server, accounts, database, TURN relay or analytics.

## Deploy

1. Create a GitHub repository and upload everything in this folder, **including the hidden `.github` folder** and `.gitignore`. Use the `main` branch.
2. Open **Settings → Pages → Build and deployment → Source** and choose **GitHub Actions**.
3. Open **Actions**, wait for "Deploy alo to GitHub Pages" to turn green (run it with **Run workflow** if it has not started).
4. Open `https://<your-user>.github.io/<repository>/`.

On a free GitHub plan the repository must be public. Any repository name works (the build uses relative paths, and routing uses `#` links, so there are no 404 problems). HTTPS is required for camera and microphone; Pages provides it.

Command line alternative:

```bash
git init -b main && git add . && git commit -m "alo"
git remote add origin https://github.com/<user>/<repository>.git
git push -u origin main
```

## Local development

Needs Node 20.19+ or 22.12+.

```bash
npm ci
npm run dev       # http://localhost:5173
npm run build     # output in dist/
npm run preview
```

## How a call works

1. **Caller:** Start a call → send the invite code, link or QR.
2. **Recipient:** Join a call → enter it → send the answer code back.
3. **Caller:** enter the answer → Connect.

Both must keep alo open. Every call needs fresh codes.

### Signaling format

`ALO1.<O|A>.<base64url JSON>.<CRC32>` holds a call ID, display name, time, ICE username/password, DTLS fingerprint and up to 10 UDP candidates (about 250–500 characters). The receiver rebuilds a data-channel-only SDP from it, validating every field. Audio and video are then negotiated inside the encrypted data channel. Later changes (camera, screen) use `replaceTrack`, so there is one connection with one audio and one video sender.

CRC32 detects copy mistakes, not tampering. Exchange codes over a chat you trust.

## Connectivity: read this

- **STUN is on by default** (`stun.l.google.com`, editable or removable in *Settings → Connection*). This is an external dependency: the server sees your IP address, not your media. It lets calls connect across many different networks.
- With STUN off, the app contacts no third party for calls, and they then usually work only on the same network.
- Calls start at the **lowest quality** (lowest audio, 96p, 10 fps, lowest screen sharing). On Android, calls also start on the earpiece when no headset is connected. Raise it under *Quality*.
- Even with STUN, strict or symmetric NATs, many mobile carriers, VPNs and corporate firewalls can block calls. Only a TURN relay fixes that, and alo deliberately has none.
- Browsers may hide local addresses as `.local` names, which some routers (guest Wi-Fi, client isolation) cannot resolve. Allowing the microphone usually helps.

## Browser compatibility

| Feature | iOS Safari | Android Chrome | Desktop Chrome / Edge | Firefox / macOS Safari |
|---|---|---|---|---|
| Voice and video | Expected | Expected | Chrome tested (automated) | Expected |
| Share your screen | No | No | Yes | Expected on desktop |
| Speaker button: choose output | iOS 26+ (workaround); older: Control Center only | Loudspeaker / earpiece / Bluetooth | Yes | Firefox varies; Safari depends on version |
| Camera switching | Front/back | Front/back | Between cameras | Between cameras |
| Install | Share → Add to Home Screen | Yes | Yes | Varies |

"Expected" means built on standard APIs but **not yet verified on that browser**. Unsupported features are detected and hidden or disabled. In-app browsers (inside chat apps) often block calls: open links in Safari or Chrome.

## Known limitations

- Two people per call.
- No ringing, notifications, presence, waiting room or reusable invite that reaches you.
- A network change (Wi-Fi ↔ mobile data) usually ends the call. alo waits 30 seconds and can retry an ICE restart over the existing channel; if that cannot deliver, exchange new codes.
- Phones may suspend the browser when you switch apps or lock the screen. If setup fails after copying a code, start again and return to alo quickly.
- Quality settings are targets for what you send; browsers still apply their own congestion control.
- Screen sharing sends no system audio and temporarily replaces your camera.
- History and settings are per browser and vanish if site data is cleared.

## Testing

### Automated

```bash
npm test            # codes, validation, SDP rebuild, history, settings
npm run test:e2e    # needs Google Chrome, or CHROME=/path/to/chrome
```

The end-to-end test runs two isolated browser contexts on one machine with fake camera and microphone: offer/answer, rejection of bad codes, real media in both directions, mute, video, resolution change, screen share and restore, hang-up, history, denied permission, unsupported screen share, invite link and offline shell. `DELAY=100000` imitates a slow code exchange.

### Real devices (manual, required)

Not covered by automation. After deploying, check:

1. iPhone Safari ↔ desktop Chrome on the same Wi-Fi: both hear each other; test earpiece/speaker and the silent switch.
2. Android Chrome ↔ iPhone across Wi-Fi and mobile data, STUN off (expect failure) and on.
3. Copy a code, switch to a chat app for a minute, return and finish the call.
4. Camera on/off and front/back switching; rotate the phone.
5. Screen sharing from desktop, stopped both from alo and from the browser's own bar.
6. QR scanning in both directions.
7. Deny microphone and camera, then allow them again.
8. Turn Wi-Fi off and on mid-call.
9. Install to the Home Screen and open offline (the app opens; calls need a network).

## Structure

```
src/lib/signaling.ts   code format, validation, SDP rebuild
src/lib/call.ts        WebRTC session, media, quality, reconnection
src/lib/routes.ts      speaker / earpiece / Bluetooth choices
src/lib/store.ts       local settings and history
src/lib/features.ts    feature detection
src/ui/                screens and styles
src/sw.template.js     offline shell (file list injected at build)
public/                manifest and icons
tests/                 unit and end-to-end tests
.github/workflows/     Pages deployment
```

Third-party libraries, bundled into the app (nothing loads from a CDN): React, `qrcode`, `jsqr`.
