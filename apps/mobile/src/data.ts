export const interests = ['Art & culture', 'Science', 'Design', 'Wellbeing', 'Music', 'Business', 'Travel', 'Technology', 'Food', 'Books', 'Nature', 'Personal finance'];
export const goals = ['Stay informed', 'Find inspiration', 'Learn something new', 'Make time for deep work', 'Build healthier routines', 'Organize my ideas'];
export const languages = ['English', 'Bahasa Indonesia', 'Español', 'Français', '日本語'];

export const sources = [
  { id: 'earth', name: 'NASA Earth Observatory', type: 'Science & nature', initials: 'EO', url: 'https://science.nasa.gov/earth/earth-observatory/' },
  { id: 'studio', name: 'The Creative Independent', type: 'Art & design', initials: 'CI', url: 'https://thecreativeindependent.com/' },
  { id: 'well', name: 'Greater Good', type: 'Wellbeing', initials: 'GG', url: 'https://greatergood.berkeley.edu/' },
  { id: 'money', name: 'Consumer Financial Protection Bureau', type: 'Personal finance', initials: 'CF', url: 'https://www.consumerfinance.gov/' },
] as const;

export type Discovery = {
  id: string;
  source: (typeof sources)[number]['id'];
  category: string;
  title: string;
  excerpt: string;
  minutes: number;
  relevance: string;
  paragraphs: string[];
  image?: number;
};

export const discoveries: Discovery[] = [
  {
    id: 'forest', source: 'earth', category: 'SCIENCE', title: 'The hidden life of coastal fog',
    excerpt: 'What a passing cloud gives back to a forest.',
    minutes: 4, image: require('../assets/forest.jpg'),
    relevance: 'This sample shows how a story about the natural world could match an interest in Science.',
    paragraphs: [
      'From above, coastal fog looks like a soft blanket draped over a landscape. At ground level, it is water in motion. Tiny droplets collect on needles and drip toward the soil, reshaping what a dry season feels like beneath the canopy.',
      'That small exchange explains why ecologists look at more than rainfall when they study coastal forests. The timing of fog, the shape of a hillside, and the texture of a leaf all change how much water reaches a root.',
      'Next time fog rolls in, pay attention to where it settles. A landscape can make the weather visible.',
    ],
  },
  {
    id: 'attention', source: 'studio', category: 'DESIGN', title: 'A quieter way to pay attention',
    excerpt: 'A small practice for making space for ideas.',
    minutes: 6,
    relevance: 'This sample connects Design with a practical exercise for making time for deep work.',
    paragraphs: [
      'A creative practice can begin with an ordinary observation. Keep a page for details you might otherwise forget: the color of an empty café, a line you overheard, or the feeling of light shifting across a room.',
      'Return to the page a week later. Look for the two details you still remember. Their connection might point to a question worth following.',
    ],
  },
  {
    id: 'pause', source: 'well', category: 'WELLBEING', title: 'A small break that actually feels like one',
    excerpt: 'A three-minute practice between tasks.',
    minutes: 3,
    relevance: 'This sample sits in Wellbeing and fits a goal of building healthier routines.',
    paragraphs: [
      'A break can be as simple as looking away from your screen and noticing what your body is doing. Before the next task, try releasing your shoulders and letting your eyes find something farther away.',
      'Notice how the transition feels. A pause is a chance to choose what deserves attention next.',
    ],
  },
  {
    id: 'money', source: 'money', category: 'MONEY', title: 'Give recurring expenses a second look',
    excerpt: 'A simple way to review the things you pay for every month.',
    minutes: 5,
    relevance: 'This sample shows how Radar can make room for practical topics such as personal finance.',
    paragraphs: [
      'Recurring charges are easy to overlook because each one is familiar. Group them by the purpose they serve and look at the annual total alongside the cost per month.',
      'Start with a single question: Which of these purchases would you choose again today?',
    ],
  },
];

export const integrations = [
  { id: 'lapse', name: 'Lapse', category: 'PERSONAL ORGANIZATION', description: 'Bring expiry dates and reminders into your daily view.', permissions: ['Read item titles and expiry dates', 'Read upcoming reminders'], available: true },
  { id: 'github', name: 'GitHub', category: 'DEVELOPER TOOLS', description: 'Keep track of changes and conversations in your projects.', permissions: ['Read selected repository metadata', 'Read pull request and issue summaries'], available: true },
  { id: 'calendar', name: 'Calendar', category: 'PRODUCTIVITY', description: 'Put upcoming events in context with the rest of your day.', permissions: ['Read titles and times from selected calendars'], available: false },
  { id: 'reading', name: 'Reading list', category: 'KNOWLEDGE', description: 'Pick up useful ideas from wherever you save your reading.', permissions: ['Read selected saved titles and links'], available: false },
] as const;

export const suggestions = ['What should I focus on today?', 'Summarize my daily briefing', 'Give me a five-minute learning break'];

export const demoResponse = `A small plan for a clearer day

Start with **one thing worth finishing**, then keep a little room for discovery.

- Give your most important task a 25-minute block.
- Save one story from Radar for later.
- Take a short break before starting something new.

> This is a sample response. JARVIS is not reading your calendar or calling an AI provider.`;

export function formatDay(date: Date, language = 'English', timeZone?: string) {
  const locales: Record<string, string> = {
    'Bahasa Indonesia': 'id-ID', 'Español': 'es', 'Français': 'fr', '日本語': 'ja',
  };
  return new Intl.DateTimeFormat(locales[language] ?? 'en-US', {
    weekday: 'long', month: 'long', day: 'numeric', timeZone,
  }).format(date);
}
