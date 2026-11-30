import { requireOptionalNativeModule } from 'expo';
import { Platform } from 'react-native';
import { normalizeLocale, recognitionError, type SpeechRecognitionProvider } from './recognition-contract';

type NativeRecognizer = typeof import('expo-speech-recognition').ExpoSpeechRecognitionModule;
const recognizer = requireOptionalNativeModule<NativeRecognizer>('ExpoSpeechRecognition');
let opening = false;

export const recognition: SpeechRecognitionProvider = {
  supported: () => !!recognizer?.isRecognitionAvailable(),
  async listen(options) {
    const { language, signal } = options;
    if (!recognizer?.isRecognitionAvailable()) throw recognitionError('service-not-allowed');
    if (opening) throw recognitionError('interrupted');
    opening = true;
    try {
      if (await recognizer.getStateAsync() !== 'inactive') throw recognitionError('interrupted');
      signal.throwIfAborted();
      const permission = await recognizer.getPermissionsAsync();
      signal.throwIfAborted();
      const granted = permission.granted || (await recognizer.requestPermissionsAsync()).granted;
      signal.throwIfAborted();
      if (!granted) throw recognitionError('not-allowed');

      let local = false;
      if (recognizer.supportsOnDeviceRecognition()) {
        const locales = await recognizer.getSupportedLocales(Platform.OS === 'android' ? { androidRecognitionServicePackage: 'com.google.android.as' } : {})
          .catch(() => null);
        const matchingLocale = (locale: string) => normalizeLocale(locale) === normalizeLocale(language);
        local = !!locales?.installedLocales.some(matchingLocale) &&
          (Platform.OS !== 'ios' || matchingLocale(Intl.DateTimeFormat().resolvedOptions().locale));
      }
      signal.throwIfAborted();
      return await new Promise<string>((resolve, reject) => {
        let finalText = '';
        let failure: Error | undefined;
        let shutdown: ReturnType<typeof setTimeout> | undefined;
        const complete = () => {
          clearTimeout(shutdown);
          signal.removeEventListener('abort', abort);
          for (const subscription of subscriptions) subscription.remove();
          if (signal.aborted) reject(signal.reason);
          else if (failure || !finalText) reject(failure ?? recognitionError('no-speech'));
          else resolve(finalText);
        };
        const abort = () => {
          // Wait for the native recognizer to stop before opening another turn.
          shutdown = setTimeout(complete, 1800);
          recognizer.abort();
        };
        const subscriptions = [
          recognizer.addListener('audiostart', options.onListening),
          recognizer.addListener('audioend', options.onRecognizing),
          recognizer.addListener('result', event => {
            const text = event.results[0]?.transcript?.trim().slice(0, 4000);
            if (!text || signal.aborted) return;
            if (event.isFinal) finalText = text;
            options.onInterim(text);
          }),
          recognizer.addListener('volumechange', ({ value }) => { if (!signal.aborted) options.onLevel(value); }),
          recognizer.addListener('error', event => { failure = recognitionError(event.error); }),
          recognizer.addListener('end', complete),
        ];
        signal.addEventListener('abort', abort, { once: true });
        try {
          recognizer.start({ lang: language, interimResults: true, continuous: false,
            requiresOnDeviceRecognition: local, volumeChangeEventOptions: { enabled: true, intervalMillis: 140 } });
        } catch {
          failure = recognitionError('service-not-allowed');
          complete();
        }
      });
    } finally { opening = false; }
  },
  stop() { recognizer?.stop(); },
};
