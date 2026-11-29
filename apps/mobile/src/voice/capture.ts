import {
  getRecordingPermissionsAsync, requestRecordingPermissionsAsync, RecordingPresets, setAudioModeAsync,
  useAudioRecorder, useAudioRecorderState,
} from 'expo-audio';
import { randomUUID } from 'expo-crypto';
import { Directory, File, Paths } from 'expo-file-system';
import { useEffect, useRef } from 'react';
import { Platform } from 'react-native';
import { CaptureFailure, type AudioCapture } from './capture-contract';

const prefix = 'jarvis-voice-';
const nativeDirectory = () => new Directory(Paths.cache, Platform.OS === 'ios' ? 'ExpoAudio' : 'Audio');

function remove(file: File | undefined) {
  try { if (file?.exists) file.delete(); } catch { /* The OS may already have cleared cache. */ }
}

export function useCapture(interrupt: () => void): AudioCapture {
  const onInterrupt = useRef(interrupt);
  useEffect(() => { onInterrupt.current = interrupt; }, [interrupt]);
  const prepared = useRef(false);
  const starting = useRef(false);
  const file = useRef<File | undefined>(undefined);
  const stopped = useRef<Promise<void> | undefined>(undefined);
  const recorder = useAudioRecorder({ ...RecordingPresets.LOW_QUALITY, extension: '.m4a', sampleRate: 44100,
    numberOfChannels: 1, bitRate: 64000, directory: 'cache', isMeteringEnabled: true,
    android: { outputFormat: 'mpeg4', audioEncoder: 'aac', extension: '.m4a' },
    ios: { ...RecordingPresets.HIGH_QUALITY.ios, extension: '.m4a' },
  }, status => { if (status.hasError || status.mediaServicesDidReset) onInterrupt.current(); });
  const state = useAudioRecorderState(recorder, 150);

  useEffect(() => {
    try {
      if (nativeDirectory().exists) {
        for (const entry of nativeDirectory().list()) {
          if (entry instanceof File && entry.name.startsWith(prefix) && Date.now() - (entry.modificationTime ?? 0) > 20 * 60000) remove(entry);
        }
      }
    } catch { /* Cleanup remains best-effort after an OS process kill. */ }
  }, []);

  useEffect(() => {
    if (!state.isRecording) return;
    const timer = setInterval(() => {
      void getRecordingPermissionsAsync().then(permission => {
        if (!permission.granted) onInterrupt.current();
      }).catch(() => onInterrupt.current());
    }, 1000);
    return () => clearInterval(timer);
  }, [state.isRecording]);

  function stop() {
    if (stopped.current) return stopped.current;
    if (!prepared.current && !recorder.isRecording) return Promise.resolve();
    prepared.current = false;
    stopped.current = (async () => {
      try { await recorder.stop(); }
      finally { await setAudioModeAsync({ allowsRecording: false }).catch(() => {}); }
    })().finally(() => { stopped.current = undefined; });
    return stopped.current;
  }

  return {
    supported: true,
    level: state.isRecording ? state.metering : undefined,
    async start(signal) {
      if (starting.current || stopped.current) throw new CaptureFailure('recording', 'Wait for the previous recording to close.');
      starting.current = true;
      try {
        const permission = await requestRecordingPermissionsAsync();
        signal.throwIfAborted();
        if (!permission.granted) throw new CaptureFailure('denied', 'Allow microphone access in device settings to record.');
        const name = prefix + randomUUID();
        file.current = new File(nativeDirectory(), name + '.m4a');
        await setAudioModeAsync({ allowsRecording: true, playsInSilentMode: true, allowsBackgroundRecording: false, shouldPlayInBackground: false,
          interruptionMode: 'doNotMix' });
        signal.throwIfAborted();
        await recorder.prepareToRecordAsync({ fileName: name });
        prepared.current = true;
        signal.throwIfAborted();
        recorder.record({ forDuration: 59.75 });
      } catch (error) {
        await stop().catch(() => {});
        await setAudioModeAsync({ allowsRecording: false }).catch(() => {});
        remove(file.current);
        file.current = undefined;
        throw error;
      } finally { starting.current = false; }
    },
    async finish() {
      const expected = file.current;
      try {
        await stop();
        if (!recorder.uri || !expected) throw new CaptureFailure('recording', 'The microphone did not produce a recording.');
        const output = new File(recorder.uri);
        try { return { body: await output.arrayBuffer(), bytes: output.size, contentType: 'audio/mp4' }; }
        finally { remove(output); }
      } finally {
        remove(expected);
        if (file.current === expected) file.current = undefined;
      }
    },
    async cancel() {
      if (starting.current) return; // The cancelled start will clean up as soon as permission or preparation settles.
      const expected = file.current;
      await stop().catch(() => {});
      if (expected && recorder.uri) remove(new File(recorder.uri));
      remove(expected);
      if (file.current === expected) file.current = undefined;
    },
  };
}
