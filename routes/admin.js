'use strict';

// Auth screens, first-run setup, account, dashboard, clients and leads.

const D = require('../lib/db');
const A = require('../lib/auth');
const U = require('../lib/util');
const UI = require('../lib/ui');
const P = require('../lib/perm');
const R = require('../lib/respond');
const BOOT = require('../lib/boot');

const { esc } = U;

/* ------------------------------------------------------------ first run */

function setupPage(ctx, error) {
  const body = `<div class="auth-wrap"><div class="auth-card">
    <div class="brand"><span class="brand-mark">SR</span>
      <span class="brand-text"><strong>${esc(D.getSetting('company_name'))}</strong><small>Business Manager</small></span></div>
    <h1>Set up your admin account</h1>
    <p class="lead">This runs once. You are creating the owner account for this installation.</p>
    ${error ? `<div class="flash flash-error"><span class="flash-dot"></span><span>${esc(error)}</span></div>` : ''}
    <form method="post" action="/setup">
      <div class="field"><span class="field-label">Your name <em>*</em></span>
        <input class="input" name="name" required autofocus placeholder="Sarthak Raj"></div>
      <div class="field"><span class="field-label">Login email <em>*</em></span>
        <input class="input" name="email" type="email" required placeholder="you@srcreations.in"></div>
      <div class="field"><span class="field-label">Password <em>*</em></span>
        <input class="input" name="password" type="password" required minlength="10" placeholder="At least 10 characters">
        <span class="field-hint">Minimum 10 characters, with at least one letter and one number.</span></div>
      <div class="field"><span class="field-label">Confirm password <em>*</em></span>
        <input class="input" name="password2" type="password" required minlength="10"></div>
      <fieldset>
        <legend>Business details</legend>
        <div class="field"><span class="field-label">Company name</span>
          <input class="input" name="company_name" value="${esc(D.getSetting('company_name'))}"></div>
        <div class="field"><span class="field-label">Mobile number</span>
          <input class="input" name="company_phone" placeholder="+91 ..."></div>
        <div class="field"><span class="field-label">Email on invoices</span>
          <input class="input" name="company_email" type="email"></div>
        <div class="field"><span class="field-label">Address on invoices</span>
          <textarea class="input" name="company_address" rows="2"></textarea></div>
        <div class="field"><span class="field-label">GSTIN (optional)</span>
          <input class="input" name="company_gstin"></div>
      </fieldset>
      <button class="btn btn-primary btn-block" type="submit">Create owner account</button>
    </form>
    <p class="auth-foot">There is no public sign-up. New team members are added by the owner.</p>
  </div></div>`;
  return R.html(body);
}

function setupClosedPage() {
  return `<div class="auth-wrap"><div class="auth-card">
    <div class="brand"><span class="brand-mark">SR</span>
      <span class="brand-text"><strong>${esc(D.getSetting('company_name'))}</strong><small>Business Manager</small></span></div>
    <h1>Setup is closed</h1>
    <p class="lead">This installation was set up during deployment, so the setup form is switched off.</p>
    <p class="small muted">Sign in with the owner email and password you were given when the site was deployed. If you do not have them, the person who deployed the site can reset the password on the server.</p>
    <a class="btn btn-primary btn-block" href="/login">Go to sign in</a>
  </div></div>`;
}

const routes = [];

routes.push({
  method: 'GET',
  pattern: /^\/setup$/,
  handler: async (ctx) => {
    if ((await D.hasAdmins())) return R.redirect('/login');
    if (BOOT.setupClosed()) return R.html(setupClosedPage(), { status: 403 });
    return setupPage(ctx);
  },
});

routes.push({
  method: 'POST',
  pattern: /^\/setup$/,
  csrf: false,
  handler: async (ctx) => {
    if ((await D.hasAdmins())) return R.redirect('/login');
    if (BOOT.setupClosed()) return R.html(setupClosedPage(), { status: 403 });
    const f = ctx.fields;
    const name = U.str(f.name, 80);
    const email = U.str(f.email, 160).toLowerCase();
    const password = String(f.password || '');
    try {
      U.require_({ Name: name, 'Login email': email, Password: password });
      if (!U.isEmail(email)) throw new U.HttpError(400, 'That email address does not look right.');
      const problem = A.passwordProblem(password);
      if (problem) throw new U.HttpError(400, problem);
      if (password !== String(f.password2 || '')) throw new U.HttpError(400, 'The two passwords do not match.');

      const now = U.istStamp();
      const info = (await D.db
        .prepare(
          'INSERT INTO admins(name, email, password_hash, role, permissions, created_at) VALUES(?,?,?,?,?,?)'
        )
        .run(name, email, A.hashPassword(password), 'owner', JSON.stringify(P.ALL), now));
      const adminId = Number(info.lastInsertRowid);
      for (const [key, field] of [
        ['company_name', 'company_name'],
        ['company_phone', 'company_phone'],
        ['company_email', 'company_email'],
        ['company_address', 'company_address'],
        ['company_gstin', 'company_gstin'],
      ]) {
        if (f[field] !== undefined) (await D.setSetting(key, U.str(f[field], 400)));
      }
      (await D.logActivity({
        adminId,
        actor: email,
        action: 'setup.owner_created',
        entity: 'admin',
        entityId: adminId,
        detail: 'First-run owner account created',
        ip: ctx.ip,
      }));
      const session = (await A.createSession(ctx.req, adminId));
      return R.redirect('/admin', { type: 'ok', message: 'Owner account created. Welcome to your business manager.' }, {
        cookies: [session.cookie],
      });
    } catch (err) {
      return R.html(setupPage(ctx, err.message), { status: err.status || 400 });
    }
  },
});

/* --------------------------------------------------------------- sign in */

function loginPage(ctx, { error, email = '' } = {}) {
  const body = `<div class="auth-wrap"><div class="auth-card">
    <div class="brand"><span class="brand-mark">SR</span>
      <span class="brand-text"><strong>${esc(D.getSetting('company_name'))}</strong><small>Business Manager</small></span></div>
    <h1>Sign in</h1>
    <p class="lead">Private area for the ${esc(D.getSetting('company_name'))} team.</p>
    ${error ? `<div class="flash flash-error"><span class="flash-dot"></span><span>${esc(error)}</span></div>` : ''}
    <form method="post" action="/login">
      <input type="hidden" name="next" value="${esc(ctx.query.get('next') || '')}">
      <div class="field"><span class="field-label">Email</span>
        <input class="input" name="email" type="email" required autofocus value="${esc(email)}"></div>
      <div class="field"><span class="field-label">Password</span>
        <input class="input" name="password" type="password" required></div>
      <button class="btn btn-primary btn-block" type="submit">Sign in</button>
    </form>
    <p class="auth-foot">Lost access? Ask the owner to reset your password from Team.</p>
  </div></div>`;
  return R.html(body, { status: error ? 401 : 200 });
}

routes.push({
  method: 'GET',
  pattern: /^\/login$/,
  handler: async (ctx) => {
    if (!(await D.hasAdmins())) return R.redirect('/setup');
    const auth = (await A.currentAuth(ctx.req));
    if (auth) return R.redirect('/admin');
    return loginPage(ctx);
  },
});

routes.push({
  method: 'POST',
  pattern: /^\/login$/,
  csrf: false,
  handler: async (ctx) => {
    const f = ctx.fields;
    const email = U.str(f.email, 160).toLowerCase();
    const password = String(f.password || '');
    const throttle = A.loginThrottle(ctx.ip);
    if (throttle.blocked) {
      return R.html(
        loginPage(ctx, { error: `Too many attempts. Try again in ${throttle.retryInMin} minutes.`, email }),
        { status: 429 }
      );
    }
    const admin = (await D.db.prepare('SELECT * FROM admins WHERE email = ?').get(email));
    if (!admin || !A.verifyPassword(password, admin.password_hash)) {
      A.noteLoginFailure(ctx.ip);
      (await D.logActivity({
        actor: email || 'unknown',
        action: 'login.failed',
        entity: 'admin',
        detail: 'Wrong email or password',
        ip: ctx.ip,
      }));
      return R.html(loginPage(ctx, { error: 'That email and password do not match.', email }), { status: 401 });
    }
    A.clearLoginFailures(ctx.ip);
    (await D.db.prepare('UPDATE admins SET last_login_at = ? WHERE id = ?').run(U.istStamp(), admin.id));
    (await D.logActivity({
      adminId: Number(admin.id),
      actor: admin.email,
      action: 'login.success',
      entity: 'admin',
      entityId: admin.id,
      ip: ctx.ip,
    }));
    const session = (await A.createSession(ctx.req, Number(admin.id)));
    const next = String(f.next || '');
    const target = next.startsWith('/admin') ? next : '/admin';
    return R.redirect(target, null, { cookies: [session.cookie] });
  },
});

routes.push({
  method: 'POST',
  pattern: /^\/logout$/,
  csrf: false,
  handler: async (ctx) => {
    const cookie = (await A.destroySession(ctx.req));
    return R.redirect('/login', { type: 'info', message: 'You are signed out.' }, { cookies: [cookie] });
  },
});

routes.push({
  method: 'GET',
  pattern: /^\/$/,
  handler: async (ctx) => {
    if (!(await D.hasAdmins())) return R.redirect('/setup');
    const auth = (await A.currentAuth(ctx.req));
    return R.redirect(auth ? '/admin' : '/login');
  },
});

/* --------------------------------------------------------------- account */

routes.push({
  method: 'GET',
  pattern: /^\/admin\/account$/,
  auth: true,
  handler: async (ctx) => {
    const admin = (await D.db.prepare('SELECT * FROM admins WHERE id = ?').get(ctx.admin.id));
    const body = `<div class="grid grid-2">
      ${UI.card({
        title: 'Your account',
        subtitle: 'Profile and sign-in details.',
        body: `<dl class="kv">
          <div><dt>Name</dt><dd>${esc(admin.name)}</dd></div>
          <div><dt>Email</dt><dd>${esc(admin.email)}</dd></div>
          <div><dt>Role</dt><dd style="text-transform:capitalize">${esc(admin.role)}</dd></div>
          <div><dt>Created</dt><dd>${U.fmtStamp(admin.created_at)}</dd></div>
          <div><dt>Last sign-in</dt><dd>${admin.last_login_at ? U.fmtStamp(admin.last_login_at) : 'First session'}</dd></div>
        </dl>
        <div class="divider"></div>
        <p class="small muted">Modules you can open: ${
          P.permissionsOf(ctx.admin)
            .map((m) => esc((U.MODULES.find(([k]) => k === m) || [m, m])[1]))
            .join(', ') || 'none'
        }</p>`,
      })}
      ${UI.card({
        title: 'Change password',
        subtitle: 'You will stay signed in on this device.',
        body: `<form method="post" action="/admin/account/password">
          ${UI.csrfInput(ctx.csrf)}
          ${UI.field({ label: 'Current password', name: 'current', type: 'password', required: true })}
          ${UI.field({ label: 'New password', name: 'password', type: 'password', required: true, hint: 'At least 10 characters with a letter and a number.' })}
          ${UI.field({ label: 'Confirm new password', name: 'password2', type: 'password', required: true })}
          <div class="form-actions"><button class="btn btn-primary" type="submit">Update password</button></div>
        </form>`,
      })}
    </div>`;
    return R.html(
      UI.layout({
        title: 'Your account',
        subtitle: 'Signed in as ' + esc(ctx.admin.email),
        active: '',
        admin: ctx.admin,
        csrf: ctx.csrf,
        flash: ctx.flash,
        body,
      })
    );
  },
});

routes.push({
  method: 'POST',
  pattern: /^\/admin\/account\/password$/,
  auth: true,
  handler: async (ctx) => {
    const admin = (await D.db.prepare('SELECT * FROM admins WHERE id = ?').get(ctx.admin.id));
    const f = ctx.fields;
    if (!A.verifyPassword(f.current, admin.password_hash)) {
      return R.redirect('/admin/account', { type: 'error', message: 'Current password is not correct.' });
    }
    const problem = A.passwordProblem(f.password);
    if (problem) return R.redirect('/admin/account', { type: 'error', message: problem });
    if (String(f.password) !== String(f.password2)) {
      return R.redirect('/admin/account', { type: 'error', message: 'The two new passwords do not match.' });
    }
    (await D.db.prepare('UPDATE admins SET password_hash = ? WHERE id = ?').run(A.hashPassword(f.password), admin.id));
    (await D.db.prepare('DELETE FROM sessions WHERE admin_id = ? AND id <> ?').run(admin.id, ctx.auth.session.id));
    (await D.logActivity({
      adminId: admin.id,
      actor: admin.email,
      action: 'account.password_changed',
      entity: 'admin',
      entityId: admin.id,
      ip: ctx.ip,
    }));
    return R.redirect('/admin/account', { type: 'ok', message: 'Password updated.' });
  },
});

/* ------------------------------------------------------------- dashboard */

routes.push({
  method: 'GET',
  pattern: /^\/admin$/,
  auth: true,
  perm: 'dashboard',
  handler: async (ctx) => {
    const s = (await D.dashboardStats());
    const series = (await D.monthlySeries(12));
    const recentPayments = (await D.db
      .prepare(
        `SELECT p.*, o.code AS order_code, c.name AS client_name
         FROM payments p JOIN orders o ON o.id = p.order_id JOIN clients c ON c.id = p.client_id
         ORDER BY p.paid_at DESC, p.id DESC LIMIT 6`
      )
      .all());
    const recentOrders = (await D.db
      .prepare(
        `SELECT o.*, c.name AS client_name FROM orders o JOIN clients c ON c.id = o.client_id
         ORDER BY o.created_at DESC, o.id DESC LIMIT 6`
      )
      .all());
    const pendingOrders = (await D.db
      .prepare(
        `SELECT o.*, c.name AS client_name, i.total_paise AS invoice_total,
                COALESCE((SELECT SUM(CASE WHEN p.status='success' THEN (CASE WHEN p.kind='payment' THEN p.amount_paise ELSE -p.amount_paise END) ELSE 0 END)
                          FROM payments p WHERE p.order_id = o.id),0) AS paid
         FROM orders o JOIN clients c ON c.id = o.client_id
         LEFT JOIN invoices i ON i.order_id = o.id
         WHERE o.status NOT IN ('Delivered','Cancelled')
         ORDER BY (COALESCE(i.total_paise,0) - COALESCE((SELECT SUM(CASE WHEN p.status='success' THEN (CASE WHEN p.kind='payment' THEN p.amount_paise ELSE -p.amount_paise END) ELSE 0 END) FROM payments p WHERE p.order_id = o.id),0)) DESC, o.id DESC
         LIMIT 5`
      )
      .all());
    const sources = (await D.leadSourceReport());

    const stats = `<div class="stats">
      ${UI.stat({ label: 'Total revenue', value: U.money(s.revenueAll), hint: 'Payments received, all time', icon: 'accounting', tone: 'gold' })}
      ${UI.stat({ label: 'Pending payments', value: U.money(s.pending), hint: `${U.money(s.invoiced)} invoiced`, icon: 'clock', tone: s.pending > 0 ? 'amber' : '' })}
      ${UI.stat({ label: 'Total expenses', value: U.money(s.expenses), hint: `${U.money(s.monthExpenses)} this month`, icon: 'expenses' })}
      ${UI.stat({ label: 'Net profit', value: U.money(s.netProfit), hint: 'Revenue minus expenses', icon: 'activity', tone: s.netProfit >= 0 ? 'green' : 'red' })}
      ${UI.stat({ label: 'Clients', value: String(s.clients), hint: 'Total client records', icon: 'clients' })}
      ${UI.stat({ label: 'PPT orders', value: String(s.orders), hint: `${s.completed} completed, ${s.openOrders} open`, icon: 'orders' })}
      ${UI.stat({ label: "Today's revenue", value: U.money(s.todayRevenue), hint: U.fmtDate(U.istDate()), icon: 'payments' })}
      ${UI.stat({ label: 'This month', value: U.money(s.monthRevenue), hint: `${U.fmtMonth(U.istMonth())} revenue`, icon: 'dashboard' })}
    </div>`;

    const body = `${stats}
    <div class="grid grid-main">
      ${UI.card({
        title: 'Revenue analytics',
        subtitle: 'Payments received against expenses, last 12 months',
        actions: `<a class="btn btn-secondary btn-sm" href="/admin/accounting">Open accounting</a>`,
        body: UI.chart(series),
      })}
      ${UI.card({
        title: 'Recent payments',
        subtitle: 'Latest money received',
        actions: `<a class="btn btn-quiet btn-sm" href="/admin/payments">All payments</a>`,
        body: UI.table({
          columns: [{ label: 'Client' }, { label: 'Amount', align: 'right' }, { label: 'When' }],
          rows: recentPayments.map((p) => [
            `<a class="row-link" href="/admin/orders/${p.order_id}">${esc(p.client_name)}</a>
             <span class="cell-sub">${esc(p.order_code)} · ${esc(p.method)}</span>`,
            `<span class="num">${p.kind === 'refund' ? '-' : ''}${U.money(p.amount_paise)}</span>`,
            `<span class="small muted">${U.fmtStamp(p.paid_at)}</span>`,
          ]),
          empty: 'No payments recorded yet.',
        }),
      })}
    </div>
    <div class="grid grid-main mt-2">
      ${UI.card({
        title: 'Orders needing attention',
        subtitle: 'Highest balance due first',
        actions: `<a class="btn btn-primary btn-sm" href="/admin/orders/new">${UI.icon('plus')} New order</a>`,
        body: UI.table({
          columns: [{ label: 'Order' }, { label: 'Status' }, { label: 'Due', align: 'right' }],
          rows: pendingOrders.map((o) => {
            const total = Number(o.invoice_total || o.total_paise || 0);
            return [
              `<a class="row-link" href="/admin/orders/${o.id}">${esc(o.title)}</a>
               <span class="cell-sub">${esc(o.code)} · ${esc(o.client_name)}</span>`,
              UI.statusBadge(o.status),
              `<span class="num">${U.money(Math.max(total - Number(o.paid), 0))}</span>`,
            ];
          }),
          empty: 'No open orders. Everything is delivered.',
        }),
      })}
      ${UI.card({
        title: 'Where clients come from',
        subtitle: 'Revenue by lead source',
        actions: `<a class="btn btn-quiet btn-sm" href="/admin/accounting?tab=sources">Report</a>`,
        body: UI.table({
          columns: [{ label: 'Source' }, { label: 'Clients', align: 'right' }, { label: 'Revenue', align: 'right' }],
          rows: sources.map((r) => [
            esc(r.source),
            `<span class="num">${r.clients}</span>`,
            `<span class="num">${U.money(r.revenue)}</span>`,
          ]),
          empty: 'Add clients with a lead source to see this.',
        }),
      })}
    </div>
    <div class="grid mt-2">
      ${UI.card({
        title: 'Recent orders',
        subtitle: 'Newest first',
        actions: `<a class="btn btn-quiet btn-sm" href="/admin/orders">All orders</a>`,
        body: UI.table({
          columns: [{ label: 'Order' }, { label: 'Client' }, { label: 'Status' }, { label: 'Total', align: 'right' }, { label: 'Created' }],
          rows: recentOrders.map((o) => [
            `<a class="row-link" href="/admin/orders/${o.id}">${esc(o.title)}</a><span class="cell-sub">${esc(o.code)}</span>`,
            esc(o.client_name),
            UI.statusBadge(o.status),
            `<span class="num">${U.money(o.total_paise)}</span>`,
            `<span class="small muted">${U.fmtDate(o.order_date)}</span>`,
          ]),
          empty: 'No orders yet. Create the first one.',
        }),
      })}
    </div>`;

    return R.html(
      UI.layout({
        title: 'Dashboard',
        subtitle: `Live figures from your records · ${U.fmtDate(U.istDate())}`,
        active: 'dashboard',
        admin: ctx.admin,
        csrf: ctx.csrf,
        flash: ctx.flash,
        body,
      })
    );
  },
});

/* --------------------------------------------------------------- clients */

const CLIENT_LIST_SQL = `
  SELECT c.*,
    (SELECT COUNT(*) FROM orders o WHERE o.client_id = c.id) AS order_count,
    (SELECT COALESCE(SUM(i.total_paise),0) FROM invoices i WHERE i.client_id = c.id) AS invoiced,
    (SELECT COALESCE(SUM(CASE WHEN p.status='success' THEN (CASE WHEN p.kind='payment' THEN p.amount_paise ELSE -p.amount_paise END) ELSE 0 END),0)
       FROM payments p WHERE p.client_id = c.id) AS paid
  FROM clients c`;

function clientForm(ctx, client = {}) {
  const isEdit = Boolean(client.id);
  return `<form method="post" action="${isEdit ? `/admin/clients/${client.id}` : '/admin/clients'}">
    ${UI.csrfInput(ctx.csrf)}
    <div class="form-grid">
      ${UI.field({ label: 'Full name', name: 'name', value: client.name || '', required: true, placeholder: 'Client name' })}
      ${UI.field({ label: 'Mobile number', name: 'mobile', value: client.mobile || '', placeholder: '+91 98...' })}
      ${UI.field({ label: 'Email', name: 'email', type: 'email', value: client.email || '' })}
      ${UI.select({
        label: 'Lead source',
        name: 'lead_source',
        value: client.lead_source || 'Other',
        options: U.LEAD_SOURCES,
        hint: 'Where this client came from. Used in your own reports.',
      })}
      <div class="span-2">${UI.textarea({ label: 'Billing address', name: 'billing_address', value: client.billing_address || '', rows: 2 })}</div>
      <div class="span-2">${UI.textarea({ label: 'Internal notes', name: 'notes', value: client.notes || '', rows: 2, hint: 'Only your team sees this.' })}</div>
    </div>
    <div class="form-actions">
      <button class="btn btn-primary" type="submit">${isEdit ? 'Save changes' : 'Create client'}</button>
      <a class="btn btn-quiet" href="${isEdit ? `/admin/clients/${client.id}` : '/admin/clients'}">Cancel</a>
    </div>
  </form>`;
}

routes.push({
  method: 'GET',
  pattern: /^\/admin\/clients$/,
  auth: true,
  perm: 'clients',
  handler: async (ctx) => {
    const q = U.str(ctx.query.get('q'), 80);
    const source = U.str(ctx.query.get('source'), 40);
    const page = Math.max(1, Number(ctx.query.get('page') || 1));
    const perPage = 25;
    const where = [];
    const args = [];
    if (q) {
      where.push('(c.name LIKE ? OR c.mobile LIKE ? OR c.email LIKE ? OR c.code LIKE ?)');
      args.push(`%${q}%`, `%${q}%`, `%${q}%`, `%${q}%`);
    }
    if (source) {
      where.push('c.lead_source = ?');
      args.push(source);
    }
    const clause = where.length ? ` WHERE ${where.join(' AND ')}` : '';
    const total = (await D.db.prepare(`SELECT COUNT(*) AS c FROM clients c${clause}`).get(...args)).c;
    const rows = (await D.db
      .prepare(`${CLIENT_LIST_SQL}${clause} ORDER BY c.id DESC LIMIT ? OFFSET ?`)
      .all(...args, perPage, (page - 1) * perPage));
    const pages = Math.max(1, Math.ceil(Number(total) / perPage));

    const body = `
      <div class="toolbar">
        <form class="search-form" method="get" action="/admin/clients">
          <input class="input" name="q" value="${esc(q)}" placeholder="Search name, mobile, email or client ID">
          <button class="btn btn-secondary" type="submit">${UI.icon('search')} Search</button>
        </form>
        <div class="chip-row">
          <a class="chip ${!source ? 'is-active' : ''}" href="/admin/clients${q ? `?q=${encodeURIComponent(q)}` : ''}">All</a>
          ${U.LEAD_SOURCES.map(
            (s) =>
              `<a class="chip ${source === s ? 'is-active' : ''}" href="/admin/clients?source=${encodeURIComponent(s)}${
                q ? `&q=${encodeURIComponent(q)}` : ''
              }">${esc(s)}</a>`
          ).join('')}
        </div>
        <a class="btn btn-primary" href="/admin/clients/new">${UI.icon('plus')} New client</a>
      </div>
      ${UI.card({
        title: `${total} client${Number(total) === 1 ? '' : 's'}`,
        subtitle: q || source ? 'Filtered view' : 'Newest first',
        body: UI.table({
          columns: [
            { label: 'Client' },
            { label: 'Contact' },
            { label: 'Source' },
            { label: 'Orders', align: 'right' },
            { label: 'Paid', align: 'right' },
            { label: 'Pending', align: 'right' },
            { label: 'Added' },
          ],
          rows: rows.map((c) => [
            `<a class="row-link" href="/admin/clients/${c.id}">${esc(c.name)}</a><span class="cell-sub">${esc(c.code)}</span>`,
            `${c.mobile ? esc(c.mobile) : '<span class="muted">No mobile</span>'}${
              c.email ? `<span class="cell-sub">${esc(c.email)}</span>` : ''
            }`,
            `<span class="badge badge-gold">${esc(c.lead_source)}</span>`,
            `<span class="num">${c.order_count}</span>`,
            `<span class="num">${U.money(c.paid)}</span>`,
            `<span class="num">${U.money(Math.max(Number(c.invoiced) - Number(c.paid), 0))}</span>`,
            `<span class="small muted">${U.fmtDate(c.created_at)}</span>`,
          ]),
          empty: 'No clients match. Add your first client to get started.',
        }),
        cls: 'card-body-tight',
      })}
      ${pages > 1 ? `<div class="form-actions"><span class="form-note">Page ${page} of ${pages}</span>
        ${page > 1 ? `<a class="btn btn-secondary btn-sm" href="/admin/clients?page=${page - 1}${q ? `&q=${encodeURIComponent(q)}` : ''}">Previous</a>` : ''}
        ${page < pages ? `<a class="btn btn-secondary btn-sm" href="/admin/clients?page=${page + 1}${q ? `&q=${encodeURIComponent(q)}` : ''}">Next</a>` : ''}</div>` : ''}`;

    return R.html(
      UI.layout({
        title: 'Clients',
        subtitle: 'Every client, their orders and what they owe',
        active: 'clients',
        admin: ctx.admin,
        csrf: ctx.csrf,
        flash: ctx.flash,
        body,
        actions: `<a class="btn btn-primary" href="/admin/clients/new">${UI.icon('plus')}<span class="btn-label">New client</span></a>`,
      })
    );
  },
});

routes.push({
  method: 'GET',
  pattern: /^\/admin\/clients\/new$/,
  auth: true,
  perm: 'clients',
  handler: async (ctx) =>
    R.html(
      UI.layout({
        title: 'New client',
        subtitle: 'Client ID is generated automatically',
        active: 'clients',
        admin: ctx.admin,
        csrf: ctx.csrf,
        flash: ctx.flash,
        body: UI.card({ title: 'Client details', body: clientForm(ctx) }),
      })
    ),
});

routes.push({
  method: 'POST',
  pattern: /^\/admin\/clients$/,
  auth: true,
  perm: 'clients',
  handler: async (ctx) => {
    const f = ctx.fields;
    const name = U.str(f.name, 120);
    const mobile = U.cleanMobile(f.mobile);
    const email = U.str(f.email, 160).toLowerCase();
    const leadSource = U.LEAD_SOURCES.includes(f.lead_source) ? f.lead_source : 'Other';
    try {
      U.require_({ 'Full name': name });
      if (email && !U.isEmail(email)) throw new U.HttpError(400, 'That email address does not look right.');
      if (!mobile && !email) throw new U.HttpError(400, 'Add a mobile number or an email so you can reach this client.');
      const code = (await D.nextClientCode());
      const now = U.istStamp();
      const info = (await D.db
        .prepare(
          `INSERT INTO clients(code, name, mobile, email, billing_address, lead_source, notes, created_at, updated_at)
           VALUES(?,?,?,?,?,?,?,?,?)`
        )
        .run(code, name, mobile, email, U.str(f.billing_address, 600), leadSource, U.str(f.notes, 1000), now, now));
      const id = Number(info.lastInsertRowid);
      (await D.logActivity({
        adminId: ctx.admin.id,
        actor: ctx.admin.email,
        action: 'client.created',
        entity: 'client',
        entityId: id,
        detail: `${code} · ${name} · ${leadSource}`,
        ip: ctx.ip,
      }));
      return R.redirect(`/admin/clients/${id}`, { type: 'ok', message: `${name} added as ${code}.` });
    } catch (err) {
      return R.html(
        UI.layout({
          title: 'New client',
          subtitle: 'Fix the highlighted problem and save again',
          active: 'clients',
          admin: ctx.admin,
          csrf: ctx.csrf,
          flash: { type: 'error', message: err.message },
          body: UI.card({ title: 'Client details', body: clientForm(ctx, f) }),
        }),
        { status: err.status || 400 }
      );
    }
  },
});

routes.push({
  method: 'GET',
  pattern: /^\/admin\/clients\/(?<id>\d+)$/,
  auth: true,
  perm: 'clients',
  handler: async (ctx) => {
    const client = (await D.db.prepare(`${CLIENT_LIST_SQL} WHERE c.id = ?`).get(Number(ctx.params.id)));
    if (!client) throw new U.HttpError(404, 'Client not found');
    const orders = (await D.db
      .prepare(
        `SELECT o.*, i.total_paise AS invoice_total,
           COALESCE((SELECT SUM(CASE WHEN p.status='success' THEN (CASE WHEN p.kind='payment' THEN p.amount_paise ELSE -p.amount_paise END) ELSE 0 END) FROM payments p WHERE p.order_id=o.id),0) AS paid
         FROM orders o LEFT JOIN invoices i ON i.order_id = o.id
         WHERE o.client_id = ? ORDER BY o.id DESC`
      )
      .all(client.id));
    const payments = (await D.db
      .prepare(
        `SELECT p.*, o.code AS order_code, r.id AS receipt_id, r.number AS receipt_number
         FROM payments p JOIN orders o ON o.id = p.order_id
         LEFT JOIN receipts r ON r.payment_id = p.id
         WHERE p.client_id = ? ORDER BY p.paid_at DESC, p.id DESC`
      )
      .all(client.id));
    const invoices = (await D.db
      .prepare('SELECT * FROM invoices WHERE client_id = ? ORDER BY id DESC')
      .all(client.id));
    const money = (await D.clientMoney(client.id));

    const body = `<div class="stats">
      ${UI.stat({ label: 'Total orders', value: String(orders.length), hint: `${orders.filter((o) => U.COMPLETED_STATUSES.includes(o.status)).length} delivered or completed`, icon: 'orders' })}
      ${UI.stat({ label: 'Invoiced', value: U.money(money.total), hint: `${invoices.length} invoice(s)`, icon: 'invoices' })}
      ${UI.stat({ label: 'Paid', value: U.money(money.paid), hint: `${payments.filter((p) => p.status === 'success').length} payment(s)`, icon: 'payments', tone: 'green' })}
      ${UI.stat({ label: 'Pending', value: U.money(Math.max(money.due, 0)), hint: money.due > 0 ? 'Balance to collect' : 'Nothing due', icon: 'clock', tone: money.due > 0 ? 'amber' : '' })}
    </div>
    <div class="grid grid-main">
      ${UI.card({
        title: 'Client details',
        actions: `<a class="btn btn-secondary btn-sm" href="/admin/clients/${client.id}/edit">Edit</a>
                  <a class="btn btn-primary btn-sm" href="/admin/orders/new?client_id=${client.id}">${UI.icon('plus')} New order</a>`,
        body: `${UI.kv([
          ['Client ID', `<span class="mono">${esc(client.code)}</span>`],
          ['Mobile', client.mobile ? esc(client.mobile) : '<span class="muted">Not added</span>'],
          ['Email', client.email ? esc(client.email) : '<span class="muted">Not added</span>'],
          ['Lead source', `<span class="badge badge-gold">${esc(client.lead_source)}</span>`],
          ['Registered', U.fmtDate(client.created_at)],
          ['Billing address', client.billing_address ? esc(client.billing_address) : '<span class="muted">Not added</span>'],
        ])}
        ${client.notes ? `<div class="divider"></div><p class="small muted">${esc(client.notes)}</p>` : ''}
        <div class="divider"></div>
        <div class="inline-actions">
          ${client.mobile ? `<a class="btn btn-secondary btn-sm" href="${UI.waLink(client.mobile, `Hello ${client.name}, this is ${D.getSetting('company_name')}.`)}" target="_blank" rel="noopener">${UI.icon('whatsapp')} WhatsApp</a>` : ''}
          ${client.email ? `<a class="btn btn-secondary btn-sm" href="mailto:${esc(client.email)}">Email</a>` : ''}
        </div>`,
      })}
      ${UI.card({
        title: 'Payment history',
        subtitle: 'Every payment and refund for this client',
        body: UI.table({
          columns: [{ label: 'Date' }, { label: 'Order' }, { label: 'Method' }, { label: 'Reference' }, { label: 'Amount', align: 'right' }, { label: 'Receipt' }],
          rows: payments.map((p) => [
            `<span class="small nowrap">${U.fmtDate(p.paid_at)}</span>`,
            `<a class="row-link" href="/admin/orders/${p.order_id}">${esc(p.order_code)}</a>`,
            `${esc(p.method)}${p.status !== 'success' ? ` <span class="badge badge-red">${esc(p.status)}</span>` : ''}`,
            `<span class="mono small">${esc(p.reference || p.gateway_txn_id || '—')}</span>`,
            `<span class="num">${p.kind === 'refund' ? '-' : ''}${U.money(p.amount_paise)}</span>`,
            p.receipt_id ? `<a class="btn btn-quiet btn-sm" href="/admin/receipts/${p.receipt_id}/pdf">PDF</a>` : '<span class="muted small">—</span>',
          ]),
          empty: 'No payments yet.',
        }),
      })}
    </div>
    <div class="grid grid-main mt-2">
      ${UI.card({
        title: 'Orders',
        body: UI.table({
          columns: [{ label: 'Order' }, { label: 'Status' }, { label: 'Total', align: 'right' }, { label: 'Paid', align: 'right' }, { label: 'Due', align: 'right' }],
          rows: orders.map((o) => {
            const total = Number(o.invoice_total || o.total_paise || 0);
            return [
              `<a class="row-link" href="/admin/orders/${o.id}">${esc(o.title)}</a><span class="cell-sub">${esc(o.code)} · ${U.fmtDate(o.order_date)}</span>`,
              UI.statusBadge(o.status),
              `<span class="num">${U.money(total)}</span>`,
              `<span class="num">${U.money(o.paid)}</span>`,
              `<span class="num">${U.money(Math.max(total - Number(o.paid), 0))}</span>`,
            ];
          }),
          empty: 'No orders for this client yet.',
        }),
      })}
      ${UI.card({
        title: 'Invoices',
        body: UI.table({
          columns: [{ label: 'Invoice' }, { label: 'Date' }, { label: 'Total', align: 'right' }],
          rows: invoices.map((i) => [
            `<a class="row-link" href="/admin/invoices/${i.id}">${esc(i.number)}</a>`,
            `<span class="small muted">${U.fmtDate(i.invoice_date)}</span>`,
            `<span class="num">${U.money(i.total_paise)}</span>`,
          ]),
          empty: 'No invoices yet.',
        }),
      })}
    </div>`;

    return R.html(
      UI.layout({
        title: client.name,
        subtitle: `${client.code} · ${client.lead_source} · registered ${U.fmtDate(client.created_at)}`,
        active: 'clients',
        admin: ctx.admin,
        csrf: ctx.csrf,
        flash: ctx.flash,
        body,
      })
    );
  },
});

routes.push({
  method: 'GET',
  pattern: /^\/admin\/clients\/(?<id>\d+)\/edit$/,
  auth: true,
  perm: 'clients',
  handler: async (ctx) => {
    const client = (await D.db.prepare('SELECT * FROM clients WHERE id = ?').get(Number(ctx.params.id)));
    if (!client) throw new U.HttpError(404, 'Client not found');
    return R.html(
      UI.layout({
        title: `Edit ${client.name}`,
        subtitle: client.code,
        active: 'clients',
        admin: ctx.admin,
        csrf: ctx.csrf,
        flash: ctx.flash,
        body: UI.card({ title: 'Client details', body: clientForm(ctx, client) }),
      })
    );
  },
});

routes.push({
  method: 'POST',
  pattern: /^\/admin\/clients\/(?<id>\d+)$/,
  auth: true,
  perm: 'clients',
  handler: async (ctx) => {
    const id = Number(ctx.params.id);
    const client = (await D.db.prepare('SELECT * FROM clients WHERE id = ?').get(id));
    if (!client) throw new U.HttpError(404, 'Client not found');
    const f = ctx.fields;
    const name = U.str(f.name, 120);
    if (!name) return R.redirect(`/admin/clients/${id}/edit`, { type: 'error', message: 'Full name is required.' });
    const email = U.str(f.email, 160).toLowerCase();
    if (email && !U.isEmail(email)) {
      return R.redirect(`/admin/clients/${id}/edit`, { type: 'error', message: 'That email address does not look right.' });
    }
    (await D.db
      .prepare(
        `UPDATE clients SET name=?, mobile=?, email=?, billing_address=?, lead_source=?, notes=?, updated_at=? WHERE id=?`
      )
      .run(
        name,
        U.cleanMobile(f.mobile),
        email,
        U.str(f.billing_address, 600),
        U.LEAD_SOURCES.includes(f.lead_source) ? f.lead_source : 'Other',
        U.str(f.notes, 1000),
        U.istStamp(),
        id
      ));
    (await D.logActivity({
      adminId: ctx.admin.id,
      actor: ctx.admin.email,
      action: 'client.updated',
      entity: 'client',
      entityId: id,
      detail: name,
      ip: ctx.ip,
    }));
    return R.redirect(`/admin/clients/${id}`, { type: 'ok', message: 'Client updated.' });
  },
});

routes.push({
  method: 'POST',
  pattern: /^\/admin\/clients\/(?<id>\d+)\/delete$/,
  auth: true,
  perm: 'clients',
  handler: async (ctx) => {
    if (!P.canDelete(ctx.admin)) {
      return R.redirect(`/admin/clients/${ctx.params.id}`, { type: 'error', message: 'Your role cannot delete clients.' });
    }
    const id = Number(ctx.params.id);
    const orders = (await D.db.prepare('SELECT COUNT(*) AS c FROM orders WHERE client_id = ?').get(id)).c;
    if (Number(orders) > 0) {
      return R.redirect(`/admin/clients/${id}`, {
        type: 'error',
        message: `This client has ${orders} order(s). Cancel or reassign them before deleting.`,
      });
    }
    const client = (await D.db.prepare('SELECT * FROM clients WHERE id = ?').get(id));
    if (!client) throw new U.HttpError(404, 'Client not found');
    (await D.db.prepare('DELETE FROM clients WHERE id = ?').run(id));
    (await D.logActivity({
      adminId: ctx.admin.id,
      actor: ctx.admin.email,
      action: 'client.deleted',
      entity: 'client',
      entityId: id,
      detail: `${client.code} · ${client.name}`,
      ip: ctx.ip,
    }));
    return R.redirect('/admin/clients', { type: 'ok', message: `${client.name} deleted.` });
  },
});

/* ----------------------------------------------------------------- leads */

routes.push({
  method: 'GET',
  pattern: /^\/admin\/leads$/,
  auth: true,
  perm: 'leads',
  handler: async (ctx) => {
    const status = U.str(ctx.query.get('status'), 20);
    const source = U.str(ctx.query.get('source'), 40);
    const where = [];
    const args = [];
    if (status) {
      where.push('status = ?');
      args.push(status);
    }
    if (source) {
      where.push('source = ?');
      args.push(source);
    }
    const clause = where.length ? ` WHERE ${where.join(' AND ')}` : '';
    const leads = (await D.db.prepare(`SELECT * FROM leads${clause} ORDER BY (follow_up_on IS NULL), follow_up_on, id DESC`).all(...args));
    const counts = (await D.db.prepare('SELECT status, COUNT(*) AS c FROM leads GROUP BY status').all());
    const countMap = Object.fromEntries(counts.map((r) => [r.status, Number(r.c)]));

    const body = `<div class="toolbar">
        <div class="chip-row">
          <a class="chip ${!status ? 'is-active' : ''}" href="/admin/leads">All (${Object.values(countMap).reduce((a, b) => a + b, 0)})</a>
          ${U.LEAD_STATUSES.map(
            (s) =>
              `<a class="chip ${status === s ? 'is-active' : ''}" href="/admin/leads?status=${s}">${s} (${countMap[s] || 0})</a>`
          ).join('')}
        </div>
      </div>
      <div class="grid grid-main">
        ${UI.card({
          title: `${leads.length} lead${leads.length === 1 ? '' : 's'}`,
          subtitle: 'Prospects you are tracking, separate from confirmed clients',
          body: UI.table({
            columns: [{ label: 'Lead' }, { label: 'Source' }, { label: 'Status' }, { label: 'Follow up' }, { label: '' }],
            rows: leads.map(
              (l) => [
                `<span class="cell-strong">${esc(l.name)}</span><span class="cell-sub">${esc(l.contact || 'No contact')}</span>`,
                `<span class="badge badge-gold">${esc(l.source)}</span>`,
                `<span class="badge badge-${l.status === 'won' ? 'green' : l.status === 'lost' ? 'red' : l.status === 'quoted' ? 'blue' : 'muted'}">${esc(l.status)}</span>`,
                l.follow_up_on ? U.fmtDate(l.follow_up_on) : '<span class="muted">—</span>',
                `<form method="post" action="/admin/leads/${l.id}/convert" class="inline-actions">
                   ${UI.csrfInput(ctx.csrf)}
                   <button class="btn btn-quiet btn-sm" type="submit">Convert to client</button>
                 </form>`,
              ]
            ),
            empty: 'No leads yet. Add one on the right.',
          }),
        })}
        ${UI.card({
          title: 'Add a lead',
          subtitle: 'A prospect before they become a client',
          body: `<form method="post" action="/admin/leads">
            ${UI.csrfInput(ctx.csrf)}
            ${UI.field({ label: 'Name', name: 'name', required: true })}
            ${UI.field({ label: 'Contact (mobile or email)', name: 'contact' })}
            ${UI.select({ label: 'Source', name: 'source', value: 'WhatsApp', options: U.LEAD_SOURCES })}
            ${UI.select({ label: 'Status', name: 'status', value: 'new', options: U.LEAD_STATUSES })}
            ${UI.field({ label: 'Follow up on', name: 'follow_up_on', type: 'date' })}
            ${UI.textarea({ label: 'Notes', name: 'notes', rows: 2 })}
            <div class="form-actions"><button class="btn btn-primary" type="submit">Add lead</button></div>
          </form>`,
        })}
      </div>
      ${UI.card({
        title: 'Update a lead',
        subtitle: 'Change status or notes as the conversation moves',
        body: leads.length
          ? leads
              .map(
                (l) => `<form method="post" action="/admin/leads/${l.id}" class="mb-2" style="border:1px solid var(--line);border-radius:12px;padding:12px">
              ${UI.csrfInput(ctx.csrf)}
              <div class="form-grid">
                <div><strong>${esc(l.name)}</strong><span class="cell-sub">${esc(l.contact || 'No contact')} · added ${U.fmtDate(l.created_at)}</span></div>
                <div class="inline-actions">
                  <select class="input" name="status" style="width:auto">
                    ${U.LEAD_STATUSES.map((s) => `<option value="${s}" ${s === l.status ? 'selected' : ''}>${s}</option>`).join('')}
                  </select>
                  <input class="input" type="date" name="follow_up_on" value="${esc(l.follow_up_on || '')}" style="width:auto">
                  <button class="btn btn-secondary btn-sm" type="submit">Save</button>
                </div>
                <div class="span-2"><input class="input" name="notes" value="${esc(l.notes || '')}" placeholder="Notes"></div>
              </div>
            </form>`
              )
              .join('')
          : '<div class="empty"><p>Nothing to update yet.</p></div>',
      })}`;

    return R.html(
      UI.layout({
        title: 'Leads',
        subtitle: 'Track prospects and where they came from',
        active: 'leads',
        admin: ctx.admin,
        csrf: ctx.csrf,
        flash: ctx.flash,
        body,
      })
    );
  },
});

routes.push({
  method: 'POST',
  pattern: /^\/admin\/leads$/,
  auth: true,
  perm: 'leads',
  handler: async (ctx) => {
    const f = ctx.fields;
    const name = U.str(f.name, 120);
    if (!name) return R.redirect('/admin/leads', { type: 'error', message: 'A lead needs a name.' });
    const now = U.istStamp();
    const info = (await D.db
      .prepare('INSERT INTO leads(name, contact, source, status, notes, follow_up_on, created_at, updated_at) VALUES(?,?,?,?,?,?,?,?)')
      .run(
        name,
        U.str(f.contact, 120),
        U.LEAD_SOURCES.includes(f.source) ? f.source : 'Other',
        U.LEAD_STATUSES.includes(f.status) ? f.status : 'new',
        U.str(f.notes, 800),
        U.isDateStr(f.follow_up_on) ? f.follow_up_on : null,
        now,
        now
      ));
    (await D.logActivity({
      adminId: ctx.admin.id,
      actor: ctx.admin.email,
      action: 'lead.created',
      entity: 'lead',
      entityId: Number(info.lastInsertRowid),
      detail: name,
      ip: ctx.ip,
    }));
    return R.redirect('/admin/leads', { type: 'ok', message: `${name} added to leads.` });
  },
});

routes.push({
  method: 'POST',
  pattern: /^\/admin\/leads\/(?<id>\d+)$/,
  auth: true,
  perm: 'leads',
  handler: async (ctx) => {
    const id = Number(ctx.params.id);
    const lead = (await D.db.prepare('SELECT * FROM leads WHERE id = ?').get(id));
    if (!lead) throw new U.HttpError(404, 'Lead not found');
    const f = ctx.fields;
    (await D.db
      .prepare('UPDATE leads SET status=?, notes=?, follow_up_on=?, updated_at=? WHERE id=?')
      .run(
        U.LEAD_STATUSES.includes(f.status) ? f.status : lead.status,
        U.str(f.notes, 800),
        U.isDateStr(f.follow_up_on) ? f.follow_up_on : null,
        U.istStamp(),
        id
      ));
    (await D.logActivity({
      adminId: ctx.admin.id,
      actor: ctx.admin.email,
      action: 'lead.updated',
      entity: 'lead',
      entityId: id,
      detail: `status ${f.status}`,
      ip: ctx.ip,
    }));
    return R.redirect('/admin/leads', { type: 'ok', message: 'Lead updated.' });
  },
});

routes.push({
  method: 'POST',
  pattern: /^\/admin\/leads\/(?<id>\d+)\/convert$/,
  auth: true,
  perm: 'leads',
  handler: async (ctx) => {
    const id = Number(ctx.params.id);
    const lead = (await D.db.prepare('SELECT * FROM leads WHERE id = ?').get(id));
    if (!lead) throw new U.HttpError(404, 'Lead not found');
    if (lead.client_id) return R.redirect(`/admin/clients/${lead.client_id}`, { type: 'info', message: 'That lead is already a client.' });
    const contact = String(lead.contact || '');
    const isPhone = /^[+\d][\d\s-]{6,}$/.test(contact);
    const code = (await D.nextClientCode());
    const now = U.istStamp();
    const info = (await D.db
      .prepare('INSERT INTO clients(code, name, mobile, email, lead_source, notes, created_at, updated_at) VALUES(?,?,?,?,?,?,?,?)')
      .run(
        code,
        lead.name,
        isPhone ? U.cleanMobile(contact) : '',
        U.isEmail(contact) ? contact.toLowerCase() : '',
        lead.source,
        lead.notes || '',
        now,
        now
      ));
    const clientId = Number(info.lastInsertRowid);
    (await D.db.prepare("UPDATE leads SET client_id = ?, status = 'won', updated_at = ? WHERE id = ?").run(clientId, now, id));
    (await D.logActivity({
      adminId: ctx.admin.id,
      actor: ctx.admin.email,
      action: 'lead.converted',
      entity: 'lead',
      entityId: id,
      detail: `${lead.name} → ${code}`,
      ip: ctx.ip,
    }));
    return R.redirect(`/admin/clients/${clientId}`, { type: 'ok', message: `${lead.name} is now client ${code}.` });
  },
});

module.exports = routes;
