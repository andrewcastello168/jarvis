import { renderShell, resolvePath, engineLinks } from './navigation.js';
import { AIEngine, type TestResult } from './engine.js';
import {
  esc,
  fmt,
  when,
  brand,
  badge,
  btn,
  heading,
  card,
  metric,
  subtitle,
  row,
  notice,
  actions,
  table,
  field,
  options,
  select,
  tick,
  pair,
} from './ui.js';

const root = document.querySelector<HTMLElement>('#app')!;
const editor = document.querySelector<HTMLDialogElement>('#editor')!;
const toast = document.querySelector<HTMLElement>('#toast')!;
const origin = document.querySelector<HTMLMetaElement>('meta[name=api]')!.content;
const jobTitles: Record<string, string> = {
  topics: 'Source discovery',
  discovery: 'Article polling & retries',
  radar: 'Radar ranking',
  proactive: 'Briefing dispatcher',
  notifications: 'Notification delivery',
  cleanup: 'Retention cleanup',
};
const labels: Record<string, string> = {
  assistant_chat: 'General Assistant',
  article_summary: 'Article summarization',
  provider_probe: 'Test prompt',
  interest_recommendation: 'Topic recommendations',
  interest_validation: 'Topic validation',
  topic_resolution: 'Topic normalization',
  topic_expansion: 'Topic expansion',
  topic_source_relevance: 'Source relevance',
  memory_extraction: 'Memory extraction',
  radar_scoring: 'Radar ranking',
  daily_briefing: 'Daily briefing',
  plugin_routing: 'Plugin routing',
  article_classification: 'Article classification',
  complex_reasoning: 'Complex reasoning',
  default: 'Global default',
};
type Audit = {
  occurred_at: string;
  actor_id: string;
  email?: string;
  action: string;
  target: string;
  detail: object;
};
type Overview = {
  admin: { email: string; role: string; displayName?: string };
  counts: Record<string, number>;
  trend: { day: string; tokens: number }[];
  recent: Audit[];
  automatic: boolean;
  checkedAt: string;
  queryMs: number;
  lastRun: string | null;
  configured: boolean;
};
type User = {
  id: string;
  display_name: string;
  email: string;
  role: string;
  status: string;
  ai_access: string;
  ai_tokens: number | null;
  ai_requests: number | null;
  today_tokens: number;
  today_requests: number;
  sessions: number;
  following: number;
  tokens: number;
};
type Topic = {
  id: string;
  name: string;
  paused: boolean;
  aliases: string[];
  articles: number;
  sources: number;
  subscribers: number;
  discovery: string;
};
type Source = {
  id: string;
  name: string;
  validated_at: string | null;
  connector: string;
  poll_interval_seconds: number;
  last_successful_poll_at: string | null;
  last_poll_at: string | null;
  endpoint_url: string;
  channels: string[];
  status: string;
  consecutive_failures: number;
  articles: number;
};
type Run = { name: string; started_at: string; status: string; details: object; actor_id?: string };
type Job = {
  growing: boolean;
  heartbeat_at: string | null;
  success_at: string | null;
  failure_at: string | null;
  requested_at: string | null;
  stale: boolean;
  due: number;
  attempts: number;
  retry_at: string | null;
  name: string;
  enabled: boolean;
  minutes: number;
  next_at: string;
  lease_until: string;
  last?: Run;
};
type Usage = {
  user_id: string;
  purpose: string;
  provider_key: string;
  model_id: string;
  display_name: string;
  access_mode: string;
  tokens: number;
  requests: number;
  micros: number;
  simulated: boolean;
};
type System = {
  owner: string;
  encryption: boolean;
  settings: {
    recommendations: number;
    aiRequests: number;
    followLimit: number;
    briefings: number;
    retention: number;
    briefingTime: string;
    registration: boolean;
    allowByok: boolean;
  };
};
let token = '',
  path = '',
  page = '',
  section = 0,
  sub = '',
  filter = 'all',
  search = '',
  days = 7,
  offset = 0,
  version = 0,
  messageTimer = 0;
let home: Overview,
  users: User[] = [],
  topics: Topic[] = [],
  sources: Source[] = [],
  schedules: Job[] = [];
let renewing: Promise<void> | undefined;
const owner = () => home.admin.role === 'owner';
const api = async <T>(
  path: string,
  method = 'GET',
  body?: object,
  retry = true,
  signal?: AbortSignal,
): Promise<T> => {
  const res = await fetch(origin + path, {
    method,
    signal,
    credentials: 'include',
    cache: 'no-store',
    redirect: 'error',
    headers: {
      ...(body && { 'Content-Type': 'application/json' }),
      ...(token && { Authorization: 'Bearer ' + token }),
    },
    body: body && JSON.stringify(body),
  });
  if (res.status === 401 && retry && token && path.startsWith('/admin/')) {
    renewing ??= authenticate('refresh', {}).finally(() => {
      renewing = undefined;
    });
    try {
      await renewing;
    } catch {
      login('Your session expired. Sign in again.');
      throw Error('Signed out.');
    }
    return api(path, method, body, false, signal);
  }
  const data = res.status === 204 ? {} : await res.json().catch(() => null);
  if (!res.ok || !data) {
    const error = Error(
      data?.error?.fields?.map((f: { path: string; message: string }) => f.path + ' · ' + f.message).join(' · ') ||
        data?.error?.message ||
        'The API is unavailable. Check your connection.',
    );
    throw Object.assign(error, { traceId: data?.error?.traceId });
  }
  return data;
};
async function authenticate(action: string, body: object) {
  const data = await api<{ accessToken: string }>('/auth/' + action, 'POST', body, false);
  token = data.accessToken;
}
const fail = (e: unknown) => (e instanceof Error ? e.message : 'Unable to finish this action.');
function notify(message: string) {
  toast.textContent = message;
  clearTimeout(messageTimer);
  messageTimer = window.setTimeout(() => {
    toast.textContent = '';
  }, 4400);
}
function login(message = '') {
  ai.reset();
  path = page = '';
  document.title = 'Sign in · JARVIS Admin';
  document.body.classList.remove('ai');
  ++version;
  token = '';
  users = [];
  sources = [];
  topics = [];
  schedules = [];
  editor.close();
  editor.replaceChildren();
  root.innerHTML =
    '<main class="login"><form class="card">' +
    brand +
    '<h1>Sign in</h1><p class="muted">Use your JARVIS management account.</p>' +
    field('email', 'Email address', '', 'email', 'required autocomplete="username"') +
    field('password', 'Password', '', 'password', 'required autocomplete="current-password"') +
    '<div role="alert" class="error">' +
    esc(message) +
    '</div><button class="btn">Sign in</button></form></main>';
  root.querySelector('form')!.onsubmit = async (e) => {
    e.preventDefault();
    const form = e.currentTarget as HTMLFormElement;
    form.querySelector<HTMLElement>('.error')!.textContent = '';
    const button = form.querySelector('button')!;
    button.disabled = true;
    try {
      await authenticate('login', Object.fromEntries(new FormData(form)));
      home = await api('/admin/overview');
      await navigate();
    } catch (e) {
      if (token) await api('/auth/logout', 'POST', {}).catch(() => {});
      login(fail(e));
    } finally {
      button.disabled = false;
    }
  };
}

function overview() {
  const c = home.counts;
  const delayed = home.lastRun && Date.parse(home.checkedAt) - Date.parse(home.lastRun) > 240000;
  const services = [
    [
      'Radar ingestion',
      fmt(c.sources) + ' active sources',
      fmt(c.articles) + ' articles',
      badge(Number(c.retries) ? 'delayed' : Number(c.sources) ? 'active' : 'not configured'),
    ],
    [
      'Daily briefings',
      when(home.lastRun),
      'Automatic dispatch',
      badge(!home.automatic ? 'paused' : !home.lastRun ? 'unconfirmed' : delayed ? 'delayed' : 'observed'),
    ],
    [
      'AI Engine',
      fmt(c.providers) + ' providers',
      'Shared access',
      badge(Number(c.providers) ? 'enabled' : 'not configured'),
    ],
    [
      'Background jobs',
      fmt(c.failures) + ' alerts',
      'Last 24 hours',
      badge(Number(c.failures) ? 'review' : 'no alerts'),
    ],
    ['Database', when(home.checkedAt), fmt(home.queryMs) + ' ms', badge('connected')],
  ];
  return (
    heading('Overview', '', btn('Refresh', 'refresh', '', 'primary')) +
    '<div class="stack">' +
    card('Service activity', table(['Service', 'Last check or count', 'Details', 'Status'], services)) +
    card(
      'Recent changes',
      home.recent
        .map((x) => '<div class="activity-row">' + subtitle(x.action, when(x.occurred_at)) + '</div>')
        .join('') || 'No changes recorded.',
      btn('View logs', 'go', 'audit'),
    ) +
    '</div>'
  );
}
const tabs = (values: string[][]) =>
  '<div class="tabs">' +
  values
    .map(([key, label]) => btn(label, 'tab', key, 'tab ' + ((sub || values[0][0]) === key ? 'active' : '')))
    .join('') +
  '</div>';
const listPath = () => '?' + new URLSearchParams({ q: search, filter, offset: String(offset) });
const tools = (placeholder: string, filters: string[] = []) =>
  '<form id="filters" class="filterbar"><div class="search"><input id="query" type="search" aria-label="' +
  placeholder +
  '" placeholder="' +
  placeholder +
  '" value="' +
  esc(search) +
  '"></div>' +
  (filters.length
    ? '<select id="filter" aria-label="Filter">' +
      options(
        ['all', ...filters].map((key) => [
          key,
          key === 'all' ? 'All' : key === 'disabled' ? (page === 'users' ? 'AI disabled' : 'Paused') : key,
        ]),
        filter,
      ) +
      '</select>'
    : '') +
  '<button class="btn secondary">Search</button></form>';
const pager = (count: number) =>
  offset || count > 50
    ? '<div class="row gap">' +
      btn('Previous', 'previous', '', 'secondary', !offset) +
      btn('Next', 'next', '', 'secondary', count <= 50) +
      '</div>'
    : '';
const accessLabel = (key: string) =>
  key === 'managed' ? 'Managed provider' : key === 'byok' ? 'Personal API key' : 'AI disabled';
function accounts() {
  return (
    heading('Users', 'Manage roles, AI quotas, access and sessions.') +
    card(
      'Registered users',
      tools('Search name or email', [
        'active',
        'suspended',
        'owner',
        'admin',
        'user',
        'managed',
        'byok',
        'disabled',
      ]) +
        table(
          ['User', 'Role', 'Account', 'AI access', 'Tokens', 'Following', 'Actions'],
          users
            .slice(0, 50)
            .map((u) => [
              subtitle(u.display_name, u.email),
              badge(u.role),
              badge(u.status === 'disabled' ? 'suspended' : u.status),
              accessLabel(u.ai_access),
              fmt(u.tokens),
              fmt(u.following),
              actions(btn('Manage', 'user', u.id)),
            ]),
        ) +
        pager(users.length),
    )
  );
}
function health(result: TestResult) {
  return result.testedAt
    ? badge(result.testOk ? 'validated' : 'failed') + ' ' + when(result.testedAt)
    : badge('unconfirmed');
}
// Public publisher feeds only. Nothing is fetched until an administrator approves
// the association. All registrations use the existing validated source endpoint.
const publisherFeeds = [
  ['Artificial Intelligence', 'TechCrunch · AI', 'https://techcrunch.com/category/artificial-intelligence/feed/'],
  ['Cloud Computing', 'AWS · What’s New', 'https://aws.amazon.com/about-aws/whats-new/recent/feed/'],
  ['Software Engineering', 'GitHub · Engineering', 'https://github.blog/engineering/feed/'],
  ['Technology', 'BBC · Technology', 'https://feeds.bbci.co.uk/news/technology/rss.xml'],
  ['Artificial Intelligence', 'OpenAI · News', 'https://openai.com/news/rss.xml'],
  ['Cloud Computing', 'AWS · News Blog', 'https://aws.amazon.com/blogs/aws/feed/'],
  ['Software Engineering', 'InfoQ', 'https://www.infoq.com/feed/'],
  ['Technology', 'Ars Technica', 'https://feeds.arstechnica.com/arstechnica/index'],
] as const;

function setupFeeds(choices: Topic[]) {
  const selected = new Set<string>();
  const feeds = publisherFeeds.flatMap(([channel, name, endpoint]) => {
    const topic = choices.find((t) => !t.paused && t.name === channel);
    if (!topic) return [];
    const checked = Number(topic.subscribers) > 0 && !Number(topic.sources) && !selected.has(topic.id);
    if (checked) selected.add(topic.id);
    return [{ topic, name, endpoint, checked }];
  }).sort((a, b) => Number(b.checked) - Number(a.checked));
  if (!feeds.length) return notify('No matching active topics. Use Sources → Add source for a custom feed.');
  const start = version;
  drawer(
    'Set up feeds',
    '<p class="muted" role="status" id="feed-status">Each feed links all its articles to one topic. ' +
      (selected.size ? 'We preselected feeds for followed topics with no source.' : 'Choose the publishers to connect.') +
      '</p>' +
      feeds.map(({ topic, name, endpoint, checked }, index) =>
        `<label class="feed-option"><input name="feed${index}" type="checkbox" ${checked ? 'checked' : ''}>
          <span><strong>${esc(topic.name)}</strong><span>${esc(name)}</span>
          <small>${esc(endpoint)}</small><output aria-live="polite"></output></span></label>`,
      ).join(''),
    async (data) => {
      const form = editor.querySelector('form')!;
      const rows = Array.from(form.querySelectorAll<HTMLInputElement>('input'));
      const pending = rows.filter((input) => data.has(input.name));
      if (!pending.length) throw Error('Choose at least one feed.');
      const status = form.querySelector<HTMLElement>('#feed-status')!;
      const submit = form.querySelector<HTMLButtonElement>('[type=submit]')!;
      let saved = 0;
      status.scrollIntoView({ block: 'nearest' });
      rows.forEach((input) => { input.disabled = true; });
      for (const [index, input] of pending.entries()) {
        if (!form.isConnected || !editor.open || start !== version) return;
        const { name, topic, endpoint } = feeds[rows.indexOf(input)];
        const output = input.parentElement!.querySelector('output')!;
        output.className = '';
        output.textContent = 'Checking publisher…';
        status.textContent = `Checking ${index + 1} of ${pending.length} · ${name}`;
        submit.textContent = `Importing ${index + 1} of ${pending.length}…`;
        try {
          const { recent } = await api<{ recent: number }>('/admin/sources', 'POST', {
            topicId: topic.id, name, endpoint, wholeFeed: true,
          });
          output.textContent = recent ? `Connected · ${fmt(recent)} recent ${recent === 1 ? 'article' : 'articles'}`
            : 'Connected · No articles in the last 7 days. Try another feed for more coverage.';
          output.className = 'connected';
          input.checked = false;
          saved++;
        } catch (error) {
          output.textContent = fail(error);
          output.className = 'failed';
        }
      }
      if (!form.isConnected || !editor.open || start !== version) return;
      rows.forEach((input) => { input.disabled = !!input.parentElement!.querySelector('.connected'); });
      form.querySelector<HTMLButtonElement>('.drawer-footer [data-action=close]')!.textContent = 'Done';
      submit.textContent = saved < pending.length ? 'Retry selected' : 'Connect selected';
      submit.hidden = !rows.some((input) => input.checked);
      status.textContent = `${saved} of ${pending.length} connected this run. ` +
        (saved < pending.length ? 'Review the errors or select another publisher.' : 'Open Radar and pull to refresh.');
      status.scrollIntoView({ block: 'nearest' });
    },
    'Connect selected',
  );
  const form = editor.querySelector('form')!;
  form.onchange = () => {
    const submit = form.querySelector<HTMLButtonElement>('[type=submit]')!;
    submit.hidden = !form.querySelector('input:checked');
    submit.textContent = 'Connect selected';
  };
  editor.addEventListener('close', () => {
    if (start === version && page === 'topics') void refresh();
  }, { once: true });
}

function catalog() {
  const feed = sub === 'sources';
  return (
    heading(
      'Topics & Sources',
      'Manage reusable channels, aliases and source discovery.',
      feed
        ? actions(btn('Add source', 'source'), btn('Set up feeds', 'setup-feeds', '', 'primary'))
        : actions(btn('Merge topics', 'merge'), btn('Add topic', 'topic'), btn('Set up feeds', 'setup-feeds', '', 'primary')),
    ) +
    '<div class="stack">' +
    tabs([
      ['topics', 'Topics'],
      ['sources', 'Sources'],
    ]) +
    (feed
      ? card(
          'Information sources',
          tools('Search sources', ['active', 'disabled', 'delayed']) +
            table(
              ['Source', 'Channels', 'Status', 'Articles', 'Actions'],
              sources
                .slice(0, 50)
                .map((s) => [
                  subtitle(s.name, s.connector.toUpperCase() + ' · ' + s.endpoint_url),
                  esc(s.channels.join(', ')),
                  badge(
                    s.status === 'disabled'
                      ? 'paused'
                      : s.consecutive_failures
                        ? 'delayed'
                        : s.validated_at
                          ? 'validated'
                          : 'unconfirmed',
                  ),
                  subtitle(
                    fmt(s.articles) + ' articles',
                    s.poll_interval_seconds +
                      's · Last success ' +
                      when(s.last_successful_poll_at) +
                      ' · Last attempt ' +
                      when(s.last_poll_at),
                  ),
                  actions(
                    btn('Interval', 'interval', s.id),
                    btn('Sync', 'sync', s.id, 'secondary sm', s.status !== 'active'),
                    btn(s.status === 'active' ? 'Pause' : 'Resume', 'source-state', s.id),
                  ),
                ]),
            ) +
            pager(sources.length),
        )
      : card(
          'Canonical topics',
          (topics.some((t) => !t.paused && !Number(t.sources) && Number(t.subscribers)) ?
            notice('Some followed topics have no sources. Set up feeds or add a public feed under Sources.') : '') +
          tools('Search topics or aliases', ['active', 'preparing', 'paused']) +
            table(
              ['Topic', 'Status', 'Sources', 'Recent articles', 'Subscribers', 'Actions'],
              topics
                .slice(0, 50)
                .map((t) => [
                  subtitle(t.name, t.aliases.join(', ')),
                  badge(
                    t.paused
                      ? 'paused'
                      : Number(t.articles) > 0
                        ? 'ready'
                        : Number(t.sources) > 0
                          ? 'source ready'
                          : Number(t.subscribers) > 0 ? 'needs source' : t.discovery || 'preparing',
                  ),
                  fmt(t.sources),
                  fmt(t.articles),
                  fmt(t.subscribers),
                  actions(btn('Edit', 'topic', t.id), btn('Discover', 'discover', t.id, 'ghost sm', t.paused)),
                ]),
            ) +
            pager(topics.length),
        )) +
    '</div>'
  );
}
function jobs(data: { schedules: Job[]; runs: Run[]; configured: boolean }) {
  schedules = data.schedules;
  return (
    heading('Background Jobs', 'Inspect schedules, retries and worker execution.') +
    '<div class="stack">' +
    notice(
      (data.configured
        ? 'Worker credentials or timers configured. Verify Cron execution in deployment.'
        : 'Automatic dispatch is not configured. For local use, start the API with pnpm dev:news.') +
        ' Briefing and notification queues require a one-minute cadence. Source retries follow the shared poller’s backoff.',
    ) +
    (schedules.some((j) => j.enabled && !j.success_at)
      ? notice('Automatic runs remain unconfirmed until a successful worker check.')
      : '') +
    schedules
      .filter(
        (j) =>
          j.enabled &&
          (j.stale ||
            j.growing ||
            j.due >= 100 ||
            (j.failure_at && (!j.success_at || j.failure_at > j.success_at))),
      )
      .map((j) =>
        notice(
          jobTitles[j.name] +
            ' · ' +
            (j.stale
              ? 'Stale heartbeat'
              : j.growing
                ? 'Queue growing across three runs'
                : j.due >= 100
                  ? 'Check the queue'
                  : 'Review latest failure') +
            ' · ' +
            fmt(j.due) +
            ' due',
        ),
      )
      .join('') +
    tabs([
      ['schedules', 'Schedules'],
      ['runs', 'Execution history'],
    ]) +
    (sub === 'runs'
      ? card(
          'Execution history',
          table(
            ['Started', 'Job', 'Trigger', 'Result', 'Counters'],
            data.runs.map((r) => [
              when(r.started_at),
              jobTitles[r.name],
              r.actor_id ? 'Manual' : 'Automatic',
              badge(r.status),
              summary(r.details),
            ]),
          ),
        )
      : card(
          'Schedules',
          table(
            ['Job', 'Cadence', 'Queue', 'Automatic checks', 'Next eligible', 'Actions'],
            schedules.map((j) => [
              subtitle(
                jobTitles[j.name],
                !j.enabled
                  ? 'Paused'
                  : j.requested_at
                    ? 'Manual run queued'
                    : j.last
                      ? (j.last.actor_id ? 'Manual' : 'Automatic') + ' · ' + j.last.status
                      : 'Enabled',
              ),
              j.minutes === 1 ? 'Every minute' : j.minutes + ' min',
              subtitle(
                fmt(j.due) + (j.due === 1001 ? '+' : '') + ' due',
                j.retry_at ? 'Retry ' + when(j.retry_at) : j.requested_at ? 'Manual attempts ' + j.attempts : '',
              ),
              subtitle(
                j.heartbeat_at ? when(j.heartbeat_at) : 'Unconfirmed',
                'Success ' + when(j.success_at) + ' · Failure ' + when(j.failure_at),
              ),
              j.enabled ? when(j.next_at) : '—',
              actions(
                btn(
                  j.last?.status === 'failed' ? 'Retry' : 'Run now',
                  'run',
                  j.name,
                  'secondary sm',
                  !j.enabled || !!j.requested_at || Date.parse(j.lease_until) > Date.now(),
                ),
                btn('Configure', 'job', j.name, 'ghost sm'),
              ),
            ]),
          ),
        )) +
    '</div>'
  );
}
function usage(data: {
  features: Usage[];
  users: Usage[];
  costs: { cost_kind: string; access_mode: string; simulated: boolean; micros: number }[];
  budgets: { period: string; limit_micros: number; spent: number }[];
}) {
  const sum = (key: 'requests' | 'tokens' | 'micros') =>
    data.features.reduce((total, x) => total + Number(x[key]), 0);
  return (
    heading(
      'Usage',
      'AI usage and ledger costs by workload and account.',
      '<select id="days" aria-label="Usage period">' +
        options(
          [
            ['1', 'Today'],
            ['7', '7 days'],
            ['30', '30 days'],
            ['90', '90 days'],
          ],
          String(days),
        ) +
        '</select>',
    ) +
    '<div class="stack"><div class="grid">' +
    metric('Total tokens', fmt(sum('tokens')), 'Reported tokens', '✧') +
    metric('Requests', fmt(sum('requests')), 'Including reservations', '↗') +
    metric(
      'Accounts',
      fmt(new Set(data.users.map((u) => u.user_id).filter(Boolean)).size),
      'In usage breakdown',
      '◎',
    ) +
    metric('Ledger cost', '$' + (sum('micros') / 1e6).toFixed(4), 'Includes estimates and holds', '◈') +
    '</div>' +
    (data.budgets.length
      ? card(
          'Managed budget · UTC',
          '<div class="status-list">' +
            data.budgets
              .map((b) =>
                row(
                  b.period === 'daily' ? 'Today' : 'This month',
                  '$' +
                    (b.spent / 1e6).toFixed(4) +
                    ' / $' +
                    (b.limit_micros / 1e6).toFixed(2) +
                    (b.spent >= 0.8 * b.limit_micros ? ' ' + badge('budget alert') : ''),
                ),
              )
              .join('') +
            '</div>',
        )
      : '') +
    (data.costs.length
      ? card(
          'Cost breakdown',
          '<div class="status-list">' +
            data.costs
              .map((c) =>
                row(
                  c.cost_kind + ' · ' + c.access_mode + (c.simulated ? ' · simulated' : ''),
                  '$' + (Number(c.micros) / 1e6).toFixed(6),
                ),
              )
              .join('') +
            '</div>',
        )
      : notice('No usage in this period.')) +
    tabs([
      ['features', 'By feature'],
      ['usage-users', 'By user'],
    ]) +
    card(
      'Usage details',
      table(
        [sub === 'usage-users' ? 'Account' : 'Workload', 'Access', 'Requests', 'Tokens', 'Ledger USD'],
        (sub === 'usage-users' ? data.users : data.features).map((r) => [
          sub === 'usage-users'
            ? subtitle(r.display_name || 'Deleted account', r.user_id)
            : subtitle(
                labels[r.purpose] || r.purpose,
                r.provider_key + ' / ' + r.model_id + (r.simulated ? ' · simulated' : ''),
              ),
          accessLabel(r.access_mode),
          fmt(r.requests),
          fmt(r.tokens),
          '$' + (Number(r.micros) / 1e6).toFixed(6),
        ]),
      ),
    ) +
    '</div>'
  );
}
function system({ owner: id, settings: s, encryption }: System) {
  const number = (key: keyof typeof s, title: string, min: number, max: number) =>
    field(key, title, s[key], 'number', 'required min="' + min + '" max="' + max + '"');
  return (
    heading('System Settings', 'Product defaults and operational policies.') +
    '<form class="stack" id="system"><fieldset ' +
    (owner() ? '' : 'disabled') +
    ' class="stack">' +
    card(
      'Personalization limits',
      pair(
        number('recommendations', 'Recommendations per batch', 3, 12),
        number('aiRequests', 'AI recommendations per day', 0, 100),
      ) +
        pair(
          number('followLimit', 'Max followed topics', 1, 40),
          number('briefings', 'Automatic briefings per local day', 0, 1),
        ),
    ) +
    card(
      'Briefing and article defaults',
      pair(
        field('briefingTime', 'Default local time', s.briefingTime, 'time', 'required step="60"'),
        number('retention', 'Article retention in days', 7, 365),
      ) + notice('Users can choose any local hour and minute. Protected article references are retained.'),
    ) +
    card(
      'Access policies',
      tick('registration', 'Allow new registrations', s.registration) +
        tick('allowByok', 'Allow personal API keys', s.allowByok, !encryption),
    ) +
    card('Owner provisioning', subtitle(id, 'Verified once by the deployment operator.'), badge('protected')) +
    (owner() ? '<button class="btn">Save configuration</button>' : '') +
    '</fieldset></form>'
  );
}

let integrationState: Integration;
type Integration = TestResult & {
  origin?: string;
  redirect?: string;
  client?: string;
  editable: boolean;
  enabled: boolean;
  configured: boolean;
  simulated: boolean;
};
const suggestedCallback = origin.startsWith('https://') ? origin + '/plugins/lapse/callback' : '';
function integration(data: Integration) {
  integrationState = data;
  return (
    heading('Integrations', 'Control shared availability. Personal authorizations stay private.') +
    card(
      'Lapse',
      '<div class="status-list">' +
        row('Reminders and expirations', badge('User consent')) +
        row('Available to users', badge(data.enabled && data.configured ? 'enabled' : 'disabled')) +
        row(
          'OAuth settings',
          badge(data.simulated ? 'local simulation' : data.configured ? 'configured' : 'not configured'),
        ) +
        row('API and authorization issuer', esc(data.origin || 'Not set')) +
        row('Client ID', esc(data.client || 'Not set')) +
        row('Callback URL', esc(data.redirect || suggestedCallback || 'Public HTTPS required')) +
        row('Last issuer check', health(data)) +
        '</div><div class="line"></div>' +
        (!data.editable && owner() ? notice('Set JARVIS_PLUGIN_KEY and JARVIS_CREDENTIAL_KEY on the API to configure Lapse. Keep existing keys unchanged.') : '') +
        (!data.redirect && !suggestedCallback ? notice('Register the public HTTPS address of the JARVIS API with /plugins/lapse/callback in Lapse. A local web address cannot receive this callback.') : '') +
        actions(
          btn('Configure Lapse', 'lapse-config', '', 'secondary', !owner() || !data.editable) +
            btn(
              data.enabled ? 'Disable Lapse' : 'Enable Lapse',
              'lapse',
              String(!data.enabled),
              'secondary',
              !owner(),
            ),
          btn('Test connection', 'lapse-test', '', 'secondary', !owner() || !data.enabled || !data.configured),
        ) +
        notice(
          'An issuer check verifies OAuth metadata. Each person connects their own account and chooses what appears in their briefing.',
        ),
    )
  );
}
function auditDetails(log: Audit) {
  const detail = log.detail as {
    models?: string[];
    enabled?: boolean;
    rotated?: boolean;
    result?: string;
    request_id?: string;
    trace_id?: string;
    error_code?: string;
    model?: string;
    responded_by?: string;
  };
  if (log.action === 'provider.checked' && detail.result === 'success')
    return subtitle('Catalog checked', 'Inference was not tested');
  if (log.action === 'provider.updated' && detail.result === 'success' && Array.isArray(detail.models)) {
    const status = [detail.enabled ? 'Enabled' : 'Disabled', detail.rotated ? 'Credential updated' : '']
      .filter(Boolean)
      .join(' · ');
    return subtitle(status, detail.models.join(' · ') || 'No models configured');
  }
  if (log.action !== 'provider.prompt' && log.action !== 'route.prompt') return summary(log.detail);
  const result =
    detail.result === 'success'
      ? detail.request_id
        ? 'Inference passed'
        : 'Authorized · outcome not recorded'
      : detail.result === 'started'
        ? 'Test started'
        : detail.result === 'failed'
          ? 'Test failed'
          : detail.result;
  const text = [detail.responded_by || detail.model, detail.error_code?.toLowerCase().replaceAll('_', ' ')]
    .filter(Boolean)
    .join(' · ');
  const trace = detail.trace_id ? btn('Trace', 'audit-trace', detail.trace_id, 'secondary sm') : '';
  const tone = detail.result === 'failed' ? 'failed' : detail.result === 'success' && detail.request_id ? 'passed' : '';
  return `<div class="audit-probe ${tone}">${subtitle(result, text)}${trace}</div>`;
}
function summary(details: object): string {
  return (
    Object.entries(details)
      .slice(0, 12)
      .map(
        ([key, value]) =>
          esc(key.replaceAll('_', ' ')) +
          ' ' +
          (typeof value === 'object' && value ? summary(value) : esc(String(value ?? 'none').slice(0, 120))),
      )
      .join(' · ') || '—'
  );
}
async function content() {
  switch (page) {
    case 'overview':
      home = await api('/admin/overview');
      return overview();
    case 'users':
      users = await api('/admin/users' + listPath());
      return accounts();
    case 'ai':
      return ai.render(section);
    case 'topics':
      if (sub === 'sources') sources = await api('/admin/sources' + listPath());
      else topics = await api('/admin/topics' + listPath());
      return catalog();
    case 'jobs':
      return jobs(await api('/admin/jobs'));
    case 'usage':
      return usage(await api('/admin/usage?days=' + days));
    case 'integrations':
      return integration(await api('/admin/integrations'));
    case 'system':
      return system(await api('/admin/system'));
    default: {
      const logs = await api<Audit[]>('/admin/audit' + listPath());
      return (
        heading('Audit Logs', 'Review administrative changes and security actions.') +
        card(
          'Activity history',
          tools('Search actor, action or target') +
            '<div class="audit-history">' +
            table(
              ['Time', 'Actor', 'Action', 'Target', 'Details'],
              logs
                .slice(0, 50)
                .map((x) => [
                  when(x.occurred_at),
                  esc(x.email || x.actor_id),
                  esc(x.action.replace(/[._]/g, ' ')),
                  esc(x.target),
                  auditDetails(x),
                ]),
            ) +
            '</div>' +
            pager(logs.length),
        )
      );
    }
  }
}
function clearFilters() {
  filter = 'all';
  offset = 0;
  search = '';
}
async function navigate(destination?: string) {
  const next = destination ?? resolvePath(location.pathname, location.hash);
  const index = engineLinks.findIndex(([url]) => url === next);
  if (page === 'ai' && !(index < 0 ? ai.leave() : ai.canSwitch())) {
    if (!destination) history.replaceState(null, '', path);
    return;
  }
  if (page === 'ai' && index < 0) ai.reset();
  if (destination && next !== path) history.pushState(null, '', next);
  else if (location.pathname !== next || location.hash) history.replaceState(null, '', next);
  path = next;
  page = index < 0 ? path.slice(1) : 'ai';
  section = index;
  clearTimeout(messageTimer);
  toast.textContent = '';
  sub = '';
  clearFilters();
  editor.close();
  document.body.classList.toggle('ai', page === 'ai');
  renderShell(root, path, home.admin.displayName || home.admin.email, owner() ? 'Owner' : 'Administrator');
  window.scrollTo(0, 0);
  await refresh();
}
async function refresh() {
  const current = ++version;
  const main = document.querySelector<HTMLElement>('#main')!;
  main.innerHTML = '<div role="status" class="loading">Loading…</div>';
  try {
    const markup = await content();
    if (version === current) main.innerHTML = markup;
  } catch (e) {
    if (version !== current) return;
    const title = page === 'ai' ? engineLinks[section][1] : 'Page';
    const message = fail(e);
    const guidance =
      page === 'ai' && message === 'Unable to complete the request.'
        ? 'Check that the API is up to date and database migration 18 has been applied.'
        : message;
    main.innerHTML = `<div class="load-error" role="alert"><h2>${esc(title)} couldn’t load</h2>
      <p>${esc(guidance)}</p>${btn('Reload', 'refresh')}</div>`;
  }
}
async function save(path: string, method: string, data: object, message = 'Changes saved') {
  const start = version;
  await api('/admin/' + path, method, data);
  if (start !== version) return;
  editor.close();
  notify(message);
  await refresh();
}
function drawer(title: string, body: string, commit?: (data: FormData) => Promise<void>, submit = 'Save changes') {
  delete editor.dataset.dirty;
  editor.innerHTML =
    '<form class="drawer"><div class="drawer-head"><h2 id="editorTitle">' +
    esc(title) +
    '</h2>' +
    btn('Close', 'close', '', 'ghost') +
    '</div><div class="drawer-content">' +
    body +
    '<div class="error" role="alert"></div></div><div class="drawer-footer">' +
    btn('Cancel', 'close') +
    (commit ? '<button class="btn" type="submit">' + esc(submit) + '</button>' : '') +
    '</div></form>';
  editor.setAttribute('aria-labelledby', 'editorTitle');
  editor.querySelector('form')!.onsubmit = async (e) => {
    e.preventDefault();
    if (!commit) return;
    const form = e.currentTarget as HTMLFormElement;
    form.querySelector<HTMLElement>('.error')!.textContent = '';
    const submit = form.querySelector<HTMLButtonElement>('[type=submit]')!;
    if (submit.disabled) return;
    submit.disabled = true;
    try {
      await commit(new FormData(form));
    } catch (error) {
      const box = form.querySelector<HTMLElement>('.error')!;
      box.textContent = fail(error);
      box.scrollIntoView({ block: 'nearest' });
    } finally {
      submit.disabled = false;
    }
  };
  if (!editor.open) editor.showModal();
}
function manage(u: User) {
  const protectedUser = u.role === 'owner';
  const editable = owner() || u.role === 'user';
  const number = (key: string, title: string, value: number | null) =>
    field(
      key,
      title,
      value,
      'number',
      'min="0" max="1000000000" placeholder="Use system limits" ' + (editable ? '' : 'disabled'),
    );
  drawer(
    'Manage user',
    subtitle(u.display_name, u.email) +
      '<div class="line"></div>' +
      (protectedUser
        ? notice('The owner cannot be suspended, reassigned or removed.')
        : !editable
          ? notice('Only the owner can manage administrators.')
          : '') +
      row('Today · UTC', fmt(u.today_requests) + ' requests · ' + fmt(u.today_tokens) + ' tokens') +
      '<h3 class="gap">Account & permissions</h3><div class="gap">' +
      pair(
        select(
          'role',
          'Role',
          protectedUser
            ? [['owner', 'Owner']]
            : [
                ['admin', 'Administrator'],
                ['user', 'User'],
              ],
          u.role,
          protectedUser || !owner(),
        ),
        select(
          'status',
          'Account status',
          [
            ['active', 'Active'],
            ['disabled', 'Suspended'],
          ],
          u.status,
          protectedUser || !editable,
        ),
      ) +
      '</div>' +
      select(
        'ai_access',
        'AI access',
        ['managed', 'byok', 'disabled'].map((k) => [k, accessLabel(k)]),
        u.ai_access,
        !editable,
      ) +
      pair(
        number('ai_requests', 'Managed requests per day', u.ai_requests),
        number('ai_tokens', 'Managed tokens per day', u.ai_tokens),
      ) +
      notice(
        'Limits apply to new requests. Each reservation holds the model’s maximum token allowance until settlement.',
      ) +
      '<div class="line"></div>' +
      row(
        fmt(u.sessions) + ' active sessions',
        btn('Revoke sessions', 'revoke', u.id, 'danger sm', protectedUser || !editable || !Number(u.sessions)),
      ),
    editable
      ? async (data) => {
          if (
            !confirm(
              'Apply these permissions and limits to ' +
                u.email +
                '? A role change or suspension signs the user out.',
            )
          )
            return;
          await save('users/' + u.id, 'PATCH', {
            ...Object.fromEntries(data),
            ai_requests: data.get('ai_requests') ? Number(data.get('ai_requests')) : null,
            ai_tokens: data.get('ai_tokens') ? Number(data.get('ai_tokens')) : null,
          });
        }
      : undefined,
  );
}
const ai = AIEngine({
  api,
  editor,
  drawer,
  refresh,
  notify,
  owner,
  labels,
  tab: (i) => navigate(engineLinks[i][0]),
});
async function action(name: string, value: string) {
  if (page === 'audit' && name === 'audit-trace') return ai.openTrace(value);
  if (page === 'ai') {
    if (name.startsWith('ai-')) return ai.action(name.slice(3), value);
    if (name === 'close' && !ai.close()) return;
    if (name === 'logout' && !ai.leave()) return;
  }
  switch (name) {
    case 'logout':
      await api('/auth/logout', 'POST', {});
      login();
      break;
    case 'close':
      editor.close();
      break;
    case 'refresh':
      await refresh();
      break;
    case 'go':
      await navigate(resolvePath('/' + value));
      break;
    case 'tab':
      sub = value;
      clearFilters();
      await refresh();
      break;
    case 'previous':
    case 'next':
      offset += name === 'next' ? 50 : -50;
      await refresh();
      break;
    case 'user':
      manage(users.find((u) => u.id === value)!);
      break;
    case 'revoke':
      if (confirm('Sign this user out on every device?'))
        await save('users/' + value, 'PATCH', { revoke: true }, 'Sessions revoked');
      break;
    case 'topic': {
      const t = topics.find((x) => x.id === value);
      drawer(
        t ? 'Edit topic' : 'Add topic',
        field('name', 'Canonical topic name', t?.name) +
          field('aliases', 'Aliases (comma-separated)', t?.aliases.join(', '), 'text', '') +
          tick('paused', 'Pause discovery', t?.paused ?? false) +
          notice('Shared sources continue serving other topics. Discovery requires an opted-in subscriber.'),
        async (data) =>
          save('topics', 'POST', {
            id: t?.id,
            name: data.get('name'),
            aliases: String(data.get('aliases'))
              .split(',')
              .map((x) => x.trim())
              .filter(Boolean),
            paused: data.has('paused'),
          }),
      );
      break;
    }
    case 'discover':
      await save('topics/' + value + '/discover', 'POST', {}, 'Discovery requested · requires subscriber consent');
      break;
    case 'lapse-config':
      drawer(
        'Configure Lapse',
        field('origin', 'Lapse HTTPS issuer', integrationState.origin, 'url') +
          field('client', 'Registered client ID', integrationState.client) +
          field('secret', 'Client secret', '', 'password', 'required autocomplete="new-password"') +
          field(
            'redirect',
            'Registered callback URL',
            integrationState.redirect || suggestedCallback,
            'url',
          ) +
          notice('Authorization Code with S256 PKCE. Read access is required. Users can opt into create, update and delete permissions if registered in Lapse.'),
        async (data) => save('integrations/lapse/config', 'PUT', Object.fromEntries(data)),
      );
      break;
    case 'lapse':
      if (confirm(value === 'true' ? 'Enable Lapse for all accounts?' : 'Stop Lapse requests for every account?'))
        await save('integrations/lapse', 'PUT', { enabled: value === 'true' });
      break;
    case 'lapse-test':
      {
        const result = await api<{ ok: boolean }>('/admin/integrations/lapse/test', 'POST', {});
        await refresh();
        notify(
          result.ok
            ? 'Issuer verified. Account authorization is still required.'
            : 'Issuer check failed. Check metadata and HTTPS availability.',
        );
      }
      break;
    case 'setup-feeds':
    case 'merge':
    case 'source': {
      const choices: Topic[] = [];
      for (let i = 0; i <= 1000000; i += 50) {
        const batch = await api<Topic[]>('/admin/topics?offset=' + i);
        choices.push(...batch.slice(0, 50));
        if (batch.length <= 50) break;
      }
      if (!choices.length) return notify('Create a topic first.');
      if (name === 'setup-feeds') return setupFeeds(choices);
      if (name === 'merge') {
        if (choices.length < 2) return notify('Two topics are required.');
        const list = choices.map((t) => [t.id, t.name]);
        drawer(
          'Merge topics',
          select('from', 'Move from', list, choices[0].id) + select('into', 'Keep topic', list, choices[1].id),
          async (form) => {
            const request = Object.fromEntries(form);
            const preview = await api<{
              from: string;
              into: string;
              digest: string;
              follows: number;
              duplicates: number;
              sources: number;
              aliases: number;
            }>('/admin/topics/merge', 'POST', request);
            drawer(
              'Review merge',
              '<div class="stack"><div class="status-list">' +
                row('Move from', esc(preview.from)) +
                row('Keep topic', esc(preview.into)) +
                '</div><div class="status-list">' +
                row('Active follows', fmt(preview.follows)) +
                row('Overlapping follows', fmt(preview.duplicates)) +
                row('Combined sources', fmt(preview.sources)) +
                row('Combined aliases', fmt(preview.aliases)) +
                '</div>' +
                notice(
                  'Saved articles and briefing history stay intact. This merge cannot be undone automatically.',
                ) +
                '</div>',
              async () => save('topics/merge', 'POST', { ...request, digest: preview.digest }, 'Topics merged'),
              'Confirm merge',
            );
          },
          'Preview merge',
        );
        break;
      }
      drawer(
        'Add source',
        field('name', 'Source name') +
          field('endpoint', 'HTTPS feed URL', '', 'url') +
          field('intervalSeconds', 'Refresh interval in seconds', 3600, 'number', 'required min="60" max="86400"') +
          notice('Supports public RSS, Atom and JSON Feed 1.0 or 1.1 endpoints.') +
          select(
            'topicId',
            'Associate with topic',
            choices.map((t) => [t.id, t.name]),
            choices[0].id,
          ) +
          tick('wholeFeed', 'Every article in this feed belongs to the selected topic', false) +
          notice('Leave unchecked for mixed feeds. JARVIS validates and imports a new source immediately.'),
        async (data) =>
          save(
            'sources',
            'POST',
            { ...Object.fromEntries(data), wholeFeed: data.has('wholeFeed'), intervalSeconds: Number(data.get('intervalSeconds')) },
            'Source validated and linked',
          ),
        'Validate and save',
      );
      break;
    }
    case 'interval':
      drawer(
        'Refresh interval',
        field(
          'seconds',
          'Seconds',
          sources.find((s) => s.id === value)?.poll_interval_seconds,
          'number',
          'required min="60" max="86400"',
        ),
        async (data) =>
          save('sources/' + value + '/schedule', 'PATCH', { intervalSeconds: Number(data.get('seconds')) }),
      );
      break;
    case 'sync':
      await save(
        'sources/' + value + '/schedule',
        'PATCH',
        { sync: true },
        'Due for the next available polling worker',
      );
      break;
    case 'source-state':
      if (confirm('Change collection for all subscribers to this source?'))
        await save('sources/' + value, 'PATCH', {
          enabled: sources.find((s) => s.id === value)!.status !== 'active',
        });
      break;
    case 'job': {
      const j = schedules.find((x) => x.name === value)!;
      const fixed = ['proactive', 'notifications'].includes(value);
      drawer(
        jobTitles[value],
        field(
          'minutes',
          'Target interval in minutes',
          j.minutes,
          'number',
          fixed ? 'readonly' : 'min="1" max="10080" required',
        ) +
          tick('enabled', 'Enable automatic scheduling', j.enabled) +
          notice(
            fixed
              ? 'This worker runs at minute resolution.'
              : 'Actual work depends on queue demand, per-source intervals, leases and retry backoff.',
          ),
        async (data) => {
          if (!data.has('enabled') && !confirm('Pause automatic runs for this job?')) return;
          await save('jobs/' + value, 'PUT', {
            minutes: Number(data.get('minutes')),
            enabled: data.has('enabled'),
          });
        },
      );
      break;
    }
    case 'run':
      if (confirm('Run ' + jobTitles[value] + ' now? This uses the live worker and may incur provider costs.')) {
        await save('jobs/' + value + '/run', 'POST', {}, 'Queued for the next worker check.');
      }
      break;
  }
}

document.addEventListener('click', async (e) => {
  const button = (e.target as Element).closest<HTMLButtonElement>('button[data-action]');
  if (!button || button.disabled) return;
  button.disabled = true;
  try {
    await action(button.dataset.action!, button.dataset.value || '');
  } catch (e) {
    const box = editor.querySelector('.error');
    if (editor.open && box) box.textContent = fail(e);
    else notify(fail(e));
  } finally {
    button.disabled = false;
  }
});
root.addEventListener('change', (e) => {
  const el = e.target as HTMLSelectElement;
  if (el.id === 'days') {
    days = Number(el.value);
    void refresh();
  }
  if (el.id === 'filter') {
    filter = el.value;
    search = document.querySelector<HTMLInputElement>('#query')!.value;
    offset = 0;
    void refresh();
  }
});
root.addEventListener('submit', async (e) => {
  const form = e.target as HTMLFormElement;
  if (!form.id) return;
  e.preventDefault();
  if (form.id === 'filters') {
    search = form.querySelector<HTMLInputElement>('#query')!.value;
    offset = 0;
    await refresh();
    return;
  }
  if (form.id === 'system' && confirm('Apply system settings? Reducing retention affects the next cleanup.')) {
    const data = new FormData(form);
    const payload: Record<string, unknown> = {
      briefingTime: data.get('briefingTime'),
      registration: data.has('registration'),
      allowByok: data.has('allowByok'),
    };
    for (const name of ['recommendations', 'aiRequests', 'followLimit', 'briefings', 'retention'])
      payload[name] = Number(data.get(name));
    try {
      await save('system', 'PUT', payload);
    } catch (e) {
      notify(fail(e));
    }
  }
});
editor.addEventListener('close', () => {
  if (!editor.open) editor.replaceChildren();
});
root.addEventListener('click', (event) => {
  const link = (event.target as Element).closest<HTMLAnchorElement>('a[data-nav]');
  if (
    !link ||
    event.defaultPrevented ||
    event.button !== 0 ||
    event.metaKey ||
    event.ctrlKey ||
    event.altKey ||
    event.shiftKey
  )
    return;
  event.preventDefault();
  void navigate(resolvePath(link.pathname));
});
function followHistory() {
  if (token && path && (location.pathname !== path || location.hash)) void navigate();
}
window.addEventListener('popstate', followHistory);
window.addEventListener('hashchange', followHistory);
async function start() {
  try {
    await authenticate('refresh', {});
    home = await api('/admin/overview');
    await navigate();
  } catch {
    login();
  }
}
void start();
