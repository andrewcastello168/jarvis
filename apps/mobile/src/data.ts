export const languages = ['English', 'Bahasa Indonesia', 'Español', 'Français', '日本語'];

export const integrations = [
  { id: 'lapse', name: 'Lapse', category: 'PERSONAL ORGANIZATION', description: 'Bring expiry dates and reminders into your daily view.', permissions: ['Read item titles and expiry dates', 'Read upcoming reminders'], available: true },
  { id: 'github', name: 'GitHub', category: 'DEVELOPER TOOLS', description: 'Keep track of changes and conversations in your projects.', permissions: ['Read selected repository metadata', 'Read pull request and issue summaries'], available: true },
  { id: 'calendar', name: 'Calendar', category: 'PRODUCTIVITY', description: 'Put upcoming events in context with the rest of your day.', permissions: ['Read titles and times from selected calendars'], available: false },
  { id: 'reading', name: 'Reading list', category: 'KNOWLEDGE', description: 'Pick up useful ideas from wherever you save your reading.', permissions: ['Read selected saved titles and links'], available: false },
] as const;

export const suggestions = ['What should I focus on today?', 'Help me plan a focused afternoon', 'Give me a five-minute learning break'];

export function formatDay(date: Date, language = 'English', timeZone?: string) {
  const locales: Record<string, string> = {
    'Bahasa Indonesia': 'id-ID', 'Español': 'es', 'Français': 'fr', '日本語': 'ja',
  };
  return new Intl.DateTimeFormat(locales[language] ?? 'en-US', {
    weekday: 'long', month: 'long', day: 'numeric', timeZone,
  }).format(date);
}
