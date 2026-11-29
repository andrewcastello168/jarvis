import * as Speech from 'expo-speech';
import { Platform } from 'react-native';
import type { SpeechLocale } from './recognition-contract';

export interface TextToSpeechProvider {
  available(): boolean;
  voices(): Promise<Speech.Voice[]>;
  speak(text: string, options: Speech.SpeechOptions): void;
  stop(): Promise<void>;
}

const web = Platform.OS === 'web';
const browserVoices = () => window.speechSynthesis.getVoices();

export const platformSpeech: TextToSpeechProvider = {
  available: () => !web || typeof window !== 'undefined' && 'speechSynthesis' in window && 'SpeechSynthesisUtterance' in window,
  async voices() {
    if (!web) return Speech.getAvailableVoicesAsync();
    return browserVoices().map(voice => ({
      identifier: voice.voiceURI, name: voice.name, language: voice.lang, quality: Speech.VoiceQuality.Default,
    }));
  },
  speak(text, options) {
    if (!web) { Speech.speak(text, options); return; }
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.lang = options.language ?? 'en-US';
    utterance.rate = options.rate ?? 1;
    utterance.voice = browserVoices().find(item => item.voiceURI === options.voice) ?? null;
    utterance.onstart = options.onStart ?? null;
    utterance.onend = options.onDone ?? null;
    // The platform API exposes a DOM error event; the app uses a generic message.
    utterance.onerror = () => (options.onError as ((error: Error) => void) | undefined)?.(new Error('Speech is unavailable'));
    window.speechSynthesis.speak(utterance);
  },
  async stop() {
    if (!web) await Speech.stop();
    else window.speechSynthesis.cancel();
  },
};

export function speechLanguage(language: string | undefined, profile: string | undefined): SpeechLocale {
  return language === 'id' || (language !== 'en' && profile === 'Bahasa Indonesia') ? 'id-ID' : 'en-US';
}

export function voiceChoices(all: Speech.Voice[], tag: string) {
  return all.filter(voice => voice.language.toLowerCase().startsWith(tag.slice(0, 2).toLowerCase())).slice(0, 24);
}

export function spokenText(markdown: string) {
  return markdown
    .replace(/^\s*(?:```|~~~)[^\n]*\n[\s\S]*?(?:^\s*(?:```|~~~)[^\n]*$|(?![\s\S]))/gmu, ' ')
    .replace(/^ {4,}[^\n]+$/gmu, ' ')
    .replace(/`[^`\n]*`/gu, ' ')
    .replace(/!?\[([^\]\n]+)\]\([^\n)]+\)/gu, '$1')
    .replace(/https?:\/\/\S+|<[^>]+>|\b[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\b|\b[A-Za-z0-9_=-]{24,}\b/giu, ' ')
    .replace(/^\s*(?:#{1,6}\s+|[-+*]\s+|>+\s*)|[*~_|]/gmu, ' ')
    .replace(/\s+/gu, ' ').trim().slice(0, Math.min(900, Speech.maxSpeechInputLength || 900));
}
