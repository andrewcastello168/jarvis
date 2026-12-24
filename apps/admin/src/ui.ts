const entities: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const esc = (value: unknown) => String(value ?? '').replace(/[&<>"']/g, (c) => entities[c]);
export const fmt = (value: unknown) => Number(value).toLocaleString('en-US');
export const when = (value: string | null) =>
  value
    ? new Date(value).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' }) + ' UTC'
    : '—';
export const brand =
  '<div class="brand"><span class="logo" aria-hidden="true"></span><div>JARVIS<div class="brand-sub">Admin Console</div></div></div>';
export const badge = (value: string) => {
  const tone = ['ready', 'active', 'completed', 'enabled', 'healthy', 'validated'].includes(value)
    ? 'good'
    : ['disabled', 'failed', 'interrupted', 'suspended'].includes(value)
      ? 'bad'
      : ['paused', 'preparing', 'partial', 'delayed', 'pending', 'needs source', 'unconfirmed'].includes(value)
        ? 'warn'
        : 'brand';
  return '<span class="badge ' + tone + '">' + esc(value) + '</span>';
};
export const btn = (
  label: string,
  action: string,
  value = '',
  style = 'secondary sm',
  disabled = false,
  aria?: string,
) =>
  '<button type="button" class="btn ' +
  style +
  '" data-action="' +
  action +
  '" data-value="' +
  esc(value) +
  '" ' +
  (aria ? 'aria-label="' + esc(aria) + '" ' : '') +
  (disabled ? 'disabled' : '') +
  '>' +
  esc(label) +
  '</button>';
export const heading = (title: string, sub: string, action = '') =>
  '<div class="page-head"><div><h1>' + esc(title) + '</h1><p>' + esc(sub) + '</p></div>' + action + '</div>';
export const card = (title: string, body: string, action = '') =>
  '<section class="card"><div class="card-head"><h2>' +
  esc(title) +
  '</h2>' +
  action +
  '</div>' +
  body +
  '</section>';
export const metric = (label: string, value: string, hint: string, icon: string) =>
  '<div class="card metric"><span aria-hidden="true" class="micon">' +
  icon +
  '</span><div class="label">' +
  esc(label) +
  '</div><div class="value">' +
  esc(value) +
  '</div><div class="foot">' +
  esc(hint) +
  '</div></div>';
export const subtitle = (title: unknown, sub: unknown) =>
  '<div class="wraptext"><div class="td-title">' +
  esc(title) +
  '</div><div class="td-sub">' +
  esc(sub) +
  '</div></div>';
export const row = (label: string, value: string) =>
  '<div class="row between"><span>' + esc(label) + '</span>' + value + '</div>';
export const notice = (label: string) => '<div class="notice">' + esc(label) + '</div>';
export const actions = (...buttons: string[]) => '<div class="actions">' + buttons.join('') + '</div>';
export const table = (headers: string[], rows: string[][]) =>
  !rows.length
    ? '<div class="empty">No records to show.</div>'
    : '<div class="table-wrap"><table class="table"><thead><tr>' +
      headers.map((h) => '<th>' + esc(h) + '</th>').join('') +
      '</tr></thead><tbody>' +
      rows
        .map(
          (cols) =>
            '<tr>' +
            cols.map((c, i) => '<td data-label="' + esc(headers[i]) + '">' + c + '</td>').join('') +
            '</tr>',
        )
        .join('') +
      '</tbody></table></div>';
export const field = (name: string, label: string, value: unknown = '', type = 'text', attrs = 'required') =>
  '<div class="form-field"><label class="form-label" for="' +
  name +
  '">' +
  esc(label) +
  '</label><input id="' +
  name +
  '" name="' +
  name +
  '" type="' +
  type +
  '" value="' +
  esc(value) +
  '" ' +
  attrs +
  '></div>';
export const options = (choices: string[][], value: string) =>
  choices
    .map(
      ([key, label]) =>
        '<option value="' + esc(key) + '" ' + (key === value ? 'selected' : '') + '>' + esc(label) + '</option>',
    )
    .join('');
export const select = (name: string, label: string, choices: string[][], value: string, disabled = false) =>
  '<div class="form-field"><label class="form-label" for="' +
  name +
  '">' +
  esc(label) +
  '</label><select id="' +
  name +
  '" name="' +
  name +
  '" ' +
  (disabled ? 'disabled' : '') +
  '>' +
  options(choices, value) +
  '</select></div>';
export const tick = (name: string, label: string, checked: boolean, disabled = false) =>
  '<label class="tick"><input type="checkbox" name="' +
  name +
  '" ' +
  (checked ? 'checked ' : '') +
  (disabled ? 'disabled' : '') +
  '>' +
  esc(label) +
  '</label>';
export const pair = (a: string, b: string) => '<div class="field-grid">' + a + b + '</div>';
