'use strict';

// Server-rendered HTML: the admin shell, the client portal shell and the small
// components the route handlers compose. No client-side framework; a little
// vanilla JS in /static/app.js handles menus, toasts, copy buttons and charts.

const U = require('./util');
const D = require('./db');

const esc = U.esc;

const ICONS = {
  dashboard: '<path d="M3 3h7v7H3zM14 3h7v4h-7zM14 11h7v10h-7zM3 14h7v7H3z"/>',
  clients:
    '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>',
  leads: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="4"/><circle cx="12" cy="12" r="1"/>',
  orders:
    '<path d="M9 2h6l1 3h4v17H4V5h4z"/><path d="M9 12h6M9 16h6"/>',
  invoices:
    '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6"/><path d="M8 13h8M8 17h5"/>',
  payments: '<rect x="2" y="5" width="20" height="14" rx="2"/><path d="M2 10h20"/>',
  expenses: '<path d="M12 1v22"/><path d="M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6"/>',
  accounting: '<path d="M3 3v18h18"/><path d="M7 15l4-5 3 3 4-6"/>',
  activity: '<path d="M22 12h-4l-3 8L9 4l-3 8H2"/>',
  settings:
    '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.9l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-2.9 1.2 2 2 0 1 1-4 0 1.7 1.7 0 0 0-2.9-1.2l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1A1.7 1.7 0 0 0 3 15a2 2 0 1 1 0-4 1.7 1.7 0 0 0 1.4-2.9l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1A1.7 1.7 0 0 0 10 4.6a2 2 0 1 1 4 0 1.7 1.7 0 0 0 2.9 1.2l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1A1.7 1.7 0 0 0 21 11a2 2 0 1 1 0 4z"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  arrow: '<path d="M5 12h14M13 6l6 6-6 6"/>',
  check: '<path d="M20 6 9 17l-5-5"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  download: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="M7 10l5 5 5-5"/><path d="M12 15V3"/>',
  whatsapp:
    '<path d="M21 11.5a8.4 8.4 0 0 1-8.5 8.4 8.7 8.7 0 0 1-4-1L3 20l1.2-4.1a8.3 8.3 0 0 1-1.2-4.4A8.4 8.4 0 0 1 11.5 3 8.4 8.4 0 0 1 21 11.5z"/><path d="M8.5 9.5c.3 2.4 2.1 4.2 4.5 4.5"/>',
  copy: '<rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h8"/>',
  link: '<path d="M10 13a5 5 0 0 0 7 0l2-2a5 5 0 0 0-7-7l-1 1"/><path d="M14 11a5 5 0 0 0-7 0l-2 2a5 5 0 0 0 7 7l1-1"/>',
  user: '<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/>',
  logout: '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><path d="M16 17l5-5-5-5"/><path d="M21 12H9"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/>',
  menu: '<path d="M3 6h18M3 12h18M3 18h18"/>',
  box: '<path d="M21 8v10a2 2 0 0 1-1.1 1.8l-7 3.5a2 2 0 0 1-1.8 0l-7-3.5A2 2 0 0 1 3 18V8"/><path d="M3.3 7.2 12 12l8.7-4.8"/><path d="M12 22V12"/>',
};

function icon(name, cls = '') {
  const path = ICONS[name] || ICONS.dashboard;
  return `<svg class="icon ${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${path}</svg>`;
}

const NAV = [
  ['dashboard', '/admin', 'Dashboard'],
  ['clients', '/admin/clients', 'Clients'],
  ['leads', '/admin/leads', 'Leads'],
  ['orders', '/admin/orders', 'PPT orders'],
  ['invoices', '/admin/invoices', 'Invoices'],
  ['payments', '/admin/payments', 'Payments'],
  ['expenses', '/admin/expenses', 'Expenses'],
  ['accounting', '/admin/accounting', 'Accounting'],
  ['activity', '/admin/activity', 'Activity log'],
  ['settings', '/admin/settings', 'Settings'],
];

function flashBlock(flash) {
  if (!flash || !flash.message) return '';
  return `<div class="flash flash-${esc(flash.type || 'ok')}" role="status">
    <span class="flash-dot"></span><span>${esc(flash.message)}</span>
    <button class="flash-close" type="button" aria-label="Dismiss">&times;</button>
  </div>`;
}

function layout({ title, subtitle, active, admin, csrf, body, actions, company, flash, hideChrome }) {
  const s = company || D.allSettings();
  const year = U.istYear();
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>${esc(title)} · ${esc(s.company_name)}</title>
<meta name="theme-color" content="#0d1421">
<meta name="description" content="${esc(s.company_name)} business manager: clients, PPT orders, invoices, payments and accounts.">
<link rel="manifest" href="/manifest.webmanifest">
<link rel="icon" href="/static/icons/icon-192.png">
<link rel="apple-touch-icon" href="/static/icons/icon-192.png">
<link rel="stylesheet" href="/static/app.css">
</head>
<body class="app ${hideChrome ? 'no-chrome' : ''}">
<div class="layout">
  <aside class="sidebar" id="sidebar">
    <a class="brand" href="/admin">
      <span class="brand-mark">SR</span>
      <span class="brand-text">
        <strong>${esc(s.company_name)}</strong>
        <small>Business Manager</small>
      </span>
    </a>
    <nav class="nav">
      ${NAV.map(
        ([key, href, label]) => `<a class="nav-item ${active === key ? 'is-active' : ''}" href="${href}">
          ${icon(key)}<span>${label}</span></a>`
      ).join('')}
    </nav>
    <div class="sidebar-foot">
      <div class="who">
        <span class="avatar">${esc((admin && admin.name ? admin.name : 'A').slice(0, 1).toUpperCase())}</span>
        <span class="who-text"><strong>${esc(admin ? admin.name : 'Admin')}</strong><small>${esc(
    admin ? admin.role : ''
  )}</small></span>
      </div>
      <form method="post" action="/logout" class="logout-form">
        <input type="hidden" name="csrf" value="${esc(csrf || '')}">
        <button class="ghost-btn" type="submit" title="Sign out">${icon('logout')}</button>
      </form>
    </div>
  </aside>
  <div class="scrim" data-close-sidebar></div>
  <div class="shell">
    <header class="topbar">
      <button class="icon-btn only-mobile" type="button" data-toggle-sidebar aria-label="Open menu">${icon('menu')}</button>
      <div class="page-id">
        <h1>${esc(title)}</h1>
        ${subtitle ? `<p>${subtitle}</p>` : ''}
      </div>
      <div class="topbar-actions">${actions || ''}</div>
    </header>
    <main class="main">
      ${flashBlock(flash)}
      ${body}
      <footer class="app-foot">
        <span>${esc(s.company_name)} · Business Manager</span>
        <span>${year} · all amounts in INR</span>
      </footer>
    </main>
  </div>
</div>
<script src="/static/app.js" defer></script>
</body>
</html>`;
}

/* ------------------------------------------------------------ components */

function stat({ label, value, hint, tone = '', icon: iconName }) {
  return `<div class="stat ${tone ? `stat-${tone}` : ''}">
    <div class="stat-top"><span>${esc(label)}</span>${iconName ? icon(iconName) : ''}</div>
    <div class="stat-value">${value}</div>
    ${hint ? `<div class="stat-hint">${hint}</div>` : ''}
  </div>`;
}

function card({ title, subtitle, actions, body, cls = '' }) {
  return `<section class="card ${cls}">
    ${title || actions ? `<header class="card-head">
      <div><h2>${esc(title || '')}</h2>${subtitle ? `<p>${subtitle}</p>` : ''}</div>
      ${actions ? `<div class="card-actions">${actions}</div>` : ''}
    </header>` : ''}
    <div class="card-body">${body}</div>
  </section>`;
}

const STATUS_TONES = {
  'New Order': 'muted',
  'Payment Pending': 'amber',
  'Payment Received': 'blue',
  'Work in Progress': 'blue',
  'Under Review': 'violet',
  Completed: 'green',
  Delivered: 'green',
  Cancelled: 'red',
};

function statusBadge(status) {
  const tone = STATUS_TONES[status] || 'muted';
  return `<span class="badge badge-${tone}">${esc(status)}</span>`;
}

function badge(text, tone = 'muted') {
  return `<span class="badge badge-${esc(tone)}">${esc(text)}</span>`;
}

function payBadge({ total, paid }) {
  if (total <= 0) return badge('No amount', 'muted');
  if (paid >= total) return badge('Paid', 'green');
  if (paid > 0) return badge('Part paid', 'amber');
  return badge('Unpaid', 'red');
}

function table({ columns, rows, empty = 'Nothing here yet.' }) {
  if (!rows.length) {
    return `<div class="empty"><p>${esc(empty)}</p></div>`;
  }
  return `<div class="table-wrap"><table class="data">
    <thead><tr>${columns
      .map((c) => `<th class="${c.align === 'right' ? 'right' : ''}">${esc(c.label)}</th>`)
      .join('')}</tr></thead>
    <tbody>${rows
      .map(
        (row) =>
          `<tr>${row
            .map((cell, i) => {
              const align = columns[i] && columns[i].align === 'right' ? ' class="right"' : '';
              return `<td${align} data-label="${esc(columns[i] ? columns[i].label : '')}">${cell}</td>`;
            })
            .join('')}</tr>`
      )
      .join('')}</tbody>
  </table></div>`;
}

function emptyState({ title, text, action }) {
  return `<div class="empty tall">
    <div class="empty-mark">${icon('box')}</div>
    <h3>${esc(title)}</h3>
    <p>${esc(text)}</p>
    ${action || ''}
  </div>`;
}

function moneyShort(paise) {
  const rupees = Math.round(Number(paise || 0) / 100);
  if (Math.abs(rupees) >= 10000000) return `₹${(rupees / 10000000).toFixed(1)}Cr`;
  if (Math.abs(rupees) >= 100000) return `₹${(rupees / 100000).toFixed(1)}L`;
  if (Math.abs(rupees) >= 1000) return `₹${(rupees / 1000).toFixed(0)}k`;
  return `₹${rupees}`;
}

function chart(series) {
  const w = 760;
  const h = 240;
  const padL = 52;
  const padB = 30;
  const padT = 14;
  const innerW = w - padL - 12;
  const innerH = h - padB - padT;
  const max = Math.max(1, ...series.map((s) => Math.max(s.income, s.expenses)));
  const step = max / 3;
  const bars = series.map((s, i) => {
    const slot = innerW / series.length;
    const bw = Math.min(26, slot * 0.32);
    const cx = padL + slot * i + slot / 2;
    const hi = Math.max(1, (s.income / max) * innerH);
    const he = Math.max(s.expenses > 0 ? 1 : 0, (s.expenses / max) * innerH);
    const x1 = cx - bw - 2;
    const x2 = cx + 2;
    return `<g class="bar-pair">
      <rect class="bar-income" x="${x1.toFixed(1)}" y="${(padT + innerH - hi).toFixed(1)}" width="${bw}" height="${hi.toFixed(
      1
    )}" rx="3"><title>${U.fmtMonth(s.month)} income ${U.money(s.income)}</title></rect>
      <rect class="bar-expense" x="${x2.toFixed(1)}" y="${(padT + innerH - he).toFixed(1)}" width="${bw}" height="${he.toFixed(
      1
    )}" rx="3"><title>${U.fmtMonth(s.month)} expenses ${U.money(s.expenses)}</title></rect>
      <text class="axis-x" x="${cx.toFixed(1)}" y="${h - 8}" text-anchor="middle">${U.fmtMonth(s.month).slice(0, 3)}</text>
    </g>`;
  });
  const gridLines = [0, 1, 2, 3]
    .map((i) => {
      const value = step * i;
      const y = padT + innerH - (value / max) * innerH;
      return `<line class="grid" x1="${padL}" y1="${y.toFixed(1)}" x2="${w - 12}" y2="${y.toFixed(1)}"/>
        <text class="axis-y" x="${padL - 8}" y="${(y + 3.5).toFixed(1)}" text-anchor="end">${moneyShort(value)}</text>`;
    })
    .join('');
  return `<div class="chart">
    <div class="chart-legend"><span><i class="dot dot-income"></i>Payments received</span><span><i class="dot dot-expense"></i>Expenses</span></div>
    <svg viewBox="0 0 ${w} ${h}" role="img" aria-label="Monthly revenue and expenses">
      ${gridLines}
      ${bars.join('')}
    </svg>
  </div>`;
}

function field({ label, name, value = '', type = 'text', required = false, hint, placeholder, step, min, max, attrs = '' }) {
  return `<label class="field">
    <span class="field-label">${esc(label)}${required ? ' <em>*</em>' : ''}</span>
    <input class="input" type="${type}" name="${esc(name)}" value="${esc(value)}"
      ${required ? 'required' : ''} ${placeholder ? `placeholder="${esc(placeholder)}"` : ''}
      ${step ? `step="${esc(step)}"` : ''} ${min !== undefined ? `min="${esc(min)}"` : ''} ${
    max !== undefined ? `max="${esc(max)}"` : ''
  } ${attrs}>
    ${hint ? `<span class="field-hint">${hint}</span>` : ''}
  </label>`;
}

function textarea({ label, name, value = '', rows = 3, required = false, hint, placeholder }) {
  return `<label class="field">
    <span class="field-label">${esc(label)}${required ? ' <em>*</em>' : ''}</span>
    <textarea class="input" name="${esc(name)}" rows="${rows}" ${required ? 'required' : ''} ${
    placeholder ? `placeholder="${esc(placeholder)}"` : ''
  }>${esc(value)}</textarea>
    ${hint ? `<span class="field-hint">${hint}</span>` : ''}
  </label>`;
}

function select({ label, name, value = '', options, required = false, hint, blank }) {
  const opts = options
    .map((o) => {
      const [val, text] = Array.isArray(o) ? o : [o, o];
      return `<option value="${esc(val)}" ${String(val) === String(value) ? 'selected' : ''}>${esc(text)}</option>`;
    })
    .join('');
  return `<label class="field">
    <span class="field-label">${esc(label)}${required ? ' <em>*</em>' : ''}</span>
    <select class="input" name="${esc(name)}" ${required ? 'required' : ''}>
      ${blank ? `<option value="">${esc(blank)}</option>` : ''}${opts}
    </select>
    ${hint ? `<span class="field-hint">${hint}</span>` : ''}
  </label>`;
}

function kv(rows) {
  return `<dl class="kv">${rows
    .filter(Boolean)
    .map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${v}</dd></div>`)
    .join('')}</dl>`;
}

function csrfInput(csrf) {
  return `<input type="hidden" name="csrf" value="${esc(csrf || '')}">`;
}

function waLink(phone, message) {
  const digits = String(phone || '').replace(/[^\d]/g, '');
  const target = digits ? digits : '';
  const base = target ? `https://wa.me/${target}` : 'https://wa.me/';
  return `${base}?text=${encodeURIComponent(message)}`;
}

/** Public (client-facing) page shell: no admin chrome. */
function publicLayout({ title, body, company }) {
  const s = company || D.allSettings();
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>${esc(title)} · ${esc(s.company_name)}</title>
<meta name="theme-color" content="#0d1421">
<link rel="manifest" href="/manifest.webmanifest">
<link rel="icon" href="/static/icons/icon-192.png">
<link rel="apple-touch-icon" href="/static/icons/icon-192.png">
<link rel="stylesheet" href="/static/app.css">
</head>
<body class="public">
  <header class="public-top">
    <div class="brand brand-light">
      <span class="brand-mark">SR</span>
      <span class="brand-text"><strong>${esc(s.company_name)}</strong><small>${esc(
    s.company_tagline || 'Presentation design studio'
  )}</small></span>
    </div>
    <span class="secure-pill">Secure payment page</span>
  </header>
  <main class="public-main">${body}</main>
  <footer class="public-foot">
    <span>${esc(s.company_name)}${s.company_phone ? ` · ${esc(s.company_phone)}` : ''}${
    s.company_email ? ` · ${esc(s.company_email)}` : ''
  }</span>
    <span>Need help? Reply to our WhatsApp.</span>
  </footer>
  <script src="/static/app.js" defer></script>
</body>
</html>`;
}

module.exports = {
  esc,
  icon,
  layout,
  publicLayout,
  stat,
  card,
  statusBadge,
  badge,
  payBadge,
  table,
  emptyState,
  chart,
  moneyShort,
  field,
  textarea,
  select,
  kv,
  csrfInput,
  waLink,
};
