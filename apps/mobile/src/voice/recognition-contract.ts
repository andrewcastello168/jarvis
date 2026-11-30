export type SpeechLocale = 'en-US' | 'id-ID';

export interface RecognitionOptions {
  language: SpeechLocale;
  signal: AbortSignal;
  onListening: () => void;
  onRecognizing: () => void;
  onInterim: (text: string) => void;
  onLevel: (level: number) => void;
}

export interface SpeechRecognitionProvider {
  supported(): boolean;
  listen(options: RecognitionOptions): Promise<string>;
  stop(): void;
}

export function recognitionError(code: string) {
  const descriptions: Record<string, string> = {
    'not-allowed': 'Allow microphone and speech recognition access, or type your message.',
    'service-not-allowed': 'Speech recognition is unavailable on this device. You can type or use keyboard dictation.',
    'language-not-supported': 'This recognition language is unavailable. Choose another language or type your message.',
    'audio-capture': 'A microphone could not be started. Check device permissions or type your message.',
    'no-speech': 'No speech was recognized. Try again or type your message.',
    'network': 'Your device’s speech service could not connect. Try again or type your message.',
    'interrupted': 'Speech recognition was interrupted. Try again when you’re ready.',
  };
  return new Error(descriptions[code] ?? 'Speech recognition could not finish. Try again or type your message.');
}

export function normalizeLocale(locale: string) {
  return locale.replaceAll('_', '-').toLowerCase();
}
