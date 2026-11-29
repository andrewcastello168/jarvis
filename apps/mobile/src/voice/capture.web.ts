import { useRef, useState } from 'react';
import { CaptureFailure, type AudioCapture } from './capture-contract';

interface WebCapture {
  media: MediaRecorder;
  audio: MediaStream;
  context?: AudioContext;
  meter?: ReturnType<typeof setInterval>;
  chunks: Blob[];
}

export function useCapture(interrupt: () => void): AudioCapture {
  const current = useRef<WebCapture | null>(null);
  const opening = useRef(false);
  const [level, setLevel] = useState<number>();
  const mimeType = typeof MediaRecorder === 'undefined' ? undefined :
    ['audio/webm;codecs=opus', 'audio/mp4'].find(type => MediaRecorder.isTypeSupported(type));

  function release(capture: WebCapture) {
    const releasedCurrent = current.current === capture;
    if (releasedCurrent) current.current = null;
    clearInterval(capture.meter);
    capture.audio.getTracks().forEach(track => track.stop());
    void capture.context?.close().catch(() => {});
    if (releasedCurrent) setLevel(undefined);
  }

  return {
    supported: !!mimeType && typeof navigator !== 'undefined' && !!navigator.mediaDevices?.getUserMedia,
    level,
    async start(signal) {
      if (!mimeType || !navigator.mediaDevices?.getUserMedia) {
        throw new CaptureFailure('hardware', 'Microphone recording requires a supported browser on HTTPS or localhost.');
      }
      if (opening.current) throw new CaptureFailure('recording', 'Wait for the microphone permission prompt to close.');
      opening.current = true;
      let stream: MediaStream | undefined;
      let capture: WebCapture | undefined;
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1 } });
        signal.throwIfAborted();
        const media = new MediaRecorder(stream, { mimeType, audioBitsPerSecond: 64000 });
        const session: WebCapture = { media, audio: stream, chunks: [] };
        capture = session;
        current.current = session;
        media.ondataavailable = event => { if (event.data.size > 0) session.chunks.push(event.data); };
        media.onerror = interrupt;
        stream.getAudioTracks().forEach(track => track.addEventListener('ended', interrupt, { once: true }));
        try {
          const context = new AudioContext();
          session.context = context;
          void context.resume().catch(() => {});
          const analyser = context.createAnalyser();
          analyser.fftSize = 1024;
          context.createMediaStreamSource(stream).connect(analyser);
          const samples = new Float32Array(analyser.fftSize);
          session.meter = setInterval(() => {
            analyser.getFloatTimeDomainData(samples);
            let power = 0;
            for (const sample of samples) power += sample * sample;
            setLevel(20 * Math.log10(Math.max(0.0001, Math.sqrt(power / samples.length))));
          }, 140);
        } catch { /* Metering can be unavailable even when the microphone works. */ }
        media.start();
      } catch (error) {
        if (capture) release(capture);
        else stream?.getTracks().forEach(track => track.stop());
        if (error instanceof DOMException && error.name === 'NotAllowedError') {
          throw new CaptureFailure('denied', 'Allow microphone access in this browser to record.');
        }
        if (error instanceof DOMException && ['NotFoundError', 'NotReadableError', 'AbortError'].includes(error.name) && !signal.aborted) {
          throw new CaptureFailure('hardware', 'No microphone is available. Connect one or close the app using it.');
        }
        throw error;
      } finally { opening.current = false; }
    },
    async finish() {
      const capture = current.current;
      if (!capture || capture.media.state === 'inactive') throw new CaptureFailure('recording', 'The microphone did not produce a recording.');
      try {
        return await new Promise<Awaited<ReturnType<AudioCapture['finish']>>>((resolve, reject) => {
          const timer = setTimeout(() => reject(new CaptureFailure('recording', 'The browser could not finish this recording.')), 3000);
          capture.media.addEventListener('stop', () => {
            clearTimeout(timer);
            const body = new Blob(capture.chunks, { type: capture.media.mimeType });
            resolve({ body, contentType: body.type, bytes: body.size });
          }, { once: true });
          capture.media.stop();
          capture.audio.getTracks().forEach(track => track.stop());
        });
      } finally { release(capture); }
    },
    async cancel() {
      const capture = current.current;
      if (!capture) return;
      capture.media.ondataavailable = null;
      try { if (capture.media.state !== 'inactive') capture.media.stop(); }
      finally { release(capture); }
    },
  };
}
