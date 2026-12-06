import type { Account } from './account';
import { suggestions } from './data';

function phrase(value?: string | null) {
  return value?.trim().replace(/\s+/g, ' ').replace(/[.!?]+$/, '').slice(0, 100);
}

export function assistantPrompts(account: Account | null, followed?: string | null) {
  if (!account?.preferences.privacy.personalization) return suggestions;
  const occupation = phrase(account.profile.occupation);
  const interest = phrase([...account.interests].filter(item => item.active).sort((a, b) => b.priority - a.priority)[0]?.topic);
  const goal = phrase([...account.goals].filter(item => item.status === 'active').sort((a, b) => b.priority - a.priority)[0]?.title);
  const topic = phrase(followed);
  return [...[
    occupation && `What skills could I improve in my role as ${occupation}?`,
    goal && `Help me choose a next step for this goal: ${goal}.`,
    topic && `What’s new on Radar about ${topic}?`,
    interest && `Give me a short exercise to learn more about ${interest}.`,
  ].filter((prompt): prompt is string => !!prompt), ...suggestions].slice(0, 4);
}
