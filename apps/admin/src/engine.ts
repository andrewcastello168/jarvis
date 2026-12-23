import { esc, btn, field, select, notice, when, pair, actions, tick, fmt, options, subtitle, table } from './ui.js';
// The API and reservation leases always need a concrete, bounded duration.
const defaultModelTimeoutMs = 60_000;
const seconds = (ms: number) => ms / 1000 + ' s';
const pricingLabels = { standard: 'Standard · No bid', fixed: 'Fixed bid', automatic: 'Automatic bid' };
type PricingMode = keyof typeof pricingLabels;
const pricingMode = (m: Model): PricingMode =>
  m.providerPricing ? 'standard' : m.adaptiveBidding ? 'automatic' : 'fixed';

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
  providerPricing?: boolean;
};
export type TestResult = { testedAt: string | null; testOk: boolean | null };
type ProviderOptions = {
  baseUrl?: string;
  defaultModel?: string;
  auth?: string;
  retries?: number;
  temperature?: number;
  organization?: string;
  project?: string;
};
type Target = { provider: string; model: string; enabled?: boolean };
type Route = Target & {
  fallbacks?: Target[];
  temperature?: number;
  maxOutputTokens?: number;
  timeoutMs?: number;
  maxAttempts?: number;
  conditions?: string[];
};
type Log = {
  trace: string;
  request_id: string;
  fallback_reason?: string;
  attempt: number;
  probe_route?: string;
  access_mode: string;
  exchanges: {
    latency: number;
    status?: number;
    decision: string;
    hint?: string;
    finish?: string;
    pricing?: PricingMode;
    stream?: boolean;
    settings?: string;
    bid?: Pick<Model, 'inputMicrosPerMillion' | 'outputMicrosPerMillion'>;
  }[];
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
  catalog: string[];
  hints?: Record<
    string,
    {
      alias?: boolean;
      output?: string;
      inputLimit?: number;
      outputLimit?: number;
      outputParameter?: string;
      omitTemperature?: boolean;
    }
  >;
  prices: Record<string, { input: number; output: number }>;
  syncedAt: string | null;
  inferenceAt: string | null;
  key: string;
  name: string;
  enabled: boolean;
  configured: boolean;
  models: Model[];
};
export type Engine = {
  migrationRequired?: boolean;
  providers: Vendor[];
  vendors: string[];
  supportsProviderPricing?: boolean;
  inferhubBidDefaults?: Pick<Model, 'inputMicrosPerMillion' | 'outputMicrosPerMillion'>;
  bases: Record<string, string>;
  effective: Record<
    string,
    { source: string; model: string | null; provider: string; available: boolean; disabled: boolean }
  >;
  version: number;
  conditions: string[];
  probes: {
    provider_key: string;
    model_id: string;
    status: string;
    error_code?: string;
    created_at: string;
  }[];
  routes: Record<string, Route | 'off'>;
  purposes: string[];
  environment: Record<string, string>;
  encryption: boolean;
};

type Host = {
  api: <T>(path: string, method?: string, body?: object, retry?: boolean, signal?: AbortSignal) => Promise<T>;
  editor: HTMLDialogElement;
  drawer: (title: string, body: string, commit?: (data: FormData) => Promise<void>, submit?: string) => void;
  tab: (index: number) => Promise<void>;
  refresh: () => Promise<void>;
  notify: (message: string) => void;
  owner: () => boolean;
  labels: Record<string, string>;
};

const button = (
  label: string,
  action: string,
  value: string | number = '',
  style = 'secondary sm',
  disabled = false,
  aria?: string,
) => btn(label, 'ai-' + action, String(value), style, disabled, aria);
const usd = (micros: unknown) => (micros == null ? '—' : '$' + (Number(micros) / 1e6).toFixed(6));
const key = (t: Target) => t.provider + '|' + t.model;
const parse = (id: string): Target => ({ provider: id.split('|')[0], model: id.split('|')[1] });
const errorLabel = (code: string) =>
  (
    ({
      PROVIDER_RATE_LIMITED: 'Rate limited',
      PROVIDER_SATURATED: 'At capacity',
      PROVIDER_AUTH: 'Authentication failed',
      PROVIDER_MODEL: 'Model unavailable',
      PROVIDER_BALANCE: 'Insufficient balance',
      PROVIDER_BUSY: 'Busy',
      PROVIDER_REJECTED: 'Request rejected',
      OUTPUT_LIMIT_REACHED: 'Reply limit reached',
      EMPTY_PROVIDER_RESPONSE: 'Empty reply',
      INCOMPLETE_PROVIDER_STREAM: 'Stream interrupted',
      INVALID_PROVIDER_RESPONSE: 'Unverified response',
      PROVIDER_BID_LIMIT: 'Bid limit reached',
      PROVIDER_UNAVAILABLE: 'Unavailable',
    }) as Record<string, string>
  )[code] ?? code;
const title = (name: string, hint: string, actions = '') =>
  `<div class="ai-title"><div><h2>${esc(name)}</h2><p>${esc(hint)}</p></div><div class="actions">${actions}</div></div>`;
const muted = (text: string) => `<small>${esc(text)}</small>`;
const empty = (message: string) => `<div class="ai-empty">${esc(message)}</div>`;
type Entry = {
  v: Vendor;
  m?: Model;
  id: string;
  ref: string;
  used: string[];
  search: string;
  estimate?: number;
};
type Draft = { route: Route | 'off'; version: number };
type Result = {
  model: { id: string; provider: string };
  text: string;
  traceId: string;
  latency: number;
  usage: { costKind: string; chargedMicros: number; inputTokens?: number; outputTokens?: number };
};
const today = () => new Date().toISOString().slice(0, 10);
const initialFilters = () => ({
  from: new Date(Date.now() - 29 * 86400000).toISOString().slice(0, 10),
  to: today(),
  q: '',
  provider: '',
  purpose: '',
  status: '',
  group: 'model',
  model: '',
});
const words = (s: string) =>
  s
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
export function AIEngine({ api, editor, drawer, refresh, notify, owner: isOwner, labels, tab }: Host) {
  let loaded: Engine | undefined;
  let revision = 0;
  function engine() {
    if (!loaded) throw Error('Reload AI Engine to see the latest configuration.');
    return loaded;
  }
  const owner = () => isOwner() && !loaded?.migrationRequired;
  async function loadEngine() {
    const data = await api<Engine>('/admin/ai');
    if (
      !data.routes ||
      !data.effective ||
      !Number.isInteger(data.version) ||
      ![data.purposes, data.probes, data.conditions, data.providers, data.vendors].every(Array.isArray) ||
      !data.providers.every(
        (v) => v && Array.isArray(v.models) && Array.isArray(v.catalog) && v.prices && v.options,
      )
    ) {
      throw Error(
        'This API version does not support the current AI Engine. Restart the API from the same release as Admin, then reload.',
      );
    }
    return data;
  }
  let entries: Entry[] = [];
  let section = 0,
    scope = 'assistant_chat',
    drag = -1;
  const drafts = new Map<string, Draft>();
  let pickerIndex = 0,
    pickMode: 'route' | 'play' = 'route';
  let libraryProvider = '',
    librarySearch = '',
    libraryFilter = '',
    libraryLimit = 40;
  let comparison: string[] = [],
    prompt = '',
    testRoute = '',
    results = '',
    running: AbortController | undefined;
  let filters = initialFilters(),
    offset = 0,
    logs: Log[] = [];
  const byKey = (id: string) => entries.find((e) => e.ref === id);
  const vendor = (id: string) => engine().providers.find((v) => v.key === id)!;
  function catalog() {
    const used = new Map<string, string[]>();
    for (const purpose of ['default', ...engine().purposes]) {
      const r = engine().routes[purpose] ?? engine().routes.default;
      const effective = engine().effective[purpose];
      const models =
        r === 'off'
          ? []
          : r
            ? [r, ...(r.fallbacks ?? [])]
            : effective?.model
              ? [{ provider: effective.provider, model: effective.model }]
              : [];
      for (const t of models) used.set(key(t), [...(used.get(key(t)) ?? []), labels[purpose] ?? purpose]);
    }
    entries = engine().providers.flatMap((v) => {
      const models = new Map(v.models.map((m) => [m.id, m]));
      return [...new Set([...models.keys(), ...v.catalog])].map((id) => {
        const m = models.get(id),
          ref = v.key + '|' + id;
        return {
          v,
          id,
          m,
          ref,
          used: used.get(ref) ?? [],
          search: [id, m?.name, v.key, v.name].join(' ').toLowerCase(),
          estimate:
            m && !m.providerPricing
              ? (m.inputMicrosPerMillion * 1000 + m.outputMicrosPerMillion * 250) / 1e6
              : m && typeof v.prices[id]?.input === 'number'
                ? v.prices[id].input * 1000 + v.prices[id].output * 250
                : undefined,
        };
      });
    });
  }
  function catalogInfo(e: Entry) {
    const hints = e.v.hints?.[e.id];
    if (!hints) return '';
    const info = [];
    if (hints.alias) info.push('Alias · availability depends on routing');
    if (hints.output) info.push(hints.output === 'text' ? 'Text output' : 'Non-chat output · ' + hints.output);
    if (hints.inputLimit) info.push('Input up to ' + fmt(hints.inputLimit));
    if (hints.outputLimit) info.push('Output up to ' + fmt(hints.outputLimit));
    if (hints.outputParameter) info.push('Uses ' + hints.outputParameter);
    if (hints.omitTemperature) info.push('Temperature omitted');
    return info.length ? muted(info.join(' · ')) : '';
  }
  function modelInfo(e: Entry) {
    const probe = engine().probes.find((r) => r.provider_key === e.v.key && r.model_id === e.id);
    const status = probe
      ? (probe.status === 'completed' ? 'Passed' : errorLabel(probe.error_code ?? probe.status)) +
        ' · ' +
        when(probe.created_at)
      : 'Not tested';
    const config = !e.v.enabled
      ? 'Provider disabled'
      : !e.m
        ? 'Catalog only'
        : !e.m.enabled
          ? 'Disabled'
          : e.v.syncedAt && !e.v.catalog.includes(e.id)
            ? 'Missing from last sync'
            : '';
    return `<div class="ai-model"><span class="ai-mark" aria-hidden="true">${esc(e.v.name.slice(0, 1).toUpperCase())}</span><div><strong>${esc(e.m?.name || e.id)}</strong>
    <code>${esc(e.v.name)} · ${esc(e.id)}</code>${config ? '<small class="ai-warn">' + esc(config) + '</small>' : ''}
    ${catalogInfo(e)}<small class="${probe?.status === 'completed' ? 'ai-good' : ''}">${esc(status)}</small></div></div>`;
  }
  function catalogPrice(e: Entry) {
    const quote = e.v.prices[e.id];
    return quote && typeof quote.input === 'number'
      ? muted('Catalog · $' + quote.input + ' in / $' + quote.output + ' out per 1M · ' + when(e.v.syncedAt))
      : muted(e.v.catalog.includes(e.id) ? 'Listed in catalog · Price unavailable' : 'Catalog price unavailable');
  }
  function price(e: Entry) {
    if (!e.m) return catalogPrice(e);
    if (e.m.providerPricing)
      return (
        muted(pricingLabels.standard) +
        catalogPrice(e) +
        (e.estimate != null ? muted('Catalog estimate ' + usd(e.estimate)) : '')
      );
    const rate = (v: number) =>
      '$' + (v / 1e6).toLocaleString('en-US', { maximumFractionDigits: 6, minimumFractionDigits: 2 });
    const cap = e.v.key === 'inferhub';
    return (
      (e.v.prices[e.id] ? catalogPrice(e) : '') +
      muted(
        (cap ? (e.m.adaptiveBidding ? 'Automatic bid · Max ' : 'Fixed bid ') : 'Configured ') +
          rate(e.m.inputMicrosPerMillion) +
          ' / ' +
          rate(e.m.outputMicrosPerMillion) +
          ' · ' +
          (cap ? 'At cap ' : 'Est. ') +
          usd(e.estimate),
      )
    );
  }
  function find(query: string, provider: string, filter: string) {
    const terms = words(query),
      q = query.trim().toLowerCase();
    const rank = (e: Entry) =>
      e.id.toLowerCase() === q
        ? 0
        : words(e.id).join(' ') === terms.join(' ')
          ? 1
          : e.id.toLowerCase().startsWith(q)
            ? 2
            : 3;
    return entries
      .filter(
        (e) =>
          (!provider || e.v.key === provider) &&
          terms.every((w) => e.search.includes(w)) &&
          (filter === 'used'
            ? e.used.length
            : filter === 'unused'
              ? e.m && !e.used.length
              : filter === 'alias'
                ? e.v.hints?.[e.id]?.alias
                : filter === 'passed'
                  ? engine().probes.some(
                      (p) => p.provider_key === e.v.key && p.model_id === e.id && p.status === 'completed',
                    )
                  : filter === 'catalog'
                    ? !e.m
                    : filter === 'configured'
                      ? e.m
                      : filter === 'disabled'
                        ? !e.v.enabled || e.m?.enabled === false
                        : filter === 'stream'
                          ? e.m?.streaming
                          : filter === 'structured'
                            ? e.m?.structuredOutput
                            : true),
      )
      .sort((a, b) =>
        filter === 'cost'
          ? (a.estimate ?? Infinity) - (b.estimate ?? Infinity)
          : rank(a) - rank(b) || Number(!!b.m) - Number(!!a.m),
      );
  }
  function searchBox(picking: boolean) {
    const p = picking ? 'pick' : 'library';
    return `<div class="ai-search"><input type="search" autocomplete="off" id="${p}Query" aria-label="Search models" placeholder="Search provider, name or model ID" value="${esc(picking ? '' : librarySearch)}">
    <select id="${p}Provider" aria-label="Provider">${options([['', 'All providers'], ...engine().providers.map((v) => [v.key, v.name])], picking ? '' : libraryProvider)}</select>
    <select id="${p}Filter" aria-label="Filter models">${options(
      [
        ['', 'All models'],
        ['configured', 'Configured'],
        ['catalog', 'Catalog only'],
        ['passed', 'Last test passed'],
        ['alias', 'Catalog aliases'],
        ['used', 'In use'],
        ['unused', 'Unused'],
        ['disabled', 'Disabled'],
        ['stream', 'Streaming'],
        ['structured', 'Structured output'],
        ['cost', 'Lowest estimate'],
      ],
      picking ? '' : libraryFilter,
    )}</select></div>`;
  }
  const ratesHint =
    'USD per 1M input / output · Example for 1,000 in + 250 out before fees. Bid caps show your limits.';
  function compatible(e: Entry) {
    const output = e.v.hints?.[e.id]?.output;
    return (
      (!output || output === 'text') &&
      e.v.enabled &&
      e.v.configured &&
      e.m?.enabled &&
      (scope === 'assistant_chat' || e.m.structuredOutput)
    );
  }
  function modelList(list: Entry[], picking = false, limit = 40) {
    const selected = pickMode === 'play' ? comparison : steps(current()).map(key);
    return (
      `<p class="ai-note" aria-live="polite">${fmt(list.length)} models · ${ratesHint}</p><div class="ai-list">` +
      (list
        .slice(0, limit)
        .map((e) => {
          const output = e.v.hints?.[e.id]?.output;
          const nonChat = output && output !== 'text';
          const unavailable = !!e.m && (!e.v.enabled || !e.m.enabled || !e.v.configured);
          const issue = selected.includes(e.ref)
            ? 'Selected'
            : nonChat
              ? 'Non-chat model'
              : unavailable
                ? 'Disabled'
                : pickMode === 'route' && e.m && !compatible(e)
                  ? 'Requires structured output'
                  : '';
          const buttons =
            picking && e.m
              ? issue
                ? muted(issue)
                : button('Select', 'choose', e.ref)
              : nonChat && !e.m
                ? muted('Choose a text model')
                : owner()
                  ? actions(
                      e.m && !unavailable && !nonChat ? button('▷  Test', 'test', e.ref) : '',
                      button(e.m ? 'Settings' : 'Configure', 'model', e.ref),
                    )
                  : '';
          return `<div class="ai-entry"><div>${modelInfo(e)}${!picking && e.m ? '<small class="ai-used">' + esc(e.used.length ? 'Used by ' + e.used.join(', ') : 'No saved routes') + '</small>' : ''}</div><div>${price(e)}</div>${buttons}</div>`;
        })
        .join('') || empty('No matching models. Check the filters or configure an exact model ID.')) +
      (list.length > limit ? button('Show more', picking ? 'pick-more' : 'more') : '') +
      '</div>'
    );
  }
  function library() {
    return (
      title(
        'Model Library',
        'Manage shared models. Assign them to features in Model Routing.',
        owner() ? button('+  Add model', 'model', '', 'primary', !engine().providers.length) : '',
      ) +
      (!engine().providers.length
        ? button('Open Providers', 'tab', 3)
        : searchBox(false) +
          '<div id="libraryResults">' +
          modelList(find(librarySearch, libraryProvider, libraryFilter), false, libraryLimit) +
          '</div>')
    );
  }
  const get = (id: string) => document.getElementById(id) as HTMLInputElement;
  let limit = 40;
  function fillPicker() {
    const list = find(get('pickQuery').value, get('pickProvider').value, get('pickFilter').value);
    get('pickResults').innerHTML = modelList(list, true, limit);
  }
  function picker(index: number, mode: 'play' | 'route') {
    pickerIndex = index;
    pickMode = mode;
    limit = 40;
    drawer(
      mode === 'play' ? 'Compare models' : index === 0 ? 'Choose primary model' : 'Choose fallback',
      searchBox(true) + '<div id="pickResults"></div>' + button('Configure a new model', 'model'),
    );
    fillPicker();
    get('pickQuery').focus();
  }
  editor.addEventListener('keydown', (ev) => {
    if (!editor.querySelector('#pickQuery')) return;
    const choices = [...editor.querySelectorAll<HTMLButtonElement>('#pickResults button')];
    if (ev.key === 'Enter' && document.activeElement === get('pickQuery')) {
      ev.preventDefault();
      if (choices[0]?.dataset.action === 'ai-choose') choices[0].click();
      else choices[0]?.focus();
      return;
    }
    if (!['ArrowUp', 'ArrowDown'].includes(ev.key) || document.activeElement instanceof HTMLSelectElement) return;
    ev.preventDefault();
    const i = choices.indexOf(document.activeElement as HTMLButtonElement);
    choices[i + (ev.key === 'ArrowDown' ? 1 : -1)]?.focus();
    if (i === 0 && ev.key === 'ArrowUp') get('pickQuery').focus();
  });
  function resolved() {
    const route = engine().routes[scope] ?? engine().routes.default;
    if (route) return route;
    const env = engine().effective[scope];
    return env?.model && byKey(env.provider + '|' + env.model)
      ? { provider: env.provider, model: env.model }
      : undefined;
  }
  function current(): Route | 'off' | undefined {
    return drafts.get(scope)?.route ?? resolved();
  }
  function steps(r: ReturnType<typeof current>): Target[] {
    return r && r !== 'off' ? [r, ...(r.fallbacks ?? [])] : [];
  }
  // Rebase local drafts only across our own single successful version increment.
  function advanceDrafts(version: number) {
    for (const draft of drafts.values()) if (draft.version === version) draft.version++;
  }
  function changeRoute(route: Route | 'off') {
    drafts.set(scope, { route, version: drafts.get(scope)?.version ?? engine().version });
  }
  function replaceSteps(list: Target[]) {
    const prev = current(),
      r = prev && prev !== 'off' ? prev : {};
    const first = list[0];
    changeRoute({
      ...r,
      provider: first.provider,
      model: first.model,
      fallbacks: list.slice(1).map((t) => ({ ...parse(key(t)), enabled: t.enabled ?? true })),
    });
    draw();
  }
  function move(a: number, b: number) {
    const items = steps(current());
    if (a < 1 || b < 1 || b >= items.length || a >= items.length || !owner()) return;
    items.splice(b, 0, items.splice(a, 1)[0]);
    replaceSteps(items);
  }
  function outputLimit(e: Entry, routeLimit?: number) {
    if (!e.m) return '';
    const catalog = e.v.key === 'inferhub' ? e.v.hints?.[e.id]?.outputLimit : undefined;
    const limit = Math.min(e.m.maxOutputTokens, routeLimit ?? Infinity, catalog ?? Infinity);
    const source = limit === catalog ? 'catalog' : limit === routeLimit ? 'route' : 'Model Library';
    return 'Managed output limit · ' + fmt(limit) + ' tokens · ' + source;
  }
  function timeoutLimit(e: Entry, routeTimeout?: number) {
    if (!e.m) return '';
    const modelTimeout = e.m.timeoutMs;
    const capped = routeTimeout !== undefined && routeTimeout <= modelTimeout;
    return 'Timeout · ' + seconds(capped ? routeTimeout : modelTimeout) + (capped ? ' · route' : ' · Model Library');
  }
  function step(t: Target, i: number, n: number) {
    const route = current();
    const e = byKey(key(t)),
      disabled = t.enabled === false;
    const limits = e?.m && route && route !== 'off'
      ? `<small class="ai-step-limits">
          <span data-output-limit>${outputLimit(e, route.maxOutputTokens)}</span>
          <span data-timeout-limit>${timeoutLimit(e, route.timeoutMs)}</span>
        </small>`
      : '';
    return `<article class="ai-step ${i ? 'backup' : 'primary'} ${disabled ? 'paused' : ''}" data-index="${i}" draggable="${i > 0 && owner()}">
      <span class="ai-order">${i + 1}</span><div class="ai-line"><b>${i ? '⠿　Fallback ' + i : '✧　Primary'}</b>
      ${i && owner() ? actions(button('↑', 'up', i, 'secondary sm', i === 1, 'Move fallback ' + i + ' up'), button('↓', 'down', i, 'secondary sm', i === n - 1, 'Move fallback ' + i + ' down'), button(disabled ? 'Enable' : 'Disable', 'toggle', i), button('Remove', 'remove', i)) : ''}</div>
      <div class="ai-line">${e ? modelInfo(e) : esc(t.model)}${owner() ? actions(button('▷  Test', 'test', key(t), 'secondary sm', !e?.m?.enabled), button('Change', 'pick', i)) : ''}</div>
      ${e ? price(e) : ''}
      ${limits}</article>`;
  }
  const cross = (list: Target[]) =>
    new Set(list.filter((t) => t.enabled !== false).map((t) => t.provider)).size > 1;
  function rules(r: Route) {
    const num = (id: string, label: string, v: number | undefined, min: number, max: number, step = 1) =>
      field(id, label, v, 'number', `min="${min}" max="${max}" step="${step}" placeholder="Automatic"`);
    return `<details class="ai-rules"><summary>Generation & fallback rules</summary><fieldset ${owner() ? '' : 'disabled'}>
      ${pair(num('temperature', 'Temperature', r.temperature, 0, 2, 0.01), num('maxOutputTokens', 'Max output tokens', r.maxOutputTokens, 64, 8192))}
      ${pair(num('timeoutMs', 'Route timeout (ms)', r.timeoutMs, 250, 120000), num('maxAttempts', 'Maximum model attempts', r.maxAttempts, 1, steps(r).length))}
      ${muted('Leave timeout blank to use model limits. A route timeout covers the entire request, including streaming, retries and fallbacks.')}
      <h3>Eligible unbilled refusals</h3>${engine()
        .conditions.map((c) => tick(c, errorLabel(c), !r.conditions || r.conditions.includes(c)))
        .join('')}
      ${muted('No fallback after accepted streams, uncertain charges, timeouts, output or exhausted bid limits. Personal keys stay with their provider.')}</fieldset></details>`;
  }
  function routing() {
    const scopes = [...new Set(['default', 'assistant_chat', ...engine().purposes])],
      route = current(),
      list = steps(route);
    const source = (p: string) =>
      drafts.has(p)
        ? 'Unsaved changes'
        : engine().routes[p] === 'off'
          ? 'Disabled'
          : p === 'default'
            ? engine().purposes.filter((id) => !engine().routes[id]).length + ' inherit'
            : engine().routes[p]
              ? 'Custom route'
              : engine().routes.default
                ? 'Inherits global'
                : 'Deployment';
    const item = (p: string) =>
      `<button type="button" class="ai-feature" aria-pressed="${p === scope}" data-action="ai-scope" data-value="${esc(p)}">${esc(labels[p] ?? p)}${muted(source(p))}</button>`;
    return (
      title(
        'Model Routing',
        'Pick models and set the order JARVIS tries them in.',
        actions(
          button('▷  Simulate route', 'simulate', '', 'secondary', !list.length),
          owner() ? button('Save route', 'save', '', 'primary', !drafts.has(scope)) : '',
        ),
      ) +
      `<div class="ai-grid"><aside class="ai-scopes">${item('default')}<small>FEATURES</small>${scopes.slice(1).map(item).join('')}</aside>
     ${select(
       'aiScope',
       'Feature',
       scopes.map((p) => [p, labels[p] + ' · ' + source(p)]),
       scope,
     )}
     <section class="ai-work"><div class="ai-line"><div><h3>${esc(labels[scope])}</h3>${muted(source(scope))}</div>${owner() ? actions(button('Discard', 'discard', '', 'secondary sm', !drafts.has(scope)), engine().routes[scope] ? button(scope === 'default' ? 'Reset to deployment' : 'Use global', 'inherit') : '', route !== 'off' ? button('Turn off', 'off') : '') : ''}</div>
     <div class="ai-chain">${list.map((t, i) => step(t, i, list.length)).join('') || empty(route === 'off' ? 'This route is disabled.' : 'No primary model configured.')}
     ${owner() && list.length < 10 ? button(list.length ? '+  Add fallback' : 'Choose primary model', 'pick', list.length, 'secondary add-step') : ''}</div>
     ${cross(list) ? notice('Cross-provider route. A fallback may send the same prompt and context to another provider.') : ''}
     ${list.length ? muted(ratesHint) : ''}${route && route !== 'off' ? rules(route) : ''}</section></div>`
    );
  }
  function validateDraft(r: Route | 'off') {
    if (r === 'off') return;
    const list = steps(r);
    if (new Set(list.map(key)).size !== list.length) throw Error('Choose distinct models.');
    for (const t of list) {
      const e = byKey(key(t));
      if (!e || !compatible(e) || (r.maxOutputTokens ?? 0) > e.m!.maxOutputTokens)
        throw Error('Check compatibility and output limits for ' + t.model + '.');
    }
    const invalid = document.querySelector<HTMLInputElement>('.ai-rules input:invalid');
    if (invalid) {
      invalid.closest('details')!.open = true;
      invalid.reportValidity();
      throw Error('Check generation and fallback rules.');
    }
  }
  function simulation() {
    const r = current();
    if (!r || r === 'off') return;
    validateDraft(r);
    const list = steps(r)
      .filter((t) => t.enabled !== false)
      .slice(0, r.maxAttempts);
    const choices = [
      ['ok', 'Responds'],
      ...engine().conditions.map((c) => [c, errorLabel(c)]),
      ['timeout', 'Timeout'],
      ['stream', 'Stream started'],
      ['hold', 'Billing uncertain'],
      ['cap', 'Bid ceiling reached'],
    ];
    drawer(
      'Simulate · ' + labels[scope],
      muted('Free decision preview. No provider requests. Refusals assume zero output and confirmed non-billing.') +
        list
          .map((t, i) =>
            select(
              'step' + i,
              i + 1 + ' · ' + displayProvider(t.provider) + ' / ' + t.model,
              choices,
              i < list.length - 1 ? 'PROVIDER_SATURATED' : 'ok',
            ),
          )
          .join('') +
        '<div id="simulation" aria-live="polite"></div>',
      async (data) => {
        const lines = [];
        for (const [i, t] of list.entries()) {
          const code = String(data.get('step' + i));
          const next = (r.conditions ?? engine().conditions).includes(code) && i + 1 < list.length;
          lines.push(
            esc(t.model) +
              ' · ' +
              esc(choices.find((c) => c[0] === code)?.[1]) +
              (next ? ' → fallback' : ' · stop'),
          );
          if (!next) break;
        }
        get('simulation').innerHTML = lines.join('<br>');
      },
      'Simulate',
    );
  }

  const pricingHelp = {
    standard: 'InferHub sets the price. No bid limits are sent. Charges can exceed the local budget reservation.',
    fixed: 'Send these limits on every request. Lower limits may reduce availability.',
    automatic: 'Start at 5% of each limit. Raise only after an explicit low-bid refusal, never on a capacity error.',
  };

  function modelPricing(i: number, vendor: string, m?: Model) {
    const defaults = engine().inferhubBidDefaults;
    if (vendor !== 'inferhub' || !defaults)
      return pair(
        field(
          i + '-inputMicrosPerMillion',
          'Input price · USD / 1M',
          m ? m.inputMicrosPerMillion / 1e6 : undefined,
          'number',
          'required min="0.000001" max="1000" step="0.000001"',
        ),
        field(
          i + '-outputMicrosPerMillion',
          'Output price · USD / 1M',
          m ? m.outputMicrosPerMillion / 1e6 : undefined,
          'number',
          'required min="0.000001" max="1000" step="0.000001"',
        ),
      );
    const limits = m && !m.providerPricing ? m : defaults;
    const standard = engine().supportsProviderPricing;
    const mode = m ? pricingMode(m) : standard ? 'standard' : 'automatic';
    const attrs = 'required min="0.000001" max="1000" step="0.000001"' + (mode === 'standard' ? ' disabled' : '');
    const choices = Object.entries(pricingLabels).filter(([key]) => key !== 'standard' || standard);
    return (
      '<div class="bids">' +
      select(i + '-pricing', 'InferHub pricing', choices, mode) +
      '<p aria-live="polite">' + pricingHelp[mode] + '</p>' +
      '<div class="bid-limits"' + (mode === 'standard' ? ' hidden' : '') + '>' +
      pair(
        field(i + '-inputMicrosPerMillion', 'Max input · USD / 1M', limits.inputMicrosPerMillion / 1e6, 'number', attrs),
        field(i + '-outputMicrosPerMillion', 'Max output · USD / 1M', limits.outputMicrosPerMillion / 1e6, 'number', attrs),
      ) +
      '</div></div>'
    );
  }

  function attachCatalog(input: HTMLInputElement) {
    const pop = get('modelOptions');
    const preview = get('modelPrice');
    let selected = -1;
    let matches: Entry[] = [];
    const currentVendor = () => vendor(get('modelVendor').value);
    const currentRate = currentVendor().prices[input.value];
    if (input.readOnly && currentRate && currentVendor().key !== 'inferhub') {
      for (const k of ['input', 'output'] as const) {
        const price = get('0-' + k + 'MicrosPerMillion');
        if (!price.value && currentRate[k] > 0) price.value = String(currentRate[k]);
      }
    }
    const closeList = () => {
      pop.hidden = true;
      input.setAttribute('aria-expanded', 'false');
      input.removeAttribute('aria-activedescendant');
    };
    const useProviderPricing = () => get('0-pricing')?.value === 'standard';
    function quote() {
      const v = currentVendor();
      const chosen = byKey(v.key + '|' + input.value.trim());
      const [a, b] = ['input', 'output'].map((k) => Number(get('0-' + k + 'MicrosPerMillion').value));
      const cap = v.key === 'inferhub';
      const calc = a * 1000 + b * 250;
      preview.innerHTML =
        (chosen ? catalogInfo(chosen) + catalogPrice(chosen) : muted('Catalog price unavailable')) +
        (!useProviderPricing() && a > 0 && b > 0
          ? muted((cap ? 'At bid limits ' : 'Estimate ') + usd(calc) + ' for 1,000 in + 250 out · excluding fees')
          : '');
    }
    const choose = (n: number) => {
      const e = matches[n];
      if (!e) return;
      input.value = e.id;
      // Catalog rates can prefill a new configuration but may never raise an InferHub bid.
      const rate = e.v.prices[e.id];
      if (e.v.key !== 'inferhub') {
        get('0-inputMicrosPerMillion').value = rate?.input > 0 ? String(rate.input) : '';
        get('0-outputMicrosPerMillion').value = rate?.output > 0 ? String(rate.output) : '';
      }
      const name = get('0-name');
      if (!name.value || name.value === name.dataset.auto) name.value = name.dataset.auto = e.id.slice(0, 80);
      editor.dataset.dirty = '1';
      closeList();
      input.focus();
      quote();
    };
    const show = () => {
      const v = currentVendor();
      matches = find(input.value, v.key, 'catalog').slice(0, 40);
      selected = -1;
      input.removeAttribute('aria-activedescendant');
      const rates = ['input', 'output'].map((k) => Number(get('0-' + k + 'MicrosPerMillion').value));
      const limit =
        v.key === 'inferhub' && !useProviderPricing() && rates.every((n) => n > 0)
          ? muted('At bid limits ' + usd(rates[0] * 1000 + rates[1] * 250) + ' · 1,000 in + 250 out')
          : '';
      pop.innerHTML =
        matches
          .map(
            (e, n) =>
              `<div role="option" id="suggest-${n}" aria-selected="false" data-n="${n}"><strong>${esc(e.id)}</strong>${catalogInfo(e)}${catalogPrice(e)}${limit}</div>`,
          )
          .join('') ||
        empty(
          v.syncedAt
            ? 'No unconfigured match. Enter a new ID or edit an existing model in Model Library.'
            : 'Refresh models in Providers to see suggestions, or enter an exact ID.',
        );
      pop.hidden = false;
      input.setAttribute('aria-expanded', 'true');
      pop.scrollTop = 0;
    };
    input.setAttribute('role', 'combobox');
    input.setAttribute('aria-autocomplete', 'list');
    input.setAttribute('autocomplete', 'off');
    input.setAttribute('aria-controls', 'modelOptions');
    input.placeholder = 'Search or enter a model ID';
    closeList();
    quote();
    const pricing = editor.querySelector<HTMLElement>('[data-pricing]')!;
    pricing.oninput = quote;
    pricing.onchange = (event) => {
      if (!(event.target instanceof HTMLSelectElement)) return;
      const limits = pricing.querySelector<HTMLElement>('.bid-limits')!;
      limits.hidden = useProviderPricing();
      for (const field of limits.querySelectorAll('input')) field.disabled = limits.hidden;
      pricing.querySelector('p')!.textContent = pricingHelp[event.target.value as PricingMode];
      quote();
    };
    if (input.readOnly) {
      get('syncCatalog')?.remove();
      return;
    }
    input.oninput = () => {
      if (get('0-name').dataset.auto === get('0-name').value) {
        get('0-name').value = '';
        if (currentVendor().key !== 'inferhub')
          for (const k of ['input', 'output']) get('0-' + k + 'MicrosPerMillion').value = '';
      }
      show();
      quote();
    };
    input.onclick = show;
    get('syncCatalog').onclick = async () => {
      const sync = get('syncCatalog'),
        v = currentVendor();
      sync.disabled = true;
      sync.textContent = 'Refreshing…';
      const err = editor.querySelector<HTMLElement>('.error')!;
      err.textContent = '';
      try {
        await api('/admin/ai/providers/' + v.key + '/test', 'POST', {});
        const snapshot = await loadEngine();
        if (snapshot.version !== engine().version)
          throw Error('Settings changed. Close and refresh before saving.');
        if (!sync.isConnected) return;
        loaded = snapshot;
        catalog();
        draw();
        if (v.key === currentVendor().key) {
          input.focus();
          show();
          quote();
        }
      } catch (e) {
        err.textContent = (e as Error).message;
        err.scrollIntoView({ block: 'nearest' });
      } finally {
        sync.disabled = false;
        sync.textContent = 'Refresh models';
      }
    };
    input.onblur = closeList;
    pop.onmousedown = (e) => e.preventDefault();
    pop.onclick = (ev) => {
      const item = (ev.target as HTMLElement).closest<HTMLElement>('[data-n]');
      if (item) choose(Number(item.dataset.n));
    };
    input.onkeydown = (e) => {
      if (e.key === 'Escape' && !pop.hidden) {
        e.preventDefault();
        e.stopPropagation();
        closeList();
        return;
      }
      if (e.key === 'Enter' && !pop.hidden) {
        e.preventDefault();
        choose(Math.max(0, selected));
        return;
      }
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
      e.preventDefault();
      if (pop.hidden) show();
      if (!matches.length) return;
      selected = Math.max(0, Math.min(matches.length - 1, selected + (e.key === 'ArrowDown' ? 1 : -1)));
      for (const el of pop.children) el.setAttribute('aria-selected', String(el.id === 'suggest-' + selected));
      input.setAttribute('aria-activedescendant', 'suggest-' + selected);
      get('suggest-' + selected).scrollIntoView({ block: 'nearest' });
    };
    get('modelVendor').addEventListener('change', () => {
      input.value = '';
      get('0-name').value = '';
      closeList();
      quote();
    });
  }

  function modelForm(i: number, vendor: string, m?: Model) {
    const input = (name: keyof Model, title: string, value: number, min: number, max: number) =>
      field(i + '-' + name, title, value, 'number', `required min="${min}" max="${max}"`);
    return (
      '<fieldset data-model="' +
      i +
      '"><legend>Model</legend>' +
      field('0-name', 'Display name', m?.name, 'text', 'maxlength="80" placeholder="Defaults to the model ID"') +
      (!m ? '<button type="button" class="btn ghost sm ai-sync" id="syncCatalog">Refresh models</button>' : '') +
      '<div class="ai-combo">' +
      field(
        '0-id',
        'Model ID',
        m?.id,
        'text',
        'required maxlength="160" pattern="[a-zA-Z0-9][a-zA-Z0-9._\\/\\-]*"',
      ) +
      '<div id="modelOptions" role="listbox" aria-label="Available models" hidden></div></div><div id="modelPrice"></div>' +
      '<div data-pricing>' +
      modelPricing(i, vendor, m) +
      '</div>' +
      pair(
        input('maxInputTokens', 'Max input tokens', m?.maxInputTokens ?? 8192, 256, 32768),
        input('maxOutputTokens', 'Max output tokens', m?.maxOutputTokens ?? 1024, 64, 8192),
      ) +
      pair(
        field(
          i + '-timeoutMs',
          'Timeout (ms)',
          m?.timeoutMs === defaultModelTimeoutMs ? '' : m?.timeoutMs,
          'number',
          `min="250" max="120000" placeholder="Default · ${seconds(defaultModelTimeoutMs)}" aria-describedby="modelTimeoutHint"`,
        ),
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
      `<small id="modelTimeoutHint">Leave timeout blank for ${seconds(defaultModelTimeoutMs)}, including streaming. A shorter route timeout still applies.</small>` +
      tick(i + '-streaming', 'Streaming chat', m?.streaming ?? (vendor === 'inferhub')) +
      tick(i + '-structuredOutput', 'Structured output', m?.structuredOutput ?? false) +
      tick(i + '-streamUsageOption', 'Request stream usage', m?.streamUsageOption ?? false) +
      tick(i + '-enabled', 'Enabled', m?.enabled ?? true) +
      '</fieldset>'
    );
  }

  function provider(p?: Vendor) {
    const opt = p?.options;
    const custom = p?.key.startsWith('custom-');

    const choices = engine().vendors.filter(
      (v) => p?.key === v || !engine().providers.some((row) => row.key === v),
    );
    if (!p || custom) choices.push(p?.key ?? 'custom');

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
        field('baseUrl', 'Base URL', opt?.baseUrl ?? engine().bases[p?.key ?? choices[0]], 'url', '') +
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
        field('defaultModel', 'Preferred test model', opt?.defaultModel, 'text', 'list="defaults"') +
        '<datalist id="defaults">' +
        (p?.models
          .filter((m) => m.enabled)
          .map((m) => '<option value="' + esc(m.id) + '"></option>')
          .join('') ?? '') +
        '</datalist>' +
        field(
          'key',
          p?.configured ? 'Replace credential (leave blank to keep)' : 'Server credential',
          '',
          'password',
          'autocomplete="new-password" ' + (engine().encryption ? '' : 'disabled'),
        ) +
        tick('enabled', 'Enable provider', p?.enabled ?? false) +
        notice(
          'Use the provider’s published identifiers and supported limits. Test the catalog before routing. Credentials are write-only.',
        ) +
        muted('Manage individual models in Model Library.'),
      async (data) => {
        const vendor = p?.key || String(data.get('vendor'));
        const models = p?.models ?? [];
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

        if (confirm('Save this provider configuration for all accounts?'))
          await saveProvider(key, {
            options: opt,
            name: data.get('name'),
            key: String(data.get('key') || '').trim() || undefined,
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
      base.value = engine().bases[type.value] ?? opt?.baseUrl ?? '';
    };
    type.onchange = update;
    update();
  }
  async function saveProvider(id: string, input: object) {
    const previous = engine().version;
    await api('/admin/ai/providers/' + id, 'PUT', { ...input, version: previous });
    advanceDrafts(previous);
    editor.close();
    notify('Configuration saved');
    await refresh();
  }
  function modelDialog(ref: string) {
    const entry = byKey(ref);
    const filter = editor.querySelector<HTMLSelectElement>('#pickProvider')?.value ?? libraryProvider;
    const p = entry?.v ?? vendor(filter) ?? engine().providers.find((v) => v.enabled) ?? engine().providers[0];
    if (!p) {
      drawer('Add a provider first', button('Open Providers', 'tab', 3));
      return;
    }
    const m = entry?.m;
    const impact = entry?.used ?? [];
    const fromPicker = !!editor.querySelector('#pickQuery');
    const needle = fromPicker ? get('pickQuery').value : librarySearch;

    drawer(
      m ? 'Shared model settings' : 'Add model to Library',
      (impact.length ? notice('Changes affect ' + impact.join(', ') + '.') : '') +
        select(
          'modelVendor',
          'Provider',
          engine().providers.map((v) => [v.key, v.name]),
          p.key,
          !!entry,
        ) +
        modelForm(0, p.key, m),
      async (data) => {
        const vendor = get('modelVendor').value;
        const p = engine().providers.find((v) => v.key === vendor)!;
        const i = '0-';
        const model: Record<string, unknown> = { enabled: data.has(i + 'enabled') };
        for (const name of ['id', 'name', 'outputParameter']) model[name] = data.get(i + name);
        for (const name of ['maxInputTokens', 'maxOutputTokens'])
          model[name] = Number(data.get(i + name));
        const timeout = data.get(i + 'timeoutMs');
        model.timeoutMs = timeout === '' ? defaultModelTimeoutMs : Number(timeout);
        if (!model.name) model.name = String(model.id).slice(0, 80);
        const bidding = vendor === 'inferhub' && !!engine().inferhubBidDefaults;
        if (bidding && data.get(i + 'pricing') === 'standard') {
          model.providerPricing = true;
        } else {
          if (bidding) model.adaptiveBidding = data.get(i + 'pricing') === 'automatic';
          for (const name of ['inputMicrosPerMillion', 'outputMicrosPerMillion']) {
            const rate = Number(data.get(i + name));
            if (!Number.isFinite(rate) || rate <= 0) throw Error('Enter positive input and output prices.');
            model[name] = Math.round(rate * 1e6);
          }
          if (m?.cachedMicrosPerMillion != null) model.cachedMicrosPerMillion = m.cachedMicrosPerMillion;
        }
        for (const name of ['streaming', 'structuredOutput', 'streamUsageOption']) model[name] = data.has(i + name);

        if (!m && p.models.some((row) => row.id === model.id))
          throw Error('This ID already exists. Open its settings in Model Library.');
        if (impact.length && !confirm('Change shared settings for ' + impact.join(', ') + '?')) return;
        await saveProvider(vendor, {
          name: p.name,
          enabled: p.enabled,
          models: [...p.models.filter((row) => row.id !== model.id), model],
        });
        if (fromPicker && document.body.classList.contains('ai')) {
          picker(pickerIndex, pickMode);
          get('pickQuery').value = String(model.id);
          fillPicker();
        }
      },
      m ? 'Save settings' : 'Configure model',
    );
    get('0-id').readOnly = !!entry;
    if (!m) {
      get('0-id').value = entry?.id ?? needle.trim();
      if (entry) get('0-name').value = entry.id.slice(0, 80);
    }
    get('modelVendor').onchange = () => {
      const selected = get('modelVendor').value;
      editor.querySelector('[data-pricing]')!.innerHTML = modelPricing(0, selected);
      editor.querySelector<HTMLInputElement>('[name="0-streaming"]')!.checked = selected === 'inferhub';
    };
    attachCatalog(get('0-id'));
  }

  function providers() {
    return (
      title(
        'Providers',
        'Connect credentials and synchronize model catalogs.',
        owner() ? button('+  Add provider', 'provider', '', 'primary') : '',
      ) +
      (!engine().encryption ? notice('Set the server credential encryption key before adding credentials.') : '') +
      (engine()
        .providers.map((v) => {
          const preferred =
            v.models.find((m) => m.enabled && m.id === v.options.defaultModel) ?? v.models.find((m) => m.enabled);
          const probe = engine()
            .probes.filter((p) => p.provider_key === v.key)
            .sort((a, b) => b.created_at.localeCompare(a.created_at))[0];
          return `<article class="ai-panel"><div class="ai-line"><div><h3>${esc(v.name)}</h3><code>${esc(v.options.baseUrl ?? engine().bases[v.key])}</code></div>
      ${muted((v.enabled ? 'Enabled' : 'Disabled') + ' · ' + (v.configured ? 'Key configured' : 'Missing key'))}</div>
      <div class="ai-line"><div>Catalog ${muted(v.testedAt ? (v.testOk ? 'Connected' : 'Failed') + ' · ' + when(v.testedAt) : 'Not checked')}</div>
      <div>Last successful inference ${muted(when(v.inferenceAt))}</div>
      <div>Catalog sync ${muted(v.syncedAt ? v.catalog.length + ' models · ' + when(v.syncedAt) : 'Never')}</div></div>
      ${probe ? muted('Last model test · ' + probe.model_id + ' · ' + (probe.error_code || probe.status) + ' · ' + when(probe.created_at)) : ''}
      ${actions(button('View models', 'catalog', v.key), owner() ? actions(button('Configure', 'provider', v.key), button('Test connection', 'connect', v.key, 'secondary sm', !v.enabled), button('Refresh models', 'sync', v.key, 'secondary sm', !v.enabled), preferred ? button('Send test prompt', 'test', v.key + '|' + preferred.id, 'secondary sm', !v.enabled) : '', button('Delete', 'retire', v.key, 'ghost sm')) : '')}</article>`;
        })
        .join('') || empty('No providers configured.'))
    );
  }

  const promptField = (value: string) =>
    `<label class="form-label" for="aiPrompt">Prompt</label><textarea id="aiPrompt" name="prompt" required maxlength="2000" rows="4" placeholder="Enter a test prompt">${esc(value)}</textarea>`;
  const costWarning =
    'Real inference may incur charges. Only enter text you can share with the selected providers.';
  function resultCard(r: Result) {
    const u = r.usage;
    const cost =
      u.costKind === 'held'
        ? 'Cost unavailable (budget held)'
        : (u.costKind === 'confirmed' ? 'Reported cost ' : 'Estimated cost ') + usd(u.chargedMicros);
    return `<article class="ai-panel"><strong>${esc(displayProvider(r.model.provider) + ' / ' + r.model.id)}</strong>
      ${muted('Inference verified · ' + r.latency + ' ms · Input ' + (u.inputTokens ?? '—') + ' · Output ' + (u.outputTokens ?? '—') + ' · ' + cost)}
      <pre>${esc(r.text)}</pre>${button('Execution trace', 'trace', r.traceId)}</article>`;
  }
  function infer(id: string, text: string, signal: AbortSignal) {
    const [provider, model] = id.split('|');
    return model
      ? api<Result>('/admin/ai/providers/' + provider + '/prompt', 'POST', { model, prompt: text }, true, signal)
      : api<Result>(
          '/admin/ai/routes/' + provider + '/prompt',
          'POST',
          { prompt: text, version: engine().version },
          true,
          signal,
        );
  }
  function testFailure(e: unknown, name = '') {
    const traceId = e instanceof Error && 'traceId' in e ? e.traceId : undefined;
    const message = e instanceof Error ? e.message : 'Test interrupted. Check Request Logs before retrying.';
    return `<div class="ai-failure" role="alert"><strong>${esc(name)}Test failed</strong>
      <p>${esc(message)}</p>${typeof traceId === 'string' ? button('Execution trace', 'trace', traceId) : ''}</div>`;
  }
  function probeInfo(e: Entry) {
    if (!e.m || e.v.key !== 'inferhub') return modelInfo(e);
    const mode = pricingMode(e.m);
    return (
      '<div class="probe-info">' +
      modelInfo(e) +
      muted(pricingLabels[mode] + (e.m.streaming ? ' · Streaming' : ' · Non-streaming')) +
      (mode === 'standard' ? muted('InferHub sets the price. This request has no bid cap.') : '') +
      '</div>'
    );
  }
  function test(id: string) {
    drawer(
      'Test model',
      '<div id="probeModel">' +
        probeInfo(byKey(id)!) +
        '</div>' +
        promptField('') +
        muted(costWarning) +
        '<div id="reply" aria-live="polite"></div>',
      async (data) => {
        if (running) return;
        const control = (running = new AbortController());
        const reply = get('reply');
        reply.innerHTML = button('Cancel request', 'abort');
        try {
          const response = await infer(id, String(data.get('prompt')), control.signal);
          reply.innerHTML = resultCard(response);
          reply.scrollIntoView({ block: 'nearest' });
        } catch (e) {
          reply.innerHTML = control.signal.aborted ? notice('Stopped. Usage may still count.') : testFailure(e);
          reply.scrollIntoView({ block: 'nearest' });
        } finally {
          if (running === control) {
            running = undefined;
            await refresh();
            const model = byKey(id);
            if (reply.isConnected && model) get('probeModel').innerHTML = probeInfo(model);
          }
        }
      },
      'Send prompt',
    );
  }
  function playground() {
    const routes = ['default', ...engine().purposes].filter((id) =>
      id === 'default'
        ? engine().routes.default && engine().routes.default !== 'off'
        : engine().effective[id]?.available,
    );
    const cfg = engine().routes[testRoute] ?? engine().routes.default;
    const path = steps(cfg)
      .filter((t) => t.enabled !== false)
      .slice(0, cfg && cfg !== 'off' ? cfg.maxAttempts : undefined);
    return (
      title(
        'Playground',
        'Compare up to four models sequentially or run a saved route.',
        button('Model Routing', 'tab', 1),
      ) +
      (owner()
        ? `<div class="ai-panel">${select('testRoute', 'Run mode', [['', 'Compare models'], ...routes.map((id) => [id, 'Saved route · ' + labels[id]])], testRoute)}
    ${
      testRoute
        ? muted(path.map((t) => displayProvider(t.provider) + ' / ' + t.model).join(' → ') || 'Deployment route') +
          (cross(path) ? notice('Fallback may send your prompt to another provider.') : '')
        : comparison
            .map(
              (id, i) =>
                `<div class="ai-line">${byKey(id) ? probeInfo(byKey(id)!) : esc(id)}${button('Remove', 'uncompare', i)}</div>`,
            )
            .join('') + (comparison.length < 4 ? button('+ Select model', 'compare') : '')
    }
    ${promptField(prompt)}${muted(costWarning)}
    ${actions(button(testRoute ? 'Run saved route' : 'Run comparison', 'run', '', 'primary', !testRoute && !comparison.length), button('Clear results', 'clear'))}</div>
    <div id="results" aria-live="polite">${results}</div>`
        : loaded?.migrationRequired
          ? ''
          : notice('Only the workspace owner can run paid tests.'))
    );
  }
  async function run() {
    if (running) return;
    if (!prompt.trim()) throw Error('Enter a prompt first.');
    if (
      !testRoute &&
      comparison.length > 1 &&
      !confirm('Send this prompt separately to ' + comparison.length + ' models? Each request may incur a charge.')
    )
      return;
    const controller = (running = new AbortController());
    const output = get('results');
    results = '';
    const panel = document.querySelector<HTMLElement>('.ai-panel')!;
    panel.inert = true;
    try {
      for (const id of testRoute ? [testRoute] : comparison) {
        if (controller.signal.aborted) break;
        output.innerHTML =
          results +
          '<div class="ai-line">Running ' +
          esc(id.replace('|', ' / ')) +
          '…' +
          button('Cancel request', 'abort') +
          '</div>';
        try {
          const r = await infer(id, prompt, controller.signal);
          if (running === controller) results += resultCard(r);
        } catch (e) {
          if (running === controller)
            results += controller.signal.aborted
              ? notice('Stopped. Usage may still count.')
              : testFailure(e, id.replace('|', ' / ') + ' · ');
        }
      }
    } finally {
      panel.inert = false;
      if (running === controller) {
        running = undefined;
        output.innerHTML = results;
        await refresh();
      }
    }
  }

  const params = (pos: number, snapshot = filters) => {
    const query = new URLSearchParams({ ...snapshot, offset: String(pos) });
    if (!snapshot.from) query.delete('from');
    if (!snapshot.to) query.delete('to');
    return query.toString();
  };
  function searchForm(usage: boolean) {
    const providers = engine().providers.map((v) => [v.key, v.name]);
    return `<form id="aiFilters"><div class="ai-query">
      ${field('q', 'Search logs', filters.q, 'search', 'maxlength="160" placeholder="Search request, provider, model or status"')}
      ${select('status', 'Attempt status', [['', 'All statuses'], ...['completed', 'failed', 'reserved', 'timed_out', 'cancelled', 'unknown'].map((s) => [s, s])], filters.status)}
      ${actions('<button type="submit" class="btn primary">Apply</button>', button('Reset', 'reset-filters'))}</div>
      <details class="ai-range" ${usage ? 'open' : ''}><summary>${usage ? 'Date range and grouping' : 'More filters'} · ${esc(filters.from || 'Start')} – ${esc(filters.to || 'Today')}</summary><div class="ai-filters">

      ${field('from', 'From (UTC)', filters.from, 'date', '')}${field('to', 'Through (UTC)', filters.to, 'date', '')}
      ${select('provider', 'Provider', [['', 'All providers'], ...providers], filters.provider)}
      ${field('model', 'Model ID', filters.model, 'search', 'list="modelIDs" maxlength="160"')}
      <datalist id="modelIDs">${entries
        .filter((e) => e.m)
        .map((e) => `<option value="${esc(e.id)}"></option>`)
        .join('')}</datalist>
      ${select('purpose', 'Feature', [['', 'All features'], ...['default', ...engine().purposes, 'provider_probe'].map((p) => [p, labels[p]])], filters.purpose)}
      ${
        usage
          ? select(
              'group',
              'Group by',
              ['model', 'provider', 'feature', 'date'].map((s) => [s, s]),
              filters.group,
            )
          : ''
      }
      </div></details></form>`;
  }
  function groups(rows: Log[]) {
    const map = new Map<string, Log[]>();
    for (const r of rows) {
      if (!map.has(r.trace)) map.set(r.trace, []);
      map.get(r.trace)!.push(r);
    }
    return [...map.values()];
  }
  const billing = (l: Log) =>
    l.cost_kind === 'none'
      ? 'No debit recorded'
      : l.cost_kind === 'held'
        ? 'Budget held'
        : l.cost_kind === 'reserved'
          ? 'Reserved'
          : (l.cost_kind === 'confirmed' ? 'Reported ' : 'Estimated ') + usd(l.cost);
  function exchangeInfo(x: Log['exchanges'][number]) {
    const bid = x.bid
      ? ' · Bid ' + usd(x.bid.inputMicrosPerMillion) + ' / ' + usd(x.bid.outputMicrosPerMillion)
      : '';
    const hint =
      x.hint ?? (x.status === 422 ? 'Provider rejected this request. The original log has no field details.' : '');
    return (
      muted((x.status ?? '—') + ' · ' + x.decision + ' · ' + x.latency + ' ms to headers' + bid) +
      (x.pricing ? muted(pricingLabels[x.pricing] + (x.stream ? ' · Streaming' : ' · Non-streaming')) : '') +
      (x.settings ? muted('Sent ' + x.settings) : '') +
      (x.finish ? muted('Finish reason · ' + x.finish) : '') +
      (hint ? '<p class="ai-warn">' + esc(hint) + '</p>' : '')
    );
  }
  async function openTrace(id: string) {
    const path = location.pathname;
    const rows = await api<Log[]>('/admin/ai/requests?trace=' + encodeURIComponent(id));
    if (location.pathname !== path) return;
    const details = rows.length ? trace(rows) : empty('Trace unavailable.');
    const inline = editor.querySelector<HTMLElement>('#reply [data-action="ai-trace"]');
    if (inline?.dataset.value === id) {
      const message = inline.parentElement?.querySelector('p')?.textContent;
      const repeats = message && rows.some((row) => row.exchanges.some((x) => x.hint === message));
      if (repeats) inline.parentElement?.classList.add('has-trace-hint');
      inline.outerHTML = '<details open><summary>Execution trace</summary>' + details + '</details>';
      editor.querySelector('#reply summary')?.scrollIntoView({ block: 'start' });
    } else {
      drawer('Execution trace', details);
    }
  }
  function trace(rows: Log[]) {
    const last = rows.at(-1)!;
    return `<div class="ai-trace">
      ${rows
        .map(
          (l) => `<section class="ai-panel">
        <strong>${l.attempt}. ${esc(displayProvider(l.provider_key))} / ${esc(l.model_id)}</strong>
        ${l.fallback_reason ? muted('Fallback after ' + l.fallback_reason) : ''}
        ${muted(when(l.created_at) + ' · ' + (l.latency ?? '—') + ' ms · ' + l.status + ' ' + (l.error_code ?? ''))}
        ${muted('Input ' + (l.input_tokens ?? '—') + ' · Output ' + (l.output_tokens ?? '—') + ' · ' + billing(l))}
        ${l.exchanges.map(exchangeInfo).join('')}
        ${l.cost_kind === 'held' ? muted('JARVIS reserved this budget. Check provider billing before retrying. No final cost was confirmed.') : ''}
        ${rows.length > 1 ? muted('Attempt ID ' + l.request_id) : ''}</section>`,
        )
        .join('')}
      ${muted(last.status === 'completed' ? 'Responded · ' + displayProvider(last.provider_key) + ' / ' + last.model_id : 'No completed response')}
      ${muted('Request ' + rows[0].request_id)}
      ${muted('Trace ' + last.trace + ' · ' + last.access_mode)}</div>`;
  }
  const displayProvider = (id: string) => loaded?.providers.find((v) => v.key === id)?.name ?? id;
  const attemptCount = (count: number) => count + (count === 1 ? ' attempt' : ' attempts');
  function logTable(rows: Log[][]) {
    return table(
      ['Feature / UTC', 'Last attempt', 'Status', 'Billing', 'Trace'],
      rows.map((group) => {
        const first = group[0],
          l = group.at(-1)!;
        return [
          subtitle(labels[first.probe_route || first.purpose] ?? first.purpose, when(first.created_at)) +
            muted(first.request_id),
          subtitle(l.model_id, displayProvider(l.provider_key) + ' · ' + attemptCount(group.length)),
          `<div class="wraptext">${esc(l.status)}${l.error_code ? muted(errorLabel(l.error_code)) : ''}</div>`,
          esc(billing(l)),
          button('Trace', 'trace', l.trace),
        ];
      }),
    );
  }
  async function exportLogs() {
    const snapshot = { ...filters };
    const records = [
      [
        'Request ID',
        'Trace',
        'Attempt ID',
        'Feature',
        'Test route',
        'Attempt',
        'Fallback reason',
        'Provider',
        'Model',
        'Final response',
        'Status',
        'Error',
        'Latency ms',
        'Input',
        'Output',
        'Reported USD',
        'Estimated USD',
        'Billing',
        'Pricing',
        'Access',
        'UTC',
      ],
    ];
    for (let pos = 0; ; pos += 25) {
      const batch = groups(await api<Log[]>('/admin/ai/requests?' + params(pos, snapshot)));
      for (const group of batch.slice(0, 25)) {
        const last = group.at(-1)!;
        for (const r of group)
          records.push([
            group[0].request_id,
            r.trace,
            r.request_id,
            r.purpose,
            r.probe_route ?? '',
            String(r.attempt),
            r.fallback_reason ?? '',
            r.provider_key,
            r.model_id,
            last.status === 'completed' ? last.provider_key + '/' + last.model_id : '',
            r.status,
            r.error_code ?? '',
            String(r.latency ?? ''),
            String(r.input_tokens ?? ''),
            String(r.output_tokens ?? ''),
            r.cost_kind === 'confirmed' ? usd(r.cost) : '',
            r.cost_kind === 'estimated' ? usd(r.cost) : '',
            r.cost_kind,
            r.exchanges?.[0]?.pricing ?? '',
            r.access_mode,
            r.created_at,
          ]);
      }
      if (batch.length <= 25) break;
      if (!active()) return;
    }
    const csv = records
      .map((row) => row.map((v) => '"' + v.replace(/^[=+@-]/, "'$&").replaceAll('"', '""') + '"').join(','))
      .join('\r\n');
    const a = document.createElement('a');
    a.download = 'jarvis-requests.csv';
    a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }
  type Cost = {
    label: string;
    attempts: string;
    access_mode: string;
    requests: string;
    completed: string;
    inputs: string | null;
    outputs: string | null;
    reported: string | null;
    estimated: string | null;
    held: string | null;
    pending?: string | null;
    missing: string;
  };
  async function monitoring(request: number) {
    if (section === 6) {
      const costs = await api<Cost[]>('/admin/ai/costs?' + params(0));
      return (
        title(
          'Usage & Costs',
          'USD · Held and pending amounts reserve budget in JARVIS. Only reported charges are confirmed by providers.',
        ) +
        searchForm(true) +
        muted(
          'Requests are distinct within each group. Token sums exclude missing counts. Tests and personal keys are identified separately in the logs.',
        ) +
        table(
          [
            'Group / Access',
            'Requests',
            'Completed / Attempts',
            'In / Out',
            'Missing counts',
            'Reported',
            'Estimated',
            'Held / Pending',
          ],
          costs.map((c) => [
            subtitle(filters.group === 'feature' ? (labels[c.label] ?? c.label) : c.label, c.access_mode),
            fmt(c.requests),
            fmt(c.completed) + ' / ' + fmt(c.attempts),
            (c.inputs ?? '—') + ' / ' + (c.outputs ?? '—'),
            fmt(c.missing),
            usd(c.reported),
            usd(c.estimated),
            c.pending === undefined ? usd(c.held) : subtitle('Held ' + usd(c.held), 'Pending ' + usd(c.pending)),
          ]),
        )
      );
    }
    if (section === 5) {
      const batch = await api<Log[]>('/admin/ai/requests?' + params(offset));
      if (request !== revision) return '';
      logs = batch;
      const grouped = groups(logs);
      return (
        title(
          'Request Logs',
          'Open a trace to inspect all attempts for a matching request.',
          button('Export CSV', 'csv', '', 'secondary', !logs.length),
        ) +
        searchForm(false) +
        (grouped.length
          ? grouped
              .slice(0, 25)
              .map((group) => {
                const first = group[0],
                  last = group.at(-1)!;
                return `<details class="ai-panel ai-log"><summary>${esc(labels[first.probe_route || first.purpose] ?? first.purpose)} · <span class="${last.status === 'completed' ? 'ai-good' : 'ai-warn'}">${esc(last.status)}</span>
          ${muted(when(first.created_at) + ' · ' + attemptCount(group.length) + ' · ' + billing(last))}
          ${muted(displayProvider(last.provider_key) + ' / ' + last.model_id + ' ' + (last.error_code || ''))}</summary>${trace(group)}</details>`;
              })
              .join('')
          : empty('No requests match these filters.')) +
        actions(
          button('Previous', 'prev', '', 'secondary sm', !offset),
          muted('Page ' + (offset / 25 + 1)),
          button('Next', 'next', '', 'secondary sm', grouped.length < 26),
        )
      );
    }
    const recent = await api<Log[]>('/admin/ai/requests').catch(() => null);
    if (request !== revision) return '';
    const stats = [
      ['Enabled providers', engine().providers.filter((v) => v.enabled).length],
      ['Configured models', entries.filter((e) => e.m).length],
      ['Routed features', Object.values(engine().effective).filter((v) => v.available).length],
      ['Custom routes', engine().purposes.filter((p) => engine().routes[p] && engine().routes[p] !== 'off').length],
    ];
    return (
      title(
        'Overview',
        'Routing, providers and recent inference activity.',
        button('Model Routing', 'tab', 1, 'primary'),
      ) +
      `<div class="ai-stats">${stats.map(([label, value]) => `<div>${muted(String(label))}<strong>${value}</strong></div>`).join('')}</div>` +
      (!engine().providers.length
        ? notice('Connect a provider, configure a model and assign it to a route.') +
          button('Open Providers', 'tab', 3)
        : '') +
      `<div class="ai-line"><h3>Recent requests</h3>${button('View logs', 'tab', 5)}</div>` +
      (recent
        ? logTable(groups(recent).slice(0, 6))
        : '<div class="load-error" role="alert"><p>Recent requests couldn’t load.</p>' +
          btn('Reload activity', 'refresh') +
          '</div>')
    );
  }

  const root = document.getElementById('app')!;
  const active = () => document.body.classList.contains('ai');
  function draw() {
    const el = document.querySelector<HTMLElement>('.ai-page');
    if (!el) return;
    el.innerHTML =
      section === 1 ? routing() : section === 2 ? library() : section === 3 ? providers() : playground();
  }
  async function render(index: number) {
    const request = ++revision;
    if (section !== index) offset = 0;
    section = index;
    const current = await loadEngine();
    if (!active() || request !== revision) return '';
    loaded = current;
    catalog();
    comparison = comparison.filter((id) => byKey(id)?.m?.enabled && byKey(id)?.v.enabled);
    if (
      testRoute &&
      !(testRoute === 'default'
        ? engine().routes.default && engine().routes.default !== 'off'
        : engine().effective[testRoute]?.available)
    )
      testRoute = '';
    const body =
      section === 1
        ? routing()
        : section === 2
          ? library()
          : section === 3
            ? providers()
            : section === 4
              ? playground()
              : await monitoring(request);
    const warning = current.migrationRequired
      ? `<div class="upgrade" role="status"><div><strong>AI Engine is read-only</strong>
         <p>Apply database migration 18 (202612240018_ai_routing.cjs) to enable editing and inference tests.</p></div>
         ${btn('Check again', 'refresh')}</div>`
      : '';
    return `<h1 class="ai-name">AI Engine</h1>${warning}<div class="ai-page">${body}</div>`;
  }
  function canSwitch() {
    if (running) {
      notify('Stop the test before switching pages.');
      return false;
    }
    return !editor.open || close();
  }
  async function action(name: string, value: string) {
    const i = Number(value);
    if (name === 'tab') return tab(i);
    if (!loaded) return;
    const list = steps(current());
    switch (name) {
      case 'scope':
        scope = value;
        draw();
        break;
      case 'discard':
        drafts.delete(scope);
        draw();
        break;
      case 'off':
        changeRoute('off');
        draw();
        break;
      case 'pick':
        return picker(i, 'route');
      case 'compare':
        return picker(-1, 'play');
      case 'uncompare':
        comparison.splice(i, 1);
        draw();
        break;
      case 'clear':
        results = '';
        draw();
        break;
      case 'choose':
        editor.close();
        if (pickMode === 'play') {
          if (comparison.length < 4) comparison.push(value);
          draw();
          return;
        }
        list[pickerIndex] = { ...parse(value), enabled: list[pickerIndex]?.enabled ?? true };
        return replaceSteps(list);
      case 'up':
        return move(i, i - 1);
      case 'down':
        return move(i, i + 1);
      case 'toggle':
        list[i] = { ...list[i], enabled: list[i].enabled === false };
        return replaceSteps(list);
      case 'remove':
        list.splice(i, 1);
        return replaceSteps(list);
      case 'inherit':
      case 'save': {
        const id = scope,
          d = drafts.get(id),
          r = name === 'inherit' ? ('inherit' as const) : d!.route;
        if (r !== 'inherit') validateDraft(r);
        const warning =
          r === 'inherit'
            ? 'Remove this override and discard its draft?'
            : r === 'off'
              ? 'Disable this route?'
              : cross(steps(r))
                ? 'Prompts and context may be shared with another provider. Save this route?'
                : 'Save changes to ' + labels[id] + '?';
        if (!confirm(warning)) return;
        await api('/admin/ai/routes/' + id, 'PUT', { route: r, version: d?.version ?? engine().version });
        advanceDrafts(d?.version ?? engine().version);
        if (drafts.get(id) === d) drafts.delete(id);
        notify('Routing updated');
        await refresh();
        return;
      }
      case 'simulate':
        return simulation();
      case 'provider':
        return provider(vendor(value));
      case 'model':
        return modelDialog(value);
      case 'retire':
        if (confirm('Delete this provider and its credential? Historical charges will remain.')) {
          await api('/admin/ai/providers/' + value, 'DELETE', {});
          await refresh();
        }
        return;
      case 'connect':
      case 'sync': {
        const request = revision;
        try {
          const r = await api<{ ids: string[]; missing: string[] }>(
            '/admin/ai/providers/' + value + '/test',
            'POST',
            {},
          );
          if (!active() || revision !== request) return;
          if (name === 'sync') {
            libraryProvider = value;
            libraryFilter = '';
            librarySearch = '';
            await tab(2);
          } else await refresh();
          notify('Catalog connected · ' + r.ids.length + ' models · ' + r.missing.length + ' missing');
        } catch (error) {
          if (active() && request === revision) await refresh();
          throw error;
        }
        break;
      }
      case 'catalog':
        libraryProvider = value;
        libraryFilter = '';
        librarySearch = '';
        return tab(2);
      case 'more':
        libraryLimit += 40;
        draw();
        break;
      case 'pick-more':
        limit += 40;
        fillPicker();
        break;
      case 'test':
        return test(value);
      case 'run':
        return run();
      case 'abort':
        running?.abort();
        break;
      case 'prev':
      case 'next':
        offset += name === 'prev' ? -25 : 25;
        return refresh();
      case 'reset-filters':
        filters = initialFilters();
        offset = 0;
        return refresh();
      case 'trace':
        return openTrace(value);
      case 'csv':
        return exportLogs();
    }
  }
  root.addEventListener('input', (ev) => {
    if (!active()) return;
    const el = ev.target as HTMLInputElement;
    if (el.id === 'aiPrompt') prompt = el.value;
    if (el.id === 'aiScope') {
      scope = el.value;
      draw();
    }
    if (el.id === 'testRoute') {
      testRoute = el.value;
      results = '';
      draw();
    }
    if (el.id.startsWith('library')) {
      librarySearch = get('libraryQuery').value;
      libraryProvider = get('libraryProvider').value;
      libraryFilter = get('libraryFilter').value;
      libraryLimit = 40;
      get('libraryResults').innerHTML = modelList(find(librarySearch, libraryProvider, libraryFilter));
    }
    if (el.closest('.ai-rules')) {
      const r = current();
      if (!r || r === 'off') return;
      const num = (name: string) => (get(name).value ? Number(get(name).value) : undefined);
      changeRoute({
        ...r,
        temperature: num('temperature'),
        maxAttempts: num('maxAttempts'),
        timeoutMs: num('timeoutMs'),
        maxOutputTokens: num('maxOutputTokens'),
        conditions: [...root.querySelectorAll<HTMLInputElement>('.ai-rules input:checked')].map((x) => x.name),
      });
      if (el.id === 'timeoutMs' || el.id === 'maxOutputTokens') {
        const targets = steps(r);
        root.querySelectorAll<HTMLElement>('.ai-step').forEach((card, i) => {
          const entry = byKey(key(targets[i]));
          if (!entry) return;
          const timeout = el.id === 'timeoutMs';
          const line = card.querySelector(timeout ? '[data-timeout-limit]' : '[data-output-limit]');
          if (!line) return;
          if (timeout) line.textContent = el.validity.valid ? timeoutLimit(entry, num('timeoutMs')) : 'Check timeout';
          else line.textContent = el.validity.valid ? outputLimit(entry, num('maxOutputTokens')) : 'Check output limit';
        });
      }
      root.querySelector<HTMLButtonElement>('[data-action="ai-save"]')!.disabled = false;
      root.querySelector<HTMLButtonElement>('[data-action="ai-discard"]')!.disabled = false;
      for (const el of root.querySelectorAll('.ai-feature[aria-pressed=true] small,.ai-work>.ai-line small'))
        el.textContent = 'Unsaved changes';
    }
  });
  root.addEventListener('submit', (e) => {
    const form = e.target as HTMLFormElement;
    if (form.id !== 'aiFilters') return;
    e.preventDefault();
    if (!form.reportValidity()) return;
    const values = Object.fromEntries(new FormData(form)) as Record<string, string>;
    if (values.from && values.to && values.from > values.to) {
      notify('Choose an ordered date range.');
      return;
    }
    filters = { ...filters, ...values };
    offset = 0;
    void refresh();
  });
  root.addEventListener('dragstart', (e) => {
    const el = (e.target as Element).closest<HTMLElement>('[draggable=true][data-index]');
    if (el) {
      drag = Number(el.dataset.index);
      e.dataTransfer?.setData('text/plain', String(drag));
    }
  });
  root.addEventListener('dragover', (e) => {
    if (drag > 0) e.preventDefault();
  });
  root.addEventListener('dragend', () => {
    drag = -1;
  });
  root.addEventListener('drop', (e) => {
    if (drag < 1) return;
    e.preventDefault();
    const target = (e.target as Element).closest<HTMLElement>('[data-index]');
    if (target) move(drag, Number(target.dataset.index));
    drag = -1;
  });
  editor.addEventListener('input', () => {
    if (!active()) return;
    if (editor.querySelector('#pickQuery')) {
      limit = 40;
      fillPicker();
    } else if (editor.querySelector('fieldset,#vendor')) editor.dataset.dirty = '1';
  });
  const dirty = () => drafts.size || (editor.open && editor.dataset.dirty) || running || prompt.trim();
  const close = () =>
    running
      ? confirm('Stop the current test? Usage may still count.')
      : !editor.dataset.dirty || confirm('Discard unsaved edits?');
  editor.addEventListener('cancel', (e) => {
    if (active() && !close()) e.preventDefault();
  });
  editor.addEventListener('close', () => {
    if (!editor.open && section !== 4) running?.abort();
  });
  window.addEventListener('beforeunload', (ev) => {
    if (active() && dirty()) {
      ev.preventDefault();
      ev.returnValue = true;
    }
  });
  return {
    render,
    openTrace,
    canSwitch,
    action,
    close,
    leave: () => !dirty() || confirm('Leave AI Engine? Unsaved changes and active tests will be lost.'),
    reset() {
      ++revision;
      loaded = undefined;
      running?.abort();
      running = undefined;
      section = 0;
      scope = 'assistant_chat';
      drafts.clear();
      comparison = [];
      results = prompt = testRoute = librarySearch = libraryProvider = libraryFilter = '';
      filters = initialFilters();
      entries = [];
      logs = [];
      offset = 0;
    },
  };
}
