import { useEffect, useState } from 'react';
import { Copy, Notice, Option, SectionHeading } from '../ui';
import { useJarvis } from '../state';
import type { AccountPreferences } from '../account';
import { platformSpeech, speechLanguage, voiceChoices } from '../voice/speech';

const languages = [
  ['account', 'Use account language'], ['auto', 'Detect the spoken language'], ['id', 'Bahasa Indonesia'], ['en', 'English'],
] as const;
const rates = [[0.85, 'Slower'], [1, 'Standard'], [1.15, 'Faster']] as const;

export function VoiceSettings({ save, busy }: { save: (patch: Partial<AccountPreferences['voice']>) => void; busy: boolean }) {
  const { account, prefs } = useJarvis();
  const voice = account?.preferences.voice;
  const [voices, setVoices] = useState<Awaited<ReturnType<typeof platformSpeech.voices>>>([]);
  useEffect(() => {
    if (!platformSpeech.available()) return;
    let active = true;
    const load = () => void platformSpeech.voices().then(choices => { if (active) setVoices(choices); }).catch(() => {});
    load();
    if (typeof window !== 'undefined') window.speechSynthesis?.addEventListener('voiceschanged', load);
    return () => { active = false; if (typeof window !== 'undefined') window.speechSynthesis?.removeEventListener('voiceschanged', load); };
  }, []);

  if (!voice) return null;
  const available = voiceChoices(voices, speechLanguage(voice.language, prefs.profile.language));
  const change = (patch: Partial<AccountPreferences['voice']>) => { if (!busy) save(patch); };
  return <>
    <Option label="Enable Voice Mode" selected={voice.enabled} onPress={() => change({ enabled: !voice.enabled })} />
    <Copy tone="muted">Tap once to start a recording and again to stop. You review each transcript before it becomes an Assistant message.</Copy>
    <Option label="Show transcript by default" selected={voice.transcript} onPress={() => change({ transcript: !voice.transcript })} />
    <Copy tone="muted">This changes what Voice Mode displays. Adjust conversation retention and memory separately in Privacy and security.</Copy>
    <Option label="Haptic feedback" selected={voice.haptics} onPress={() => change({ haptics: !voice.haptics })} />
    <SectionHeading title="Recognition language" />
    {languages.map(([value, label]) => <Option key={value} label={label} selected={value === voice.language}
      onPress={() => change({ language: value, voiceId: null })} />)}
    <SectionHeading title="Speech playback" />
    <Copy tone="muted">Replies play when you press Play. Your device or browser provides speech voices and may use a network service.</Copy>
    <Option label="Automatic voice" selected={voice.voiceId === null} onPress={() => change({ voiceId: null })} />
    {available.map(item => <Option key={item.identifier} label={item.name} selected={item.identifier === voice.voiceId}
      onPress={() => change({ voiceId: item.identifier })} />)}
    {!available.length && <Notice text="No selectable voices were reported for this language. The device may still supply a default voice." />}
    {rates.map(([rate, label]) => <Option key={rate} label={label} selected={rate === voice.rate} onPress={() => change({ rate })} />)}
    <SectionHeading title="External speech processing" />
    <Copy tone="muted">When this server uses OpenAI for recognition, a recording and optional language hint are sent to OpenAI after you stop recording. JARVIS discards the audio. This choice is separate from microphone permission and Assistant text processing.</Copy>
    <Option label="Allow external speech recognition" selected={voice.externalConsent} onPress={() => change({ externalConsent: !voice.externalConsent })} />
  </>;
}
