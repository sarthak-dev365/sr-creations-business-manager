'use strict';

// Response helpers so route modules stay declarative.

function html(body, opts = {}) {
  return { type: 'html', body, status: opts.status || 200, cookies: opts.cookies };
}

function redirect(to, flash, opts = {}) {
  return { type: 'redirect', to, flash, cookies: opts.cookies, status: opts.status || 302 };
}

function file(buffer, filename, contentType, opts = {}) {
  return {
    type: 'file',
    buffer,
    filename,
    contentType,
    inline: Boolean(opts.inline),
    status: opts.status || 200,
    cookies: opts.cookies,
  };
}

function json(data, opts = {}) {
  return { type: 'json', data, status: opts.status || 200, cookies: opts.cookies };
}

module.exports = { html, redirect, file, json };
