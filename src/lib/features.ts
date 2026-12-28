const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';
export const isIOS =
  /iPad|iPhone|iPod/.test(ua) || (typeof navigator !== 'undefined' && navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
export const isMobile = isIOS || /Android|Mobi/.test(ua);

const has = (f: () => unknown) => {
  try {
    return !!f();
  } catch {
    return false;
  }
};

export const features = {
  webrtc: has(() => window.RTCPeerConnection),
  media: has(() => navigator.mediaDevices?.getUserMedia),
  // Some mobile browsers expose getDisplayMedia but always reject it.
  screenShare: has(() => navigator.mediaDevices?.getDisplayMedia) && !isMobile,
  audioOutput: has(() => 'setSinkId' in HTMLMediaElement.prototype),
  share: has(() => navigator.share),
  clipboardRead: has(() => navigator.clipboard?.readText),
  serviceWorker: has(() => 'serviceWorker' in navigator),
};
