import { z } from 'zod';
import { ApiError } from '../http';

export type SpeechLanguage = 'id' | 'en';
export interface SpeechToTextProvider {
  readonly model: string;
  transcribe(recording: Buffer, hint: SpeechLanguage | undefined, signal: AbortSignal): Promise<{ text: string; language?: SpeechLanguage }>;
}

export const SPEECH_TRANSPORT = Symbol('JARVIS_SPEECH_TRANSPORT');
const endpoint = 'https://api.openai.com/v1/audio/transcriptions';
const speechResponse = z.object({
  text: z.string().trim().max(4000),
  languages: z.array(z.object({ code: z.string().max(15) })).max(20).optional(),
});
export const speechUnavailable = () => new ApiError(503, 'VOICE_PROVIDER', 'Speech recognition is currently unavailable.');

export class MockSpeech implements SpeechToTextProvider {
  readonly model = 'jarvis-voice-fixture';

  async transcribe(_recording: Buffer, hint: SpeechLanguage | undefined, signal: AbortSignal) {
    signal.throwIfAborted();
    return {
      text: hint === 'id' ? 'Apa yang bisa saya pelajari hari ini?' : 'What can I learn today?',
      language: hint ?? 'en' as const,
    };
  }
}

export class OpenAiSpeech implements SpeechToTextProvider {
  readonly model = 'gpt-transcribe';

  constructor(private readonly key: string, private readonly transport: typeof fetch) {}

  async transcribe(recording: Buffer, hint: SpeechLanguage | undefined, signal: AbortSignal): ReturnType<SpeechToTextProvider['transcribe']> {
    const body = new FormData();
    body.set('model', this.model);
    body.set('response_format', 'json');
    body.set('chunking_strategy', 'auto');
    if (hint) body.set('languages[]', hint);
    body.set('file', new Blob([new Uint8Array(recording)], { type: 'audio/wav' }), 'recording.wav');
    const response = await this.transport(endpoint, {
      method: 'POST', signal, redirect: 'error', headers: { Authorization: 'Bearer ' + this.key }, body,
    });
    if (!response.ok || !response.body) {
      await response.body?.cancel().catch(() => {});
      throw speechUnavailable();
    }
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let size = 0;
    let payload = '';
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        size += value.length;
        if (size > 65536) throw speechUnavailable();
        payload += decoder.decode(value, { stream: true });
      }
      const validated = speechResponse.parse(JSON.parse(payload + decoder.decode()));
      const detected = validated.languages?.[0]?.code.toLowerCase();
      return { text: validated.text, language: detected === 'id' || detected === 'en' ? detected : undefined };
    } finally {
      await reader.cancel().catch(() => {});
      reader.releaseLock();
    }
  }
}
