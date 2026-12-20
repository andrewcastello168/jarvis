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
  assistant_chat: 'AI Chat',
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
};
type TestResult = { testedAt: string | null; testOk: boolean | null };
type Vendor = TestResult & { key: string; name: string; enabled: boolean; configured: boolean; models: Model[] };
type Engine = {
  providers: Vendor[];
  vendors: string[];
  effective: Record<
    string,
    { source: string; model: string | null; provider: string; available: boolean; disabled: boolean }
  >;
  routes: Record<string, { provider: string; model: string } | 'off'>;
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
    '<div class="workspace"><div class="workspace-icon">J</div>' +
    subtitle('JARVIS', 'Management workspace') +
    '</div>' +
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
    '<div class="crumb">Management / <b>' +
    title +
    '</b></div><div class="row">' +
    badge(home.admin.role) +
    btn('Refresh', 'refresh', '', 'ghost sm') +
    btn('Sign out', 'logout', '', 'mobile-signout secondary sm') +
    '</div></header>' +
    '<div class="mobile-nav"><select aria-label="Management" id="nav">' +
    options(nav, page) +
    '</select></div><main class="main" id="main"></main></div></div>';
}

function overview() {
  const c = home.counts,
    max = Math.max(1, ...home.trend.map((item) => Number(item.tokens)));
  const chart =
    '<div class="usage-chart">' +
    home.trend
      .map(
        (item) =>
          '<div class="usage-col"><div class="num">' +
          fmt(item.tokens) +
          '</div><div class="bar" style="height:' +
          (Number(item.tokens) / max) * 76 +
          '%"></div><div class="day">' +
          new Date(item.day).toLocaleDateString('en-US', { weekday: 'short', timeZone: 'UTC' }) +
          '</div></div>',
      )
      .join('') +
    '</div>';
  return (
    heading('Overview', 'Monitor and manage your JARVIS instance.') +
    '<div class="stack">' +
    (Number(c.failures)
      ? notice(fmt(c.failures) + ' job alerts in the last 24 hours. Review execution history.')
      : '') +
    (home.automatic && !home.lastRun
      ? notice('Automatic briefing dispatch is unconfirmed. Check the scheduler connection.')
      : '') +
    (home.automatic && home.lastRun && Date.parse(home.checkedAt) - Date.parse(home.lastRun) > 240000
      ? notice('No successful automatic briefing check in over four minutes.')
      : '') +
    (!Number(c.providers)
      ? notice('No shared AI provider enabled. Catalog and local recommendations remain available.')
      : '') +
    '<div class="grid">' +
    metric('Active accounts', fmt(c.accounts), 'Registered and active', '◎') +
    metric('Managed topics', fmt(c.topics), fmt(c.preparing) + ' in preparation', '◇') +
    metric('AI tokens', fmt(home.trend.reduce((sum, x) => sum + Number(x.tokens), 0)), 'Last 7 days · UTC', '✧') +
    metric('Job alerts', fmt(c.failures), 'Last 24 hours', '◷') +
    '</div><div class="grid two">' +
    card('AI usage', chart, btn('View usage', 'go', 'usage')) +
    card(
      'System health',
      '<div class="status-list">' +
        row('Last database check', when(home.checkedAt)) +
        row('Overview query time', fmt(home.queryMs) + ' ms') +
        row('AI providers', fmt(c.providers) + ' enabled') +
        row(
          'Briefing worker',
          badge(
            !home.automatic
              ? 'paused'
              : home.lastRun
                ? Date.parse(home.checkedAt) - Date.parse(home.lastRun) > 240000
                  ? 'delayed'
                  : 'observed'
                : 'unconfirmed',
          ),
        ) +
        row('Last automatic run', home.lastRun ? when(home.lastRun) : 'No successful run yet') +
        row('Source retries', fmt(c.retries)) +
        '</div>',
    ) +
    '</div><div class="grid two">' +
    card(
      'Shared collection',
      '<div class="status-list">' +
        row('Active sources', fmt(c.sources)) +
        row('Stored articles', fmt(c.articles)) +
        row('Preparing channels', fmt(c.preparing)) +
        '</div>',
      btn('Manage', 'go', 'topics'),
    ) +
    card(
      'Recent activity',
      home.recent
        .map((x) => '<div class="activity-row">' + subtitle(x.action, when(x.occurred_at)) + '</div>')
        .join('') || 'No activity yet.',
      btn('View logs', 'go', 'audit'),
    ) +
    '</div></div>'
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
function health(result: TestResult) {
  return result.testedAt
    ? badge(result.testOk ? 'validated' : 'failed') + ' ' + when(result.testedAt)
    : badge('unconfirmed');
}
function aiPage() {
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
  return (
    heading(
      'AI Engine',
      'Shared providers, models and per-feature routing.',
      owner() ? btn('Add provider', 'provider', '', 'primary') : badge('read only'),
    ) +
    '<div class="stack">' +
    (!engine.encryption ? notice('A server credential key is required to store new API keys.') : '') +
    card('Global default', show('default'), btn('Configure', 'route', 'default', 'secondary sm', !owner())) +
    '<h2>Providers</h2><div class="grid three">' +
    (engine.providers
      .map((p) =>
        card(
          p.name,
          '<div class="provider-meta">' +
            esc(p.key) +
            ' · ' +
            p.models.length +
            ' models<br>' +
            (p.configured ? 'Credential configured' : 'No credential') +
            '<br>' +
            health(p) +
            '</div>' +
            actions(
              btn('Configure', 'provider', p.key, 'secondary sm', !owner()),
              btn('Test connection', 'test', p.key, 'ghost sm', !owner() || !p.configured || !p.enabled),
            ),
          badge(p.enabled ? 'enabled' : 'disabled'),
        ),
      )
      .join('') || notice('No managed providers configured.')) +
    '</div>' +
    card(
      'Feature routing',
      table(
        ['Feature', 'Provider and model', 'Actions'],
        engine.purposes.map((p) => [
          esc(labels[p] || p),
          show(p),
          actions(btn('Edit route', 'route', p, 'secondary sm', !owner())),
        ]),
      ),
    ) +
    '</div>'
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
                  subtitle(s.name, s.endpoint_url),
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
                  fmt(s.articles),
                  actions(btn(s.status === 'active' ? 'Pause' : 'Resume', 'source-state', s.id)),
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
            .join('') + '</div>',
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
            .join('') + '</div>',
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

type Integration = TestResult & { enabled: boolean; configured: boolean; simulated: boolean };
function integration(data: Integration) {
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
        row('Last issuer check', health(data)) +
        '</div><div class="line"></div>' +
        actions(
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
function modelForm(i: number, m?: Model) {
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
    pair(
      input('inputMicrosPerMillion', 'Input price · µUSD / 1M', m?.inputMicrosPerMillion),
      input('outputMicrosPerMillion', 'Output price · µUSD / 1M', m?.outputMicrosPerMillion),
    ) +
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
function provider(p?: Vendor) {
  const choices = engine.vendors.filter((v) => p?.key === v || !engine.providers.some((row) => row.key === v));
  if (!choices.length) return notify('Every supported provider already has a configuration.');
  modelIndex = p?.models.length || 1;
  drawer(
    p ? 'Configure provider' : 'Add provider',
    select(
      'vendor',
      'Provider type',
      choices.map((v) => [v, v]),
      p?.key || choices[0],
      !!p,
    ) +
      field('name', 'Display name', p?.name) +
      field(
        'key',
        p?.configured ? 'Replace credential (leave blank to keep)' : 'Server credential',
        '',
        'password',
        'autocomplete="new-password" ' + (engine.encryption ? '' : 'disabled'),
      ) +
      tick('enabled', 'Enable provider', p?.enabled ?? false) +
      notice(
        'Use the provider’s published identifiers, limits and rates. Test the catalog before routing. Credentials are write-only.',
      ) +
      '<div id="models">' +
      (p?.models.map((m, i) => modelForm(i, m)).join('') || modelForm(0)) +
      '</div>' +
      btn('Add model', 'add-model'),
    async (data) => {
      const models = Array.from(editor.querySelectorAll<HTMLElement>('[data-model]')).map((el) => {
        const i = el.dataset.model + '-';
        const model: Record<string, unknown> = { enabled: true };
        for (const name of ['id', 'name', 'outputParameter']) model[name] = data.get(i + name);
        for (const name of [
          'maxInputTokens',
          'maxOutputTokens',
          'inputMicrosPerMillion',
          'outputMicrosPerMillion',
          'timeoutMs',
        ])
          model[name] = Number(data.get(i + name));
        for (const name of ['streaming', 'structuredOutput', 'streamUsageOption']) model[name] = data.has(i + name);
        const cached = p?.models.find((m) => m.id === model.id)?.cachedMicrosPerMillion;
        if (cached != null) model.cachedMicrosPerMillion = cached;
        return model;
      });
      if (!models.length) throw Error('Add at least one model.');
      if (confirm('Save this provider configuration for all accounts?'))
        await save('ai/providers/' + (p?.key || data.get('vendor')), 'PUT', {
          name: data.get('name'),
          key: data.get('key') || undefined,
          enabled: data.has('enabled'),
          models,
        });
    },
  );
}
function route(purpose: string) {
  const choices = engine.providers
    .filter((p) => p.enabled)
    .flatMap((p) =>
      p.models
        .filter((m) =>
          purpose === 'default'
            ? m.streaming && m.structuredOutput
            : purpose === 'assistant_chat'
              ? m.streaming
              : m.structuredOutput,
        )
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
    ) + notice('Only compatible models from enabled providers are listed.'),
    async (data) => {
      const choice = String(data.get('route'));
      const [provider, model] = choice.split('|');
      await save('ai/routes/' + purpose, 'PUT', { route: model ? { provider, model } : choice });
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
      editor.querySelector('#models')!.insertAdjacentHTML('beforeend', modelForm(modelIndex++));
      break;
    case 'remove-model':
      editor.querySelector('[data-model="' + value + '"]')?.remove();
      break;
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
    case 'lapse':
      if (confirm(value === 'true' ? 'Enable Lapse for all accounts?' : 'Stop Lapse requests for every account?'))
        await save('integrations/lapse', 'PUT', { enabled: value === 'true' });
      break;
    case 'lapse-test':
      await save('integrations/lapse/test', 'POST', {}, 'Issuer check finished');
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
          select(
            'topicId',
            'Associate with topic',
            choices.map((t) => [t.id, t.name]),
            choices[0].id,
          ) +
          notice('JARVIS checks the public endpoint and parses the feed before saving it.'),
        async (data) => save('sources', 'POST', Object.fromEntries(data), 'Source validated and linked'),
        'Validate and save',
      );
      break;
    }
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
