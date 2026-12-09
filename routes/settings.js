'use strict';

// Business settings (owner only), database backup, and team management.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const D = require('../lib/db');
const A = require('../lib/auth');
const U = require('../lib/util');
const UI = require('../lib/ui');
const P = require('../lib/perm');
const R = require('../lib/respond');
const QR = require('../lib/qr');
const GW = require('../lib/gateway');

const { esc } = U;
const routes = [];

/* --------------------------------------------------------------- settings */

routes.push({
  method: 'GET',
  pattern: /^\/admin\/settings$/,
  auth: true,
  ownerOnly: true,
  handler: async (ctx) => {
    const s = D.allSettings();
    const qr = QR.qrInfo();
    const gw = GW.status();
    const dbSize = (await D.dbFileSize());

    const body = `<div class="grid grid-main">
      ${UI.card({
        title: 'Business details',
        subtitle: 'Printed on every invoice, receipt and client page',
        body: `<form method="post" action="/admin/settings">
          ${UI.csrfInput(ctx.csrf)}
          <div class="form-grid">
            ${UI.field({ label: 'Company name', name: 'company_name', value: s.company_name })}
            ${UI.field({ label: 'Tagline', name: 'company_tagline', value: s.company_tagline })}
            ${UI.field({ label: 'Phone', name: 'company_phone', value: s.company_phone })}
            ${UI.field({ label: 'Email', name: 'company_email', value: s.company_email })}
            <div class="span-2">${UI.textarea({ label: 'Address', name: 'company_address', value: s.company_address, rows: 2 })}</div>
            ${UI.field({ label: 'GSTIN', name: 'company_gstin', value: s.company_gstin })}
            ${UI.field({ label: 'Website', name: 'company_website', value: s.company_website })}
            ${UI.field({ label: 'UPI ID shown on invoices', name: 'upi_id', value: s.upi_id, hint: 'Read from your QR at startup. Edit only if you know the exact ID.' })}
            ${UI.field({ label: 'Default GST %', name: 'default_gst_rate', value: s.default_gst_rate })}
            ${UI.field({ label: 'Invoice prefix', name: 'invoice_prefix', value: s.invoice_prefix })}
            ${UI.field({ label: 'Receipt prefix', name: 'receipt_prefix', value: s.receipt_prefix })}
            ${UI.field({ label: 'Client ID prefix', name: 'client_prefix', value: s.client_prefix })}
            ${UI.field({ label: 'Order ID prefix', name: 'order_prefix', value: s.order_prefix })}
            <div class="span-2">${UI.textarea({ label: 'Invoice notes', name: 'invoice_notes', value: s.invoice_notes, rows: 2 })}</div>
            <div class="span-2">${UI.textarea({ label: 'Invoice terms', name: 'invoice_terms', value: s.invoice_terms, rows: 2 })}</div>
          </div>
          <div class="form-actions"><button class="btn btn-primary" type="submit">Save settings</button></div>
        </form>`,
      })}
      <div>
        ${UI.card({
          title: 'Official UPI QR',
          subtitle: qr.decoded ? 'Stored byte for byte, decoded cleanly' : 'Stored byte for byte',
          body: `<div style="display:flex;gap:16px;flex-wrap:wrap;align-items:flex-start">
            <span class="qr-frame"><img src="/qr/upi-qr-original.jpg" alt="SR Creations UPI QR code" width="190" height="176"></span>
            <div style="flex:1;min-width:170px">
              ${
                qr.decoded
                  ? `<div class="doc-label">UPI ID read from the QR</div>
                     <div class="copy-row"><span class="copy-value" id="upi-id">${esc(qr.upiId)}</span>
                     <button class="btn btn-secondary btn-sm" type="button" data-copy="#upi-id">Copy</button></div>`
                  : `<div class="pill-note warn">${UI.icon('clock')}<span>The QR image did not decode to a UPI payload, so the UPI ID is not shown anywhere in the app. The QR itself is still displayed and downloadable exactly as uploaded.</span></div>`
              }
              <div class="small muted mt-1">Image ${qr.width}×${qr.height}px · ${U.bytesLabel(qr.bytes)}<br>
              <span class="mono">/qr/upi-qr-original.jpg</span></div>
              <div class="inline-actions mt-1">
                <a class="btn btn-secondary btn-sm" href="/qr/upi-qr-original.jpg" download>Download QR</a>
              </div>
            </div>
          </div>
          <div class="divider"></div>
          <p class="small muted">This file is never modified, redrawn or re-encoded. To replace it, overwrite
          <span class="mono">public/qr/upi-qr-original.jpg</span> with your own file and restart the app.</p>`,
        })}
        ${UI.card({
          title: 'ReservePay gateway',
          subtitle: gw.connected ? (gw.sandbox ? 'Configured, test mode' : 'Configured, live mode') : 'Not connected',
          cls: 'mt-2',
          body: `${gw.connected ? '' : `<div class="pill-note warn">${UI.icon('clock')}<span><strong>Not connected.</strong> Online card/UPI checkout is switched off until credentials are added. Clients can still pay by scanning your QR, and you can record the payment with its reference. Nothing marks a payment paid automatically without a verified webhook.</span></div>`}
          <div class="mt-1">
            <div class="doc-label">Environment values</div>
            ${[
              ['RESERVEPAY_BASE_URL', 'API base URL from ReservePay'],
              ['RESERVEPAY_CHECKOUT_PATH', 'Checkout endpoint path from their docs'],
              ['RESERVEPAY_MERCHANT_ID', 'Merchant ID'],
              ['RESERVEPAY_API_KEY', 'API key'],
              ['RESERVEPAY_API_SECRET', 'API secret'],
              ['RESERVEPAY_WEBHOOK_SECRET', 'Webhook signing secret'],
            ]
              .map(
                ([key, hint]) => `<div class="small" style="display:flex;gap:8px;padding:5px 0;border-bottom:1px solid var(--line-soft)">
                  <span style="width:16px">${process.env[key] ? '✅' : '⬜'}</span>
                  <span class="mono" style="flex:1">${key}</span>
                  <span class="muted">${esc(hint)}</span>
                </div>`
              )
              .join('')}
          </div>
          <div class="divider"></div>
          <div class="doc-label">Webhook URL to register with ReservePay</div>
          <div class="link-box"><input id="webhook-url" value="${esc(`${ctx.baseUrl}/api/webhooks/reservepay`)}" readonly data-select>
            <button class="btn btn-secondary btn-sm" type="button" data-copy="#webhook-url">Copy</button></div>
          <p class="small muted mt-1">Mode: <span class="mono">RESERVEPAY_SANDBOX</span> must be <span class="mono">true</span> for test mode.
          Live money only moves when <span class="mono">RESERVEPAY_SANDBOX=false</span> and the owner has approved going live.</p>`,
        })}
      </div>
    </div>
    ${UI.card({
      title: 'Backup',
      subtitle: 'A consistent copy of the SQLite database',
      cls: 'mt-2',
      body: `<p class="small muted">Database file: <span class="mono">${esc(D.DB_PATH)}</span> · ${U.bytesLabel(dbSize)}.
        Download a copy any time. Keep it somewhere safe; it contains client and financial data.</p>
        <div class="form-actions"><a class="btn btn-secondary" href="/admin/backup">${UI.icon('download')} Download database backup</a>
        <span class="form-note">Uploaded files are stored in <span class="mono">${esc(D.UPLOAD_DIR)}</span> and are not inside the database.</span></div>`,
    })}`;

    return R.html(
      UI.layout({
        title: 'Settings',
        subtitle: 'Owner-only: business details, payment settings and backups',
        active: 'settings',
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
  pattern: /^\/admin\/settings$/,
  auth: true,
  ownerOnly: true,
  handler: async (ctx) => {
    const allowed = [
      'company_name',
      'company_tagline',
      'company_phone',
      'company_email',
      'company_address',
      'company_gstin',
      'company_website',
      'upi_id',
      'default_gst_rate',
      'invoice_prefix',
      'receipt_prefix',
      'client_prefix',
      'order_prefix',
      'invoice_notes',
      'invoice_terms',
    ];
    for (const key of allowed) {
      if (ctx.fields[key] !== undefined) (await D.setSetting(key, U.str(ctx.fields[key], 600)));
    }
    (await D.logActivity({
      adminId: ctx.admin.id,
      actor: ctx.admin.email,
      action: 'settings.updated',
      entity: 'settings',
      detail: 'Business settings saved',
      ip: ctx.ip,
    }));
    return R.redirect('/admin/settings', { type: 'ok', message: 'Settings saved.' });
  },
});

routes.push({
  method: 'GET',
  pattern: /^\/admin\/backup$/,
  auth: true,
  ownerOnly: true,
  handler: async (ctx) => {
    const tmp = path.join(os.tmpdir(), `srcreations-backup-${Date.now()}.db`);
    (await D.backupTo(tmp));
    const buffer = fs.readFileSync(tmp);
    try {
      fs.unlinkSync(tmp);
    } catch (_) {
      /* ignore */
    }
    (await D.logActivity({
      adminId: ctx.admin.id,
      actor: ctx.admin.email,
      action: 'backup.downloaded',
      entity: 'database',
      detail: U.bytesLabel(buffer.length),
      ip: ctx.ip,
    }));
    return R.file(buffer, `srcreations-backup-${U.istDate()}.db`, 'application/octet-stream');
  },
});

/* ------------------------------------------------------------------- team */

function teamForm(ctx, admin = {}, { isEdit = false } = {}) {
  const perms = P.permissionsOf(admin);
  return `<form method="post" action="${isEdit ? `/admin/team/${admin.id}` : '/admin/team'}">
    ${UI.csrfInput(ctx.csrf)}
    <div class="form-grid">
      ${UI.field({ label: 'Name', name: 'name', value: admin.name || '', required: !isEdit })}
      ${UI.field({ label: 'Email', name: 'email', type: 'email', value: admin.email || '', required: !isEdit })}
      ${UI.select({
        label: 'Role',
        name: 'role',
        value: admin.role || 'employee',
        options: [
          ['admin', 'Admin - all modules except settings and team'],
          ['employee', 'Employee - only the modules you tick'],
          ...(admin.role === 'owner' ? [['owner', 'Owner - full control']] : []),
        ],
        hint: 'Only the owner controls financial settings, the payment gateway and permissions.',
      })}
      <div class="field">
        <span class="field-label">${isEdit ? 'Reset password' : 'Password'}${isEdit ? '' : ' <em>*</em>'}</span>
        <input class="input" type="password" name="password" ${isEdit ? '' : 'required'} minlength="10" autocomplete="new-password">
        <span class="field-hint">${isEdit ? 'Leave blank to keep the current password.' : 'At least 10 characters with a letter and a number.'}</span>
      </div>
    </div>
    <fieldset class="mt-2">
      <legend>Modules for an employee</legend>
      <div class="check-grid">
        ${U.MODULES.filter(([k]) => k !== 'settings' && k !== 'team')
          .map(
            ([key, label]) => `<label class="check"><input type="checkbox" name="perms" value="${key}" ${
              perms.includes(key) ? 'checked' : ''
            }> ${esc(label)}</label>`
          )
          .join('')}
      </div>
      <p class="field-hint mt-1">Ignored for admins (they get every module except settings and team) and for the owner (everything).</p>
    </fieldset>
    <div class="form-actions"><button class="btn btn-primary" type="submit">${isEdit ? 'Save member' : 'Create member'}</button>
      <a class="btn btn-quiet" href="/admin/team">Cancel</a></div>
  </form>`;
}

routes.push({
  method: 'GET',
  pattern: /^\/admin\/team$/,
  auth: true,
  ownerOnly: true,
  handler: async (ctx) => {
    const admins = (await D.db.prepare('SELECT * FROM admins ORDER BY id').all());
    const body = `${UI.card({
      title: 'Team members',
      subtitle: 'Only the owner can add people or change permissions',
      body: UI.table({
        columns: [{ label: 'Name' }, { label: 'Email' }, { label: 'Role' }, { label: 'Modules' }, { label: 'Last sign-in' }, { label: '' }],
        rows: admins.map((a) => [
          `<span class="cell-strong">${esc(a.name)}</span>`,
          `<span class="small muted">${esc(a.email)}</span>`,
          `<span class="badge badge-${a.role === 'owner' ? 'gold' : a.role === 'admin' ? 'blue' : 'muted'}">${esc(a.role)}</span>`,
          `<span class="small muted">${esc(P.permissionsOf(a).length)} of ${U.MODULES.length}</span>`,
          `<span class="small muted">${a.last_login_at ? U.fmtStamp(a.last_login_at) : 'Never'}</span>`,
          `<span class="inline-actions">
            <a class="btn btn-quiet btn-sm" href="/admin/team/${a.id}">Edit</a>
            ${
              a.role !== 'owner' && a.id !== ctx.admin.id
                ? `<form method="post" action="/admin/team/${a.id}/delete">${UI.csrfInput(ctx.csrf)}
                   <button class="btn btn-quiet btn-sm" type="submit" data-confirm="Remove this team member?">Remove</button></form>`
                : ''
            }
          </span>`,
        ]),
        empty: 'No team members.',
      }),
    })}
    ${UI.card({ title: 'Add a team member', cls: 'mt-2', body: teamForm(ctx) })}`;
    return R.html(
      UI.layout({
        title: 'Team',
        subtitle: 'Owner, admins and employees',
        active: 'settings',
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
  pattern: /^\/admin\/team$/,
  auth: true,
  ownerOnly: true,
  handler: async (ctx) => {
    const f = ctx.fields;
    try {
      const name = U.str(f.name, 80);
      const email = U.str(f.email, 160).toLowerCase();
      U.require_({ Name: name, Email: email, Password: f.password });
      if (!U.isEmail(email)) throw new U.HttpError(400, 'That email address does not look right.');
      const problem = A.passwordProblem(f.password);
      if (problem) throw new U.HttpError(400, problem);
      const role = f.role === 'admin' ? 'admin' : 'employee';
      const perms = [].concat(f.perms || []).filter((p) => U.MODULES.some(([k]) => k === p));
      (await D.db
        .prepare('INSERT INTO admins(name, email, password_hash, role, permissions, created_at) VALUES(?,?,?,?,?,?)')
        .run(name, email, A.hashPassword(f.password), role, JSON.stringify(perms), U.istStamp()));
      (await D.logActivity({
        adminId: ctx.admin.id,
        actor: ctx.admin.email,
        action: 'team.member_created',
        entity: 'admin',
        detail: `${name} · ${email} · ${role}`,
        ip: ctx.ip,
      }));
      return R.redirect('/admin/team', { type: 'ok', message: `${name} can now sign in.` });
    } catch (err) {
      const msg = /UNIQUE/.test(err.message) ? 'That email is already used by another team member.' : err.message;
      return R.redirect('/admin/team', { type: 'error', message: msg });
    }
  },
});

routes.push({
  method: 'GET',
  pattern: /^\/admin\/team\/(?<id>\d+)$/,
  auth: true,
  ownerOnly: true,
  handler: async (ctx) => {
    const admin = (await D.db.prepare('SELECT * FROM admins WHERE id = ?').get(Number(ctx.params.id)));
    if (!admin) throw new U.HttpError(404, 'Team member not found');
    return R.html(
      UI.layout({
        title: `Edit ${admin.name}`,
        subtitle: admin.email,
        active: 'settings',
        admin: ctx.admin,
        csrf: ctx.csrf,
        flash: ctx.flash,
        body: UI.card({ title: 'Team member', body: teamForm(ctx, admin, { isEdit: true }) }),
      })
    );
  },
});

routes.push({
  method: 'POST',
  pattern: /^\/admin\/team\/(?<id>\d+)$/,
  auth: true,
  ownerOnly: true,
  handler: async (ctx) => {
    const id = Number(ctx.params.id);
    const admin = (await D.db.prepare('SELECT * FROM admins WHERE id = ?').get(id));
    if (!admin) throw new U.HttpError(404, 'Team member not found');
    const f = ctx.fields;
    try {
      if (admin.role === 'owner' && f.role !== 'owner') {
        throw new U.HttpError(400, 'The owner account cannot be demoted. Create another owner first if you need to hand over.');
      }
      const role = admin.role === 'owner' ? 'owner' : f.role === 'admin' ? 'admin' : 'employee';
      const perms = [].concat(f.perms || []).filter((p) => U.MODULES.some(([k]) => k === p));
      (await D.db.prepare('UPDATE admins SET name=?, email=?, role=?, permissions=? WHERE id=?').run(
        U.str(f.name, 80) || admin.name,
        U.str(f.email, 160).toLowerCase() || admin.email,
        role,
        JSON.stringify(perms),
        id
      ));
      if (String(f.password || '').trim()) {
        const problem = A.passwordProblem(f.password);
        if (problem) throw new U.HttpError(400, problem);
        (await D.db.prepare('UPDATE admins SET password_hash = ? WHERE id = ?').run(A.hashPassword(f.password), id));
        (await D.db.prepare('DELETE FROM sessions WHERE admin_id = ?').run(id));
      }
      (await D.logActivity({
        adminId: ctx.admin.id,
        actor: ctx.admin.email,
        action: 'team.member_updated',
        entity: 'admin',
        entityId: id,
        detail: `${f.name || admin.name} · ${role}`,
        ip: ctx.ip,
      }));
      return R.redirect('/admin/team', { type: 'ok', message: 'Team member updated.' });
    } catch (err) {
      return R.redirect(`/admin/team/${id}`, { type: 'error', message: err.message });
    }
  },
});

routes.push({
  method: 'POST',
  pattern: /^\/admin\/team\/(?<id>\d+)\/delete$/,
  auth: true,
  ownerOnly: true,
  handler: async (ctx) => {
    const id = Number(ctx.params.id);
    if (id === ctx.admin.id) return R.redirect('/admin/team', { type: 'error', message: 'You cannot remove your own account.' });
    const admin = (await D.db.prepare('SELECT * FROM admins WHERE id = ?').get(id));
    if (!admin) throw new U.HttpError(404, 'Team member not found');
    if (admin.role === 'owner') {
      const owners = Number((await D.db.prepare("SELECT COUNT(*) AS c FROM admins WHERE role='owner'").get()).c);
      if (owners <= 1) return R.redirect('/admin/team', { type: 'error', message: 'Keep at least one owner account.' });
    }
    (await D.db.prepare('DELETE FROM admins WHERE id = ?').run(id));
    (await D.logActivity({
      adminId: ctx.admin.id,
      actor: ctx.admin.email,
      action: 'team.member_removed',
      entity: 'admin',
      entityId: id,
      detail: `${admin.name} · ${admin.email}`,
      ip: ctx.ip,
    }));
    return R.redirect('/admin/team', { type: 'ok', message: 'Team member removed.' });
  },
});

module.exports = routes;
