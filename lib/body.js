'use strict';

// Request body parsing: urlencoded forms and multipart/form-data uploads,
// with hard size limits. No third-party parser.

const U = require('./util');

const MAX_BODY = 1 * 1024 * 1024; // forms
const MAX_UPLOAD = 25 * 1024 * 1024; // one file
const MAX_TOTAL = 60 * 1024 * 1024; // whole request

function readRaw(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(new U.HttpError(413, 'That upload is too large. Files are limited to 25 MB each.'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function parseUrlEncoded(buf) {
  const params = new URLSearchParams(buf.toString('utf8'));
  const out = {};
  for (const [k, v] of params) {
    if (k in out) {
      out[k] = [].concat(out[k], v);
    } else {
      out[k] = v;
    }
  }
  return out;
}

function parseMultipart(buf, boundary) {
  const fields = {};
  const files = [];
  const delimiter = Buffer.from(`--${boundary}`);
  let index = buf.indexOf(delimiter);
  if (index < 0) throw new U.HttpError(400, 'Malformed upload.');
  while (index >= 0) {
    const start = index + delimiter.length;
    // closing delimiter is followed by "--"
    if (buf.slice(start, start + 2).toString() === '--') break;
    // skip CRLF after the boundary
    let partStart = start;
    if (buf.slice(partStart, partStart + 2).toString() === '\r\n') partStart += 2;
    const nextDelim = buf.indexOf(delimiter, partStart);
    if (nextDelim < 0) break;
    let partEnd = nextDelim;
    if (buf.slice(partEnd - 2, partEnd).toString() === '\r\n') partEnd -= 2;
    const part = buf.slice(partStart, partEnd);
    const headerEnd = part.indexOf('\r\n\r\n');
    if (headerEnd >= 0) {
      const headerText = part.slice(0, headerEnd).toString('utf8');
      const data = part.slice(headerEnd + 4);
      const nameMatch = /name="([^"]*)"/i.exec(headerText);
      const fileMatch = /filename="([^"]*)"/i.exec(headerText);
      const typeMatch = /content-type:\s*([^\r\n]+)/i.exec(headerText);
      const name = nameMatch ? nameMatch[1] : '';
      if (fileMatch && fileMatch[1]) {
        if (data.length > 0) {
          files.push({
            field: name,
            filename: U.safeFileName(fileMatch[1]),
            mime: typeMatch ? typeMatch[1].trim() : 'application/octet-stream',
            data,
            size: data.length,
          });
        }
      } else if (name) {
        const value = data.toString('utf8');
        if (name in fields) fields[name] = [].concat(fields[name], value);
        else fields[name] = value;
      }
    }
    index = nextDelim;
  }
  return { fields, files };
}

/**
 * Returns { fields, files } for the request.
 * Throws HttpError(413) when over the limits, HttpError(400) when malformed.
 */
async function parseBody(req) {
  const type = String(req.headers['content-type'] || '');
  if (type.startsWith('application/x-www-form-urlencoded')) {
    const raw = await readRaw(req, MAX_BODY);
    return { fields: parseUrlEncoded(raw), files: [] };
  }
  if (type.startsWith('multipart/form-data')) {
    const boundaryMatch = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(type);
    if (!boundaryMatch) throw new U.HttpError(400, 'Malformed upload (no boundary).');
    const boundary = (boundaryMatch[1] || boundaryMatch[2]).trim();
    const raw = await readRaw(req, MAX_TOTAL);
    const parsed = parseMultipart(raw, boundary);
    const total = parsed.files.reduce((sum, f) => sum + f.size, 0);
    if (total > MAX_TOTAL) throw new U.HttpError(413, 'Those files are too large together (60 MB limit).');
    for (const f of parsed.files) {
      if (f.size > MAX_UPLOAD) throw new U.HttpError(413, `${f.filename} is larger than 25 MB.`);
    }
    return parsed;
  }
  // no body
  return { fields: {}, files: [] };
}

module.exports = { parseBody, MAX_UPLOAD, MAX_TOTAL };
