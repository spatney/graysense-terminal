import { useEffect, useRef, useState } from 'react';
import { Icon } from '../components/Icon';
import { isPrivateLink } from './pairing';

export type ScanResult = { link: string } | { error: string } | null;

function cameraError(error: unknown) {
  if (error instanceof DOMException) {
    if (error.name === 'NotAllowedError') return 'Camera access is off. Allow access in your device settings, or paste the private link.';
    if (error.name === 'NotFoundError') return 'No camera found. Paste the private link instead.';
    if (error.name === 'NotReadableError') return 'Camera unavailable. Close other apps using it and try again, or paste the link.';
  }
  return 'Couldn’t scan the code. Try again or paste the private link.';
}

export function QrScanner({ base, onFinish }: { base: string; onFinish: (result: ScanResult) => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const [hint, setHint] = useState('Opening camera…');

  useEffect(() => {
    const preview = video.current!;
    let stream: MediaStream | undefined;
    let closed = false;
    const stop = () => {
      closed = true;
      stream?.getTracks().forEach((track) => track.stop());
      stream = undefined;
      preview.srcObject = null;
    };
    const finish = (result: ScanResult) => {
      if (closed) return;
      stop();
      onFinish(result);
    };
    const leave = () => finish(null);
    const hide = () => { if (document.hidden) leave(); };
    const scan = async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' } }, audio: false });
        // The permission prompt can outlive the scanner.
        if (closed) return stop();
        stream.getVideoTracks()[0].addEventListener('ended', leave, { once: true });
        preview.srcObject = stream;
        const [{ default: decode }] = await Promise.all([import('jsqr'), preview.play()]);
        if (closed) return;
        const canvas = document.createElement('canvas');
        const size = 512;
        canvas.width = canvas.height = size;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        if (!ctx) return finish({ error: 'Camera previews aren’t supported here. Paste the private link instead.' });
        setHint('Center the QR code shown on your PC.');
        while (!closed) {
          // Match the square, center-cropped preview. Only the decoded pairing link leaves this component.
          const { videoWidth: w, videoHeight: h } = preview;
          const side = Math.min(w, h);
          if (side && preview.readyState >= 2) {
            ctx.drawImage(preview, (w - side) / 2, (h - side) / 2, side, side, 0, 0, size, size);
            const code = decode(ctx.getImageData(0, 0, size, size).data, size, size, { inversionAttempts: 'dontInvert' });
            if (code) {
              if (isPrivateLink(base, code.data)) return finish({ link: code.data.trim() });
              setHint('Not a Graysense pairing code. Choose Show QR code on your PC.');
            }
          }
          await new Promise((resolve) => window.setTimeout(resolve, 200));
        }
      } catch (error) {
        finish({ error: cameraError(error) });
      }
    };
    window.addEventListener('pagehide', leave);
    document.addEventListener('visibilitychange', hide);
    void scan();
    return () => {
      window.removeEventListener('pagehide', leave);
      document.removeEventListener('visibilitychange', hide);
      stop();
    };
  }, [base, onFinish]);

  return (
    <div className="remote-body remote-stack remote-scan">
      <div className="remote-row">
        <h3>Scan QR code</h3>
        <button type="button" className="btn ghost" onClick={() => onFinish(null)}>Cancel</button>
      </div>
      <div className="remote-viewfinder">
        <video ref={video} muted playsInline autoPlay disablePictureInPicture aria-label="Camera preview" />
        <svg aria-hidden="true" viewBox="0 0 100 100" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round">
          <path d="M8 20V8h12m60 0h12v12m0 60v12H80m-60 0H8V80" />
        </svg>
      </div>
      <p role="status">{hint}</p>
      <small><Icon name="lock" /> Camera images stay on this device.</small>
    </div>
  );
}
