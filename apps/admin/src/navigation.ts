import { brand, esc } from './ui.js';

const paths = {
  overview: 'M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z',
  routing: 'M7 5v14M7 14c0-6 10 0 10-8 M4 2h6v5H4z M4 17h6v5H4z M14 2h6v5h-6z',
  library: 'M2 7l10-5 10 5-10 5z M2 12l10 5 10-5 M2 17l10 5 10-5',
  plug: 'M4 20l5-5 M6 12l6 6 6-6-6-6z M13 7l4-4 M17 11l4-4',
  playground: 'M5 3h5 M7 3v9l-5 8h18l-6-8V3h2 M5 15h10',
  logs: 'M5 2h14v20H5z M8 7h8 M8 12h8 M8 17h5',
  costs: 'M4 20v-7 M10 20V5 M16 20V9 M22 20V2',
  pulse: 'M2 12h5l3-9 4 18 3-9h5',
  users: 'M13 8a4 4 0 1 1-8 0 4 4 0 0 1 8 0zM2 20v-2c0-5 14-5 14 0v2M16 4a4 4 0 0 1 0 8m2 3q4 0 4 5',
  topics: 'M4 5a15 15 0 0 1 15 15M4 11a9 9 0 0 1 9 9M6 19a1 1 0 1 1-2 0 1 1 0 0 1 2 0',
  jobs: 'M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0z M12 6v6l4 2',
  usage: 'M20 14a8 8 0 1 1-10-10v10z M14 2v8h8a8 8 0 0 0-8-8z',
  apps: 'M9 15l6-6M8 10l-3 3a4 4 0 0 0 6 6l3-3M16 14l3-3a4 4 0 0 0-6-6l-3 3',
  settings: 'M3 6h9m4 0h5M3 12h4m4 0h10M3 18h10m4 0h4M12 4h4v4h-4zM7 10h4v4H7zM13 16h4v4h-4z',
  audit: 'M6 4h14v17H4V4h2M9 2h6v4H9zM8 13l3 3 5-6',
  exit: 'M10 3H4v18h6M9 12h12m-5-5 5 5-5 5',
  chevron: 'M7 10l5 5 5-5',
  menu: 'M3 6h18M3 12h18M3 18h18',
};
function icon(name: keyof typeof paths) {
  return `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linejoin="round" stroke-linecap="round" stroke-width="1.65" aria-hidden="true"><path d="${paths[name]}"/></svg>`;
}

export const engineLinks = [
  ['/', 'Overview', 'overview'],
  ['/model-routing', 'Model Routing', 'routing'],
  ['/model-library', 'Model Library', 'library'],
  ['/providers', 'Providers', 'plug'],
  ['/playground', 'Playground', 'playground'],
  ['/request-logs', 'Request Logs', 'logs'],
  ['/usage-costs', 'Usage & Costs', 'costs'],
] as const;
const workspaceLinks = [
  ['/overview', 'Service overview', 'pulse'],
  ['/users', 'Users', 'users'],
  ['/topics', 'Topics & Sources', 'topics'],
  ['/jobs', 'Background Jobs', 'jobs'],
  ['/usage', 'Usage', 'usage'],
  ['/integrations', 'Integrations', 'apps'],
  ['/system', 'System Settings', 'settings'],
  ['/audit', 'Audit Logs', 'audit'],
] as const;
const links = [...engineLinks, ...workspaceLinks];
export function resolvePath(pathname: string, hash = '') {
  const path = pathname.replace(/\/$/, '');
  const bookmark = '/' + hash.slice(1);
  if (bookmark === '/ai') return '/';
  return links.find(([url]) => url === bookmark && !!hash)?.[0] ?? links.find(([url]) => url === path)?.[0] ?? '/';
}

export function renderShell(root: HTMLElement, current: string, name: string, role: string) {
  const title = links.find(([path]) => path === current)![1];
  const group = engineLinks.some(([path]) => path === current) ? 'AI Engine' : 'Workspace';
  const link = ([path, label, symbol]: (typeof links)[number]) =>
    `<a data-nav class="nav-link${path === current ? ' active' : ''}" href="${path}" ${path === current ? 'aria-current="page"' : ''}>${icon(symbol)}${esc(label)}</a>`;
  const scroll = root.querySelector('#navigation')?.scrollTop ?? 0;
  document.title = title + ' · ' + group + ' · JARVIS';
  root.innerHTML = `<div class="layout">
    <aside class="sidebar">
      ${brand}
      <nav id="navigation" aria-label="Management">
        <div class="nav-label">AI Engine</div>
        ${engineLinks.map(link).join('')}
        <div class="nav-label">Workspace</div>
        ${workspaceLinks.map(link).join('')}
      </nav>
      <div class="account">
        <button id="accountButton" type="button" aria-expanded="false" aria-controls="accountMenu">
          <span class="avatar" aria-hidden="true">${esc(name.slice(0, 2).toUpperCase())}</span>
          <span class="identity"><strong>${esc(name)}</strong><span>${esc(role)}</span></span>
          ${icon('chevron')}
        </button>
        <div id="accountMenu" hidden>
          <a href="/system" data-nav>${icon('settings')}System Settings</a>
          <button type="button" data-action="logout">${icon('exit')}Sign out</button>
        </div>
      </div>
    </aside>
    <div class="body">
      <header class="topbar">
        <button id="openNav" type="button" aria-label="Navigation" aria-controls="navigation" aria-expanded="false">${icon('menu')}</button>
        ${brand}
        <div class="crumb">${group} <span> / </span> <b>${esc(title)}</b></div>
        <div class="today">${esc(new Date().toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' }))}</div>
      </header>
      <main class="main" id="main"></main>
    </div></div>`;
  const nav = root.querySelector<HTMLElement>('#navigation')!;
  const active = nav.querySelector<HTMLElement>('[aria-current]')!;
  const account = root.querySelector<HTMLButtonElement>('#accountButton')!;
  const menu = root.querySelector<HTMLElement>('#accountMenu')!;
  const toggle = root.querySelector<HTMLButtonElement>('#openNav')!;
  nav.scrollTop = scroll;
  active.scrollIntoView({ block: 'nearest' });

  function showAccount(show: boolean) {
    menu.hidden = !show;
    account.setAttribute('aria-expanded', String(show));
  }
  function showNavigation(show: boolean) {
    nav.classList.toggle('expanded', show);
    toggle.setAttribute('aria-expanded', String(show));
    if (show) active.focus();
  }
  toggle.onclick = () => showNavigation(!nav.classList.contains('expanded'));
  account.onclick = () => showAccount(!!menu.hidden);
  const dismiss = (event: Event) => {
    const target = event.target as Element;
    if (!target.closest('.account')) showAccount(false);
    if (!target.closest('#navigation, #openNav')) showNavigation(false);
  };
  const layout = root.querySelector<HTMLElement>('.layout')!;
  layout.addEventListener('focusin', dismiss);
  layout.addEventListener('click', dismiss);
  layout.onkeydown = (event) => {
    if (event.key !== 'Escape') return;
    if (!menu.hidden) {
      showAccount(false);
      account.focus();
    } else if (nav.classList.contains('expanded')) {
      showNavigation(false);
      toggle.focus();
    }
  };
}
