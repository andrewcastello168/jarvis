import { useEffect, useState } from 'react';
import { Copy, Notice, Option, SectionHeading } from '../ui';
import { useJarvis } from '../state';
import type { AccountPreferences } from '../account';
import { platformSpeech, speechLanguage, voiceChoices } from '../voice/speech';

const languages = [
  ['account', 'Use account language'], ['id', 'Bahasa Indonesia'], ['en', 'English'],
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
    <Copy tone="muted">Start the microphone when you’re ready. You can review each transcript or have Voice Mode send it automatically.</Copy>
    <Option label="Show transcript by default" selected={voice.transcript} onPress={() => change({ transcript: !voice.transcript })} />
    <Copy tone="muted">This changes what Voice Mode displays. Adjust conversation retention and memory separately in Privacy and security.</Copy>
    <Option label="Haptic feedback" selected={voice.haptics} onPress={() => change({ haptics: !voice.haptics })} />
    <SectionHeading title="Recognition language" />
    {languages.map(([value, label]) => <Option key={value} label={label} selected={value === voice.language || (value === 'account' && voice.language === 'auto')}
      onPress={() => change({ language: value, voiceId: null })} />)}
    <SectionHeading title="Speech playback" />
    <Copy tone="muted">Your device or browser provides speech recognition and playback and may use its own network service. JARVIS receives the message as text.</Copy>
    <Option label="Automatic voice" selected={voice.voiceId === null} onPress={() => change({ voiceId: null })} />
    {available.map(item => <Option key={item.identifier} label={item.name} selected={item.identifier === voice.voiceId}
      onPress={() => change({ voiceId: item.identifier })} />)}
    {!available.length && <Notice text="No selectable voices were reported for this language. The device may still supply a default voice." />}
    {rates.map(([rate, label]) => <Option key={rate} label={label} selected={rate === voice.rate} onPress={() => change({ rate })} />)}
    <SectionHeading title="Conversation flow" />
    <Option label="Send recognized messages automatically" selected={voice.autoSubmit} onPress={() => change({ autoSubmit: !voice.autoSubmit })} />
    <Option label="Play Assistant replies automatically" selected={voice.autoPlayback} onPress={() => change({ autoPlayback: !voice.autoPlayback })} />
    <Option label="Resume listening after playback" selected={voice.continuous} onPress={() => change({ continuous: !voice.continuous })} />
    <Copy tone="muted">Automatic listening resumes after a reply plays only while your microphone session is active and Voice Mode is in the foreground.</Copy>
  </>;
}
