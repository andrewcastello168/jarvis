import { Inject, Injectable } from '@nestjs/common';
import type { Request } from 'express';
import type { Knex } from 'knex';
import { CONFIG, DB, type Config } from '../config';
import { ApiError } from '../http';
import { decodeRecording, formatFor, maxSeconds, readRecording } from './audio';
import { voiceDefaults } from './config';
import { MockSpeech, OpenAiSpeech, SPEECH_TRANSPORT, speechUnavailable, type SpeechLanguage } from './providers';

const table = 'jarvis_speech_usage';
const retentionMs = 30 * 86400000;

interface VoicePreferences {
  enabled?: boolean;
  externalConsent?: boolean;
  language?: 'account' | 'auto' | SpeechLanguage;
}

@Injectable()
export class VoiceService {
  private readonly active = new Set<string>();

  constructor(@Inject(DB) private readonly db: Knex, @Inject(CONFIG) private readonly config: Config,
    @Inject(SPEECH_TRANSPORT) private readonly transport: typeof fetch) {}

  private async userVoice(user: string, db = this.db) {
    const account = await db('jarvis_preferences as p').join('jarvis_users as u', 'u.id', 'p.user_id')
      .join('jarvis_profiles as profile', 'profile.user_id', 'p.user_id')
      .where({ 'p.user_id': user, 'u.status': 'active' })
      .first<{ voice: VoicePreferences; language: string }>('p.voice', 'profile.language');
    return account ? { ...voiceDefaults, ...account.voice, profileLanguage: account.language } : { ...voiceDefaults, enabled: false, profileLanguage: '' };
  }

  async status(user: string) {
    const choice = await this.userVoice(user);
    const mode = this.config.voice.mode;
    return {
      mode, enabled: choice.enabled, consentRequired: mode === 'openai' && !choice.externalConsent,
      maxSeconds, maxBytes: this.config.voice.bytes,
    };
  }

  private assertAllowed(choice: Awaited<ReturnType<VoiceService['userVoice']>>) {
    if (!choice.enabled) throw new ApiError(403, 'VOICE_DISABLED', 'Voice Mode is disabled in your preferences.');
    if (this.config.voice.mode === 'openai' && !choice.externalConsent) {
      throw new ApiError(403, 'VOICE_CONSENT', 'Allow external speech recognition in Voice preferences first.');
    }
  }

  private reserve(user: string, requestId: string, durationMs: number, model: string, signal: AbortSignal) {
    const voice = this.config.voice;
    return this.db.transaction(async tx => {
      // Protect application-wide limits across processes without serializing provider calls.
      await tx.raw("select pg_advisory_xact_lock(hashtext(current_schema()), 70401)");
      signal.throwIfAborted();
      this.assertAllowed(await this.userVoice(user, tx));
      const now = new Date();
      await tx(table).where({ status: 'running' }).where('deadline_at', '<=', now)
        .update({ status: 'ambiguous', finished_at: now });
      await tx(table).whereIn('request_id', tx(table).select('request_id').where('started_at', '<', new Date(+now - retentionMs)).limit(100))
        .where('started_at', '<', new Date(+now - retentionMs)).delete();

      if (await tx(table).where({ user_id: user, request_id: requestId }).first('request_id')) {
        throw new ApiError(409, 'VOICE_DUPLICATE', 'This recording was already submitted. Record a new turn if needed.');
      }
      const utcDay = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
      const minute = new Date(+now - 60000);
      const counters = await tx.raw<{ rows: { user_count: string; app_count: string; user_running: string; app_running: string;
        user_duration: string; app_duration: string; user_cost: string; app_cost: string }[] }>(`
        select count(*) filter (where user_id = ? and started_at >= ?) as user_count,
          count(*) filter (where started_at >= ?) as app_count,
          count(*) filter (where user_id = ? and status = 'running') as user_running,
          count(*) filter (where status = 'running') as app_running,
          coalesce(sum(duration_ms) filter (where user_id = ? and started_at >= ?), 0) as user_duration,
          coalesce(sum(duration_ms) filter (where started_at >= ?), 0) as app_duration,
          coalesce(sum(reserved_micros) filter (where user_id = ? and started_at >= ? and status <> 'failed'), 0) as user_cost,
          coalesce(sum(reserved_micros) filter (where started_at >= ? and status <> 'failed'), 0) as app_cost
        from jarvis_speech_usage where started_at >= least(?::timestamptz, ?::timestamptz)
      `, [user, minute, minute, user, user, utcDay, utcDay, user, utcDay, utcDay, minute, utcDay]);
      const stats = counters.rows[0];
      if (Number(stats.user_running) >= 1 || Number(stats.app_running) >= 4 ||
          Number(stats.user_count) >= voice.userRate || Number(stats.app_count) >= voice.appRate) {
        throw new ApiError(429, 'VOICE_RATE', 'Speech recognition is busy. Wait a moment before recording again.');
      }
      const simulated = voice.mode === 'mock';
      const reserve = simulated ? 0 : Math.ceil(durationMs / 1000) * voice.reserveMicros;
      if (Number(stats.user_duration) + durationMs > voice.userSeconds * 1000 ||
          Number(stats.app_duration) + durationMs > voice.appSeconds * 1000 ||
          Number(stats.user_cost) + reserve > voice.userMicros || Number(stats.app_cost) + reserve > voice.appMicros) {
        throw new ApiError(429, 'VOICE_BUDGET', 'The daily speech recognition allowance has been reached.');
      }
      await tx(table).insert({ user_id: user, request_id: requestId, duration_ms: durationMs, reserved_micros: reserve,
        provider: voice.mode, model, simulated, status: 'running', started_at: now, deadline_at: new Date(+now + voice.timeout + 15000) });
    });
  }

  async transcribe(user: string, requestId: string, req: Request, signal: AbortSignal) {
    if (this.config.voice.mode === 'disabled') throw speechUnavailable();
    const format = formatFor(req.get('content-type'));
    if (this.active.has(user) || this.active.size >= 4) {
      throw new ApiError(429, 'VOICE_RATE', 'Speech recognition is busy. Wait for the current request.');
    }
    this.active.add(user);
    try {
      this.assertAllowed(await this.userVoice(user));
      const upload = AbortSignal.any([signal, AbortSignal.timeout(12000)]);
      const bytes = await readRecording(req, this.config.voice.bytes, upload);
      const decoded = await decodeRecording(bytes, format, signal);
      const simulated = this.config.voice.mode === 'mock';
      const provider = simulated ? new MockSpeech() : new OpenAiSpeech(this.config.voice.key, this.transport);
      await this.reserve(user, requestId, decoded.durationMs, provider.model, signal);
      const request = this.db(table).where({ user_id: user, request_id: requestId, status: 'running' });
      let dispatched = false;
      try {
        const choice = await this.userVoice(user);
        this.assertAllowed(choice);
        const hint = choice.language === 'account' ? choice.profileLanguage === 'Bahasa Indonesia' ? 'id' : choice.profileLanguage === 'English' ? 'en' : undefined
          : choice.language === 'auto' ? undefined : choice.language;
        signal.throwIfAborted();
        dispatched = true;
        const result = await provider.transcribe(decoded.wav, hint, AbortSignal.any([signal, AbortSignal.timeout(this.config.voice.timeout)]));
        if (!await request.clone().update({ status: 'completed', finished_at: new Date(),
          estimated_micros: simulated ? 0 : Math.ceil(decoded.durationMs * 75 / 1000) })) throw speechUnavailable();
        this.assertAllowed(await this.userVoice(user));
        if (!result.text) throw new ApiError(422, 'VOICE_EMPTY', 'No speech was recognized. Try another recording.');
        return { transcription: result.text, language: result.language ?? hint ?? null, simulated };
      } catch (error) {
        await request.clone().update({ status: dispatched && !simulated ? 'ambiguous' : 'failed', finished_at: new Date() });
        if (error instanceof ApiError) throw error;
        throw speechUnavailable();
      }
    } finally { this.active.delete(user); }
  }
}
