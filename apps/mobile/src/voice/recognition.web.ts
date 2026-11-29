import { recognitionError, type SpeechRecognitionProvider } from './recognition-contract';

type BrowserResults = ArrayLike<{ isFinal: boolean; 0: { transcript: string } }>;
interface BrowserRecognizer {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  processLocally?: boolean;
  onaudiostart: (() => void) | null;
  onaudioend: (() => void) | null;
  onresult: ((event: { results: BrowserResults }) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}
type Constructor = {
  new(): BrowserRecognizer;
  available?: (input: { langs: string[]; processLocally: true }) => Promise<string>;
};

function browserRecognizer() {
  if (typeof window === 'undefined' || !window.isSecureContext) return;
  const browser = window as Window & { SpeechRecognition?: Constructor; webkitSpeechRecognition?: Constructor };
  return browser.SpeechRecognition ?? browser.webkitSpeechRecognition;
}

let current: BrowserRecognizer | undefined;
export const recognition: SpeechRecognitionProvider = {
  supported: () => !!browserRecognizer(),
  async listen(options) {
    const Constructor = browserRecognizer();
    if (!Constructor) throw recognitionError('service-not-allowed');
    if (current) throw recognitionError('interrupted');
    const instance = new Constructor();
    const { signal, language } = options;
    instance.lang = language;
    instance.interimResults = true;
    instance.continuous = false;
    if ('processLocally' in instance && Constructor.available) {
      instance.processLocally = await Constructor.available({ langs: [language], processLocally: true })
        .then(status => status === 'available', () => false);
    }
    signal.throwIfAborted();
    if (current) throw recognitionError('interrupted');
    current = instance;
    return new Promise<string>((resolve, reject) => {
      let finalText = '';
      let failure: Error | undefined;
      let shutdown: ReturnType<typeof setTimeout> | undefined;
      const complete = () => {
        clearTimeout(shutdown);
        signal.removeEventListener('abort', abort);
        instance.onaudioend = instance.onaudiostart = instance.onend = instance.onerror = instance.onresult = null;
        if (current === instance) current = undefined;
        if (signal.aborted) reject(signal.reason);
        else if (failure || !finalText) reject(failure ?? recognitionError('no-speech'));
        else resolve(finalText);
      };
      const abort = () => {
        shutdown = setTimeout(complete, 1800);
        try { instance.abort(); } catch { complete(); }
      };
      instance.onaudiostart = options.onListening;
      instance.onaudioend = options.onRecognizing;
      instance.onresult = ({ results }) => {
        if (signal.aborted) return;
        const fragments = Array.from(results);
        finalText = fragments.filter(result => result.isFinal).map(result => result[0].transcript).join(' ').trim().slice(0, 4000);
        options.onInterim(fragments.map(result => result[0].transcript).join(' ').trim().slice(0, 4000));
      };
      instance.onerror = ({ error }) => { failure = recognitionError(error); };
      instance.onend = complete;
      signal.addEventListener('abort', abort, { once: true });
      try { instance.start(); } catch { failure = recognitionError('service-not-allowed'); complete(); }
    });
  },
  stop() { current?.stop(); },
};
