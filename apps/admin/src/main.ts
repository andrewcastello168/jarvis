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
const nav = [
  ['overview', 'Overview', '⌂'],
  ['users', 'Users', '◎'],
  ['ai', 'AI Engine', '✧'],
  ['topics', 'Topics & Sources', '◇'],
  ['jobs', 'Background Jobs', '◷'],
  ['usage', 'Usage', '▥'],
  ['integrations', 'Integrations', '◈'],
  ['system', 'System Settings', '☷'],
  ['audit', 'Audit Logs', '≡'],
];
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
type Audit = { occurred_at: string; actor_id: string; email?: string; action: string; target: string; detail: object };
type Overview = {
  admin: { email: string; role: string };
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
type Model = {
  id: string;
  name: string;
  enabled: boolean;
  streaming: boolean;
  structuredOutput: boolean;
  streamUsageOption: boolean;
  outputParameter: string;
  maxInputTokens: number;
  maxOutputTokens: number;
  timeoutMs: number;
  inputMicrosPerMillion: number;
  outputMicrosPerMillion: number;
  cachedMicrosPerMillion?: number;
  adaptiveBidding?: boolean;
};
type TestResult = { testedAt: string | null; testOk: boolean | null };
type ProviderOptions = {
  baseUrl?: string;
  defaultModel?: string;
  auth?: string;
  retries?: number;
  temperature?: number;
  organization?: string;
  project?: string;
};
type Log = {
  provider_key: string;
  model_id: string;
  purpose: string;
  created_at: string;
  status: string;
  error_code?: string;
  input_tokens: number | null;
  output_tokens: number | null;
  latency: number | null;
  cost: string | null;
  cost_kind: string;
};
type Vendor = TestResult & {
  options: ProviderOptions;
  inferenceAt: string | null;
  key: string;
  name: string;
  enabled: boolean;
  configured: boolean;
  models: Model[];
};
type Engine = {
  providers: Vendor[];
  vendors: string[];
  inferhubBidDefaults?: Pick<Model, 'inputMicrosPerMillion' | 'outputMicrosPerMillion'>;
  bases: Record<string, string>;
  effective: Record<
    string,
    { source: string; model: string | null; provider: string; available: boolean; disabled: boolean }
  >;
  routes: Record<
    string,
    | {
        provider: string;
        model: string;
        fallback?: { provider: string; model: string };
        maxOutputTokens?: number;
        temperature?: number;
      }
    | 'off'
  >;
  purposes: string[];
  environment: Record<string, string>;
  encryption: boolean;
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
  page = 'overview',
  sub = '',
  filter = 'all',
  search = '',
  days = 7,
  offset = 0,
  version = 0,
  messageTimer = 0;
let home: Overview,
  engine: Engine,
  users: User[] = [],
  topics: Topic[] = [],
  sources: Source[] = [],
  schedules: Job[] = [];
let renewing: Promise<void> | undefined;
const owner = () => home.admin.role === 'owner';
const api = async <T>(path: string, method = 'GET', body?: object, retry = true): Promise<T> => {
  const res = await fetch(origin + path, {
    method,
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
    return api(path, method, body, false);
  }
  const data = res.status === 204 ? {} : await res.json().catch(() => null);
  if (!res.ok || !data) throw Error(data?.error?.message || 'The API is unavailable. Check your connection.');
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

function shell() {
  const title = nav.find((n) => n[0] === page)![1];
  document.title = title + ' · JARVIS Admin';
  root.innerHTML =
    '<div class="layout"><aside class="sidebar">' +
    brand +
    '<div class="workspace">Admin console</div>' +
    '<nav aria-label="Management">' +
    nav
      .map(
        ([id, label, icon]) =>
          '<a class="nav-link ' +
          (id === page ? 'active' : '') +
          '" href="#' +
          id +
          '" ' +
          (id === page ? 'aria-current="page"' : '') +
          '><span class="nav-icon" aria-hidden="true">' +
          icon +
          '</span>' +
          label +
          '</a>',
      )
      .join('') +
    '</nav><div class="sidebar-bottom"><div class="signedin"><div class="avatar">' +
    esc(home.admin.email.slice(0, 2).toUpperCase()) +
    '</div>' +
    subtitle(home.admin.email, owner() ? 'Owner' : 'Administrator') +
    '</div>' +
    btn('Sign out', 'logout', '', 'ghost gap') +
    '</div></aside>' +
    '<div class="body"><header class="topbar">' +
    brand +
    '<div class="crumb">JARVIS　 /　 Admin console</div><div class="today">' +
    esc(new Date().toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' })) +
    '</div>' +
    '<div class="mobile-nav"><span aria-hidden="true">☰</span><select aria-label="Management" id="nav">' +
    options(nav, page) +
    '</select></div></header><main class="main" id="main"></main><footer>Admin console' +
    btn('Sign out', 'logout', '', 'ghost sm') +
    '</footer></div></div>';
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
      tools('Search name or email', ['active', 'suspended', 'owner', 'admin', 'user', 'managed', 'byok', 'disabled']) +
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
function routeValue(key: string) {
  const value = engine.routes[key];
  return !value ? 'inherit' : value === 'off' ? 'off' : value.provider + '|' + value.model;
}
function requestCost(row: Log) {
  if (row.cost != null) return subtitle((Number(row.cost) / 1e6).toFixed(6), row.cost_kind);
  if (row.cost_kind === 'none') return 'No debit recorded';
  if (row.cost_kind === 'held') return 'Budget held';
  if (row.cost_kind === 'reserved') return 'Reserved';
  return '—';
}
function health(result: TestResult) {
  return result.testedAt
    ? badge(result.testOk ? 'validated' : 'failed') + ' ' + when(result.testedAt)
    : badge('unconfirmed');
}
async function aiPage() {
  const show = (key: string) => {
    const effective = engine.effective[key];
    if (effective)
      return effective.disabled
        ? badge('disabled')
        : subtitle(
            effective.available ? effective.model : 'Unavailable',
            effective.source + ' · ' + (effective.available ? effective.provider : 'No enabled model'),
          );
    const value = routeValue(key);
    if (value === 'off') return badge('disabled');
    if (value === 'inherit')
      return key === 'default'
        ? 'Deployment configuration'
        : routeValue('default') === 'inherit'
          ? esc(engine.environment[key] || 'Deployment configuration')
          : 'Global default';
    return subtitle(value.split('|')[1], value.split('|')[0]);
  };
  const head =
    heading('AI Engine', '', owner() ? btn('Add provider', 'provider', '', 'primary') : badge('read only')) +
    tabs([
      ['routing', 'Model routing'],
      ['providers', 'Providers'],
      ['models', 'Models'],
      ['defaults', 'Default settings'],
      ['requests', 'Request logs'],
      ['costs', 'Usage'],
    ]);
  if (sub === 'costs')
    return (
      head +
      card(
        'Usage by feature',
        table(
          ['Feature', 'Provider', 'Model', 'Requests', 'Reported tokens'],
          (await api<{ features: Usage[] }>('/admin/usage?days=7')).features.map((r) => [
            esc(labels[r.purpose] || r.purpose),
            esc(r.provider_key),
            esc(r.model_id),
            fmt(r.requests),
            fmt(r.tokens),
          ]),
        ),
        'Last 7 days',
      )
    );
  if (sub === 'requests')
    return (
      head +
      card(
        'Latest requests',
        table(
          ['Time', 'Feature', 'Model', 'Status', 'Input / output', 'Latency', 'Cost USD'],
          (await api<Log[]>('/admin/ai/logs')).map((r) => [
            when(r.created_at),
            esc(labels[r.purpose] || r.purpose),
            subtitle(r.model_id, r.provider_key),
            subtitle(r.status, r.error_code),
            esc((r.input_tokens ?? '—') + ' / ' + (r.output_tokens ?? '—')),
            r.latency == null ? '—' : fmt(r.latency) + ' ms',
            requestCost(r),
          ]),
        ),
      )
    );
  if (sub === 'defaults')
    return (
      head + card('Global default', show('default'), btn('Configure', 'route', 'default', 'secondary sm', !owner()))
    );
  if (sub === 'models')
    return (
      head +
      card(
        'Configured models',
        table(
          ['Model', 'Provider', 'Output limit', 'Capabilities', 'Actions'],
          engine.providers.flatMap((p) =>
            p.models.map((m) => [
              subtitle(m.name, m.id),
              esc(p.name),
              fmt(m.maxOutputTokens),
              [
                m.streaming ? 'Streaming' : '',
                m.structuredOutput ? 'Structured output' : '',
                m.adaptiveBidding ? 'Low bid first' : '',
              ]
                .filter(Boolean)
                .join(' · '),
              actions(
                btn(
                  'Set default',
                  'default',
                  p.key + '|' + m.id,
                  'secondary sm',
                  !owner() || !p.enabled || !m.structuredOutput,
                ),
                btn('Test prompt', 'prompt', p.key + '|' + m.id, 'secondary sm', !owner() || !p.enabled),
              ),
            ]),
          ),
        ),
      )
    );
  if (sub === 'providers')
    return (
      head +
      (!engine.encryption ? notice('A server credential key is required to store new API keys.') : '') +
      '<div class="stack">' +
      (engine.providers
        .map((p) =>
          card(
            p.name,
            '<div class="provider-meta">' +
              esc(p.options.baseUrl || engine.bases[p.key]) +
              ' · ' +
              p.models.length +
              ' models · ' +
              (p.configured ? 'Key ••••••••' : 'No credential') +
              '<br>Connection ' +
              health(p) +
              ' · Inference ' +
              (p.inferenceAt ? 'verified ' + when(p.inferenceAt) : 'unconfirmed') +
              '</div>' +
              (owner()
                ? actions(
                    btn('Configure', 'provider', p.key),
                    btn('Test connection', 'test', p.key, 'secondary sm', !p.enabled),
                    btn(
                      p.testedAt ? 'Refresh models' : 'Fetch models',
                      'fetch-models',
                      p.key,
                      'secondary sm',
                      !p.enabled,
                    ),
                    btn('Send test prompt', 'prompt', p.key, 'secondary sm', !p.enabled || !p.models.length),
                    btn('Delete', 'retire', p.key, 'ghost sm'),
                  )
                : ''),
            badge(p.enabled ? 'enabled' : 'disabled'),
          ),
        )
        .join('') || notice('No providers configured.')) +
      '</div>'
    );
  return (
    head +
    card(
      'Model routing',
      table(
        ['Feature', 'Provider and model', 'Fallback', 'Actions'],
        engine.purposes.filter((p) => p !== 'complex_reasoning' || engine.routes[p]).map((p) => {
          const route = engine.routes[p] ?? engine.routes.default;
          return [
            esc(labels[p] || p.replaceAll('_', ' ')),
            show(p),
            route && route !== 'off' && route.fallback ? subtitle(route.fallback.model, route.fallback.provider) : '—',
            actions(btn('Edit route', 'route', p, 'secondary sm', !owner())),
          ];
        }),
      ),
    ) +
    notice('Speech recognition and playback use the device. No audio is sent to a chat provider.')
  );
}

function catalog() {
  const feed = sub === 'sources';
  return (
    heading(
      'Topics & Sources',
      'Manage reusable channels, aliases and source discovery.',
      feed
        ? btn('Add source', 'source', '', 'primary')
        : actions(btn('Merge topics', 'merge'), btn('Add topic', 'topic', '', 'primary')),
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
          tools('Search topics or aliases', ['active', 'preparing', 'paused']) +
            table(
              ['Topic', 'Status', 'Sources', 'Articles tagged', 'Subscribers', 'Actions'],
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
                          : t.discovery || 'preparing',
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
        : 'Automatic dispatch has not been configured.') +
        ' Briefing and notification queues require a one-minute cadence. Source retries follow the shared poller’s backoff.',
    ) +
    (schedules.some((j) => j.enabled && !j.success_at)
      ? notice('Automatic runs remain unconfirmed until a successful worker check.')
      : '') +
    schedules
      .filter(
        (j) =>
          j.enabled &&
          (j.stale || j.growing || j.due >= 100 || (j.failure_at && (!j.success_at || j.failure_at > j.success_at))),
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
  const sum = (key: 'requests' | 'tokens' | 'micros') => data.features.reduce((total, x) => total + Number(x[key]), 0);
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
    metric('Accounts', fmt(new Set(data.users.map((u) => u.user_id).filter(Boolean)).size), 'In usage breakdown', '◎') +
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
function integration(data: Integration) {
  integrationState = data;
  return (
    heading('Integrations', 'Control shared availability. Personal authorizations stay private.') +
    card(
      'Lapse',
      '<div class="status-list">' +
        row('Expiration tracking', badge('read only')) +
        row('Available to users', badge(data.enabled ? 'enabled' : 'disabled')) +
        row(
          'OAuth settings',
          badge(data.simulated ? 'local simulation' : data.configured ? 'configured' : 'not configured'),
        ) +
        row('API and authorization issuer', esc(data.origin || 'Not set')) +
        row('Client ID', esc(data.client || 'Not set')) +
        row('Callback URL', esc(data.redirect || origin + '/plugins/lapse/callback')) +
        row('Last issuer check', health(data)) +
        '</div><div class="line"></div>' +
        actions(
          btn('Configure Lapse', 'lapse-config', '', 'secondary', !owner() || !data.editable) +
            btn(data.enabled ? 'Disable Lapse' : 'Enable Lapse', 'lapse', String(!data.enabled), 'secondary', !owner()),
          btn('Test connection', 'lapse-test', '', 'secondary', !owner() || !data.enabled || !data.configured),
        ) +
        notice(
          'An issuer check verifies OAuth metadata. Each person connects their own account and chooses what appears in their briefing.',
        ),
    )
  );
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
      engine = await api('/admin/ai');
      return aiPage();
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
            table(
              ['Time', 'Actor', 'Action', 'Target', 'Details'],
              logs
                .slice(0, 50)
                .map((x) => [
                  when(x.occurred_at),
                  esc(x.email || x.actor_id),
                  esc(x.action.replace(/[._]/g, ' ')),
                  esc(x.target),
                  summary(x.detail),
                ]),
            ) +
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
async function navigate() {
  clearTimeout(messageTimer);
  toast.textContent = '';
  page = nav.find((n) => n[0] === location.hash.slice(1))?.[0] || 'overview';
  sub = '';
  clearFilters();
  editor.close();
  shell();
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
    if (version === current) main.innerHTML = notice(fail(e)) + btn('Try again', 'refresh');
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
              'Apply these permissions and limits to ' + u.email + '? A role change or suspension signs the user out.',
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
function priceSummary(input: number, output: number) {
  const usd = (value: number) =>
    '$' + value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 6 });
  return 'Price limits · ' + usd(input) + ' input / ' + usd(output) + ' output per 1M tokens';
}

function modelPricing(i: number, vendor: string, m?: Model) {
  // An older server still requires explicit micro-dollar prices.
  if (vendor !== 'inferhub' || !engine.inferhubBidDefaults)
    return pair(
      field(
        i + '-inputMicrosPerMillion',
        'Input price · µUSD / 1M',
        m?.inputMicrosPerMillion,
        'number',
        'required min="1"',
      ),
      field(
        i + '-outputMicrosPerMillion',
        'Output price · µUSD / 1M',
        m?.outputMicrosPerMillion,
        'number',
        'required min="1"',
      ),
    );
  const limits = m ?? engine.inferhubBidDefaults;
  const input = limits.inputMicrosPerMillion / 1e6;
  const output = limits.outputMicrosPerMillion / 1e6;
  const attrs = 'required min="0.000001" max="1000" step="0.000001"';
  return (
    '<div class="bids">' +
    tick(i + '-adaptiveBidding', 'Start low and raise only if needed', m ? !!m.adaptiveBidding : true) +
    '<details><summary>' +
    priceSummary(input, output) +
    '</summary>' +
    '<p>With automatic bidding, JARVIS raises the offer only if the price is too low. Turn it off to bid these limits immediately.</p>' +
    pair(
      field(i + '-inputMicrosPerMillion', 'Max input · USD / 1M', input, 'number', attrs),
      field(i + '-outputMicrosPerMillion', 'Max output · USD / 1M', output, 'number', attrs),
    ) +
    '</details></div>'
  );
}
editor.addEventListener('input', (e) => {
  if (!(e.target instanceof HTMLInputElement)) return;
  const details = e.target.closest<HTMLDetailsElement>('.bids details');
  if (!details) return;
  const [input, output] = details.querySelectorAll<HTMLInputElement>('input');
  details.querySelector('summary')!.textContent =
    input.validity.valid && output.validity.valid
      ? priceSummary(input.valueAsNumber, output.valueAsNumber)
      : 'Check price limits';
});
editor.addEventListener(
  'invalid',
  (e) => {
    if (!(e.target instanceof HTMLInputElement)) return;
    const details = e.target.closest<HTMLDetailsElement>('.bids details');
    if (details) details.open = true;
  },
  true,
);

function modelForm(i: number, vendor: string, m?: Model) {
  const input = (name: keyof Model, title: string, value: unknown, type = 'number') =>
    field(i + '-' + name, title, value, type, 'required ' + (type === 'number' ? 'min="1"' : 'maxlength="160"'));
  return (
    '<fieldset data-model="' +
    i +
    '"><legend>Model</legend>' +
    pair(input('id', 'Model identifier', m?.id, 'text'), input('name', 'Display name', m?.name, 'text')) +
    pair(
      input('maxInputTokens', 'Input limit', m?.maxInputTokens ?? 8192),
      input('maxOutputTokens', 'Output limit', m?.maxOutputTokens ?? 1024),
    ) +
    '<div data-pricing>' +
    modelPricing(i, vendor, m) +
    '</div>' +
    pair(
      input('timeoutMs', 'Timeout (ms)', m?.timeoutMs ?? 15000),
      select(
        i + '-outputParameter',
        'Output parameter',
        [
          ['max_tokens', 'max_tokens'],
          ['max_completion_tokens', 'max_completion_tokens'],
        ],
        m?.outputParameter || 'max_tokens',
      ),
    ) +
    tick(i + '-streaming', 'Streaming chat', m?.streaming ?? true) +
    tick(i + '-structuredOutput', 'Structured output', m?.structuredOutput ?? true) +
    tick(i + '-streamUsageOption', 'Request stream usage', m?.streamUsageOption ?? true) +
    btn('Remove model', 'remove-model', String(i), 'ghost sm') +
    '</fieldset>'
  );
}
let modelIndex = 0;
function provider(p?: Vendor, discovered?: string) {
  const opt = p?.options;
  const custom = p?.key.startsWith('custom-');

  const choices = engine.vendors.filter((v) => p?.key === v || !engine.providers.some((row) => row.key === v));
  if (!p || custom) choices.push(p?.key ?? 'custom');
  modelIndex = p?.models.length ?? 0;
  drawer(
    p ? 'Configure provider' : 'Add provider',
    select(
      'vendor',
      'Provider type',
      choices.map((v) => [v, v.startsWith('custom') ? 'Custom OpenAI-compatible' : v]),
      p?.key || choices[0],
      !!p,
    ) +
      field('name', 'Display name', p?.name) +
      field('baseUrl', 'Base URL', opt?.baseUrl ?? engine.bases[p?.key ?? choices[0]], 'url', '') +
      select(
        'auth',
        'Authentication',
        [
          ['bearer', 'Bearer token'],
          ['api-key', 'API key header'],
        ],
        opt?.auth ?? 'bearer',
      ) +
      pair(
        field('organization', 'Organization', opt?.organization, 'text', ''),
        field('project', 'Project', opt?.project, 'text', ''),
      ) +
      pair(
        field('retries', 'Capacity retries', opt?.retries ?? 1, 'number', 'min="0" max="3"'),
        field('temperature', 'Temperature', opt?.temperature, 'number', 'step="0.01" min="0" max="2"'),
      ) +
      field('defaultModel', 'Preferred test model', opt?.defaultModel ?? discovered, 'text', '') +
      field(
        'key',
        p?.configured ? 'Replace credential (leave blank to keep)' : 'Server credential',
        '',
        'password',
        'autocomplete="new-password" ' + (engine.encryption ? '' : 'disabled'),
      ) +
      tick('enabled', 'Enable provider', p?.enabled ?? false) +
      notice(
        'Use the provider’s published identifiers and supported limits. Test the catalog before routing. Credentials are write-only.',
      ) +
      '<div id="models">' +
      (p?.models.map((m, i) => modelForm(i, p.key, m)).join('') || '') +
      (p && discovered ? modelForm(modelIndex++, p.key) : '') +
      '</div>' +
      btn('Add model', 'add-model'),
    async (data) => {
      const vendor = p?.key || String(data.get('vendor'));
      const models = Array.from(editor.querySelectorAll<HTMLElement>('[data-model]')).map((el) => {
        const i = el.dataset.model + '-';
        const model: Record<string, unknown> = { enabled: true };
        for (const name of ['id', 'name', 'outputParameter']) model[name] = data.get(i + name);
        for (const name of ['maxInputTokens', 'maxOutputTokens', 'timeoutMs']) model[name] = Number(data.get(i + name));
        const bidding = vendor === 'inferhub' && !!engine.inferhubBidDefaults;
        if (bidding) model.adaptiveBidding = data.has(i + 'adaptiveBidding');
        for (const name of ['inputMicrosPerMillion', 'outputMicrosPerMillion']) {
          const rate = Number(data.get(i + name));
          model[name] = bidding ? Math.round(rate * 1e6) : rate;
        }
        for (const name of ['streaming', 'structuredOutput', 'streamUsageOption']) model[name] = data.has(i + name);
        const cached = p?.models.find((m) => m.id === model.id)?.cachedMicrosPerMillion;
        if (cached != null) model.cachedMicrosPerMillion = cached;
        return model;
      });
      const key = vendor === 'custom' ? 'custom-' + crypto.randomUUID().slice(0, 16) : vendor;
      const opt = {
        baseUrl: key.startsWith('custom-') ? String(data.get('baseUrl')).trim().replace(/\/$/, '') : undefined,
        organization: data.get('organization') || undefined,
        project: data.get('project') || undefined,
        auth: data.get('auth'),
        retries: Number(data.get('retries')),
        temperature: data.get('temperature') ? Number(data.get('temperature')) : undefined,
        defaultModel: data.get('defaultModel') || undefined,
      };
      sub = 'providers';
      if (confirm('Save this provider configuration for all accounts?'))
        await save('ai/providers/' + key, 'PUT', {
          options: opt,
          name: data.get('name'),
          key: data.get('key') || undefined,
          enabled: data.has('enabled'),
          models,
        });
    },
  );
  const type = editor.querySelector<HTMLSelectElement>('#vendor')!;
  const base = editor.querySelector<HTMLInputElement>('#baseUrl')!;
  const update = () => {
    base.readOnly = !type.value.startsWith('custom');
    base.required = !base.readOnly;
    base.value = engine.bases[type.value] ?? opt?.baseUrl ?? '';
  };
  type.onchange = () => {
    update();
    for (const el of editor.querySelectorAll<HTMLElement>('[data-model]'))
      el.querySelector('[data-pricing]')!.innerHTML = modelPricing(Number(el.dataset.model), type.value);
  };
  update();
  if (discovered) {
    const el = editor.querySelectorAll<HTMLInputElement>('[name$="-id"]');
    el[el.length - 1].value = discovered;
    editor.querySelector<HTMLInputElement>('[name="' + (modelIndex - 1) + '-name"]')!.value = discovered.slice(0, 80);
  }
}
function route(purpose: string) {
  const selected = engine.routes[purpose];
  const current = selected === 'off' ? undefined : selected;
  const choices = engine.providers
    .filter((p) => p.enabled)
    .flatMap((p) =>
      p.models
        .filter((m) => purpose === 'assistant_chat' || m.structuredOutput)
        .map((m) => [p.key + '|' + m.id, p.name + ' / ' + m.id]),
    );
  drawer(
    labels[purpose],
    select(
      'route',
      'Provider and model',
      [
        ['inherit', purpose === 'default' ? 'Deployment configuration' : 'Global default'],
        ['off', 'No AI'],
        ...choices,
      ],
      routeValue(purpose),
    ) +
      select(
        'fallback',
        'Fallback provider and model',
        [['', 'None'], ...choices],
        current?.fallback ? current.fallback.provider + '|' + current.fallback.model : '',
      ) +
      pair(
        field('temperature', 'Temperature', current?.temperature, 'number', 'step="0.01" min="0" max="2"'),
        field('limit', 'Output limit', current?.maxOutputTokens, 'number', 'min="64" max="8192"'),
      ) +
      notice(
        'Only compatible enabled models are listed. Fallback applies to explicit routes after an unbilled refusal.',
      ),
    async (data) => {
      const choice = String(data.get('route'));
      const [provider, model] = choice.split('|');
      const [backup, id] = String(data.get('fallback')).split('|');
      await save('ai/routes/' + purpose, 'PUT', {
        route: model
          ? {
              provider,
              model,
              fallback: id ? { provider: backup, model: id } : undefined,
              temperature: data.get('temperature') ? Number(data.get('temperature')) : undefined,
              maxOutputTokens: data.get('limit') ? Number(data.get('limit')) : undefined,
            }
          : choice,
      });
    },
  );
}
async function action(name: string, value: string) {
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
      location.hash = value;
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
    case 'provider':
      provider(engine.providers.find((p) => p.key === value));
      break;
    case 'route':
      route(value);
      break;
    case 'add-model':
      editor
        .querySelector('#models')!
        .insertAdjacentHTML(
          'beforeend',
          modelForm(modelIndex++, editor.querySelector<HTMLSelectElement>('#vendor')!.value),
        );
      break;
    case 'remove-model':
      editor.querySelector('[data-model="' + value + '"]')?.remove();
      break;
    case 'default': {
      const [provider, model] = value.split('|');
      if (confirm('Use this model as the shared default?'))
        await save('ai/routes/default', 'PUT', { route: { provider, model } });
      break;
    }
    case 'retire':
      if (confirm('Delete the provider and its credential? Historical usage will be retained.'))
        await save('ai/providers/' + value, 'DELETE', {});
      break;
    case 'fetch-models': {
      const p = engine.providers.find((x) => x.key === value)!;
      const result = await api<{ ids: string[] }>('/admin/ai/providers/' + value + '/test', 'POST', {});
      const available = result.ids.filter((id) => !p.models.some((m) => m.id === id));
      if (!available.length) {
        notify('No additional model identifiers returned.');
        await refresh();
        break;
      }
      drawer(
        'Available models',
        select(
          'id',
          'Model identifier',
          available.map((id) => [id, id]),
          available[0],
        ) +
          notice(
            p.key === 'inferhub'
              ? 'Review model capabilities and price limits before saving.'
              : 'Verify capabilities and rates before saving.',
          ),
        async (data) => {
          editor.close();
          provider(p, String(data.get('id')));
        },
        'Configure model',
      );
      break;
    }
    case 'prompt': {
      const [key, id] = value.split('|');
      const p = engine.providers.find((x) => x.key === key)!;
      drawer(
        'Send test prompt',
        select(
          'model',
          'Model',
          p.models.map((m) => [m.id, m.id]),
          id || p.options.defaultModel || p.models[0].id,
        ) +
          field('prompt', 'Prompt', '', 'text', 'maxlength="2000" required autocomplete="off"') +
          notice('This sends a real request using the managed key. Provider charges may apply.') +
          '<div id="reply" aria-live="polite"></div>',
        async (data) => {
          const reply = editor.querySelector<HTMLElement>('#reply')!;
          reply.textContent = '';
          const result = await api<{
            text: string;
            model: { id: string };
            usage: { inputTokens?: number; outputTokens?: number; costKind: string; chargedMicros: number };
            latency: number;
          }>('/admin/ai/providers/' + key + '/prompt', 'POST', Object.fromEntries(data));
          reply.textContent =
            'Inference verified · ' +
            result.model.id +
            ' · ' +
            result.latency +
            ' ms · Input ' +
            (result.usage.inputTokens ?? '—') +
            ' · Output ' +
            (result.usage.outputTokens ?? '—') +
            (result.usage.costKind === 'held'
              ? ' · Cost unavailable (budget held)'
              : ' · ' +
                (result.usage.costKind === 'confirmed' ? 'Reported cost' : 'Estimated cost') +
                ' $' +
                (result.usage.chargedMicros / 1e6).toFixed(6)) +
            '\n\n' +
            result.text;
          reply.scrollIntoView({ block: 'nearest' });
          await refresh();
        },
        'Send prompt',
      );
      break;
    }
    case 'test': {
      try {
        const result = await api<{ available: number; missing: string[] }>(
          '/admin/ai/providers/' + value + '/test',
          'POST',
          {},
        );
        notify(
          result.missing.length
            ? 'Unavailable models: ' + result.missing.join(', ')
            : 'Connected · ' + fmt(result.available) + ' models visible',
        );
      } finally {
        await refresh();
      }
      break;
    }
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
            integrationState.redirect || origin + '/plugins/lapse/callback',
            'url',
          ) +
          notice('Authorization Code with S256 PKCE. JARVIS requests items:read only.'),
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
    case 'merge':
    case 'source': {
      const choices: Topic[] = [];
      for (let i = 0; i <= 1000000; i += 50) {
        const batch = await api<Topic[]>('/admin/topics?offset=' + i);
        choices.push(...batch.slice(0, 50));
        if (batch.length <= 50) break;
      }
      if (!choices.length) return notify('Create a topic first.');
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
                notice('Saved articles and briefing history stay intact. This merge cannot be undone automatically.') +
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
          notice('JARVIS checks the public endpoint and parses the feed before saving it.'),
        async (data) =>
          save(
            'sources',
            'POST',
            { ...Object.fromEntries(data), intervalSeconds: Number(data.get('intervalSeconds')) },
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
        await save('sources/' + value, 'PATCH', { enabled: sources.find((s) => s.id === value)!.status !== 'active' });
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
          await save('jobs/' + value, 'PUT', { minutes: Number(data.get('minutes')), enabled: data.has('enabled') });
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
  if (el.id === 'nav') location.hash = el.value;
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
window.addEventListener('hashchange', () => {
  if (token) void navigate();
});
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
