const fs = require('node:fs');
const crypto = require('node:crypto');

const MAX_BODY_BYTES = 8192;
const MAX_EMAIL_LENGTH = 254;
const MAX_FIELD_LENGTH = 120;
const MAX_URL_LENGTH = 300;
const MAX_NOTES_LENGTH = 300;
const EMAIL_REGEX = /^[A-Za-z0-9][A-Za-z0-9._%+-]*@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/;
const HTTP_URL_REGEX = /^https?:\/\/[^\s/$.?#].[^\s]*$/i;
const APPS_SCRIPT_URL_REGEX = /^https:\/\/script\.google\.com\/macros\/s\/[A-Za-z0-9_-]{20,}\/exec$/;
const REQUEST_ID_REGEX = /^[A-Za-z0-9_-]{8,80}$/;
const ALLOWED_STATUSES = new Set(['New', 'Emailed', 'Replied', 'Interview', 'Rejected']);
const RATE_LIMIT_WINDOW_MS = 60 * 1000;
const RATE_LIMIT_MAX_REQUESTS = 60;
const UPSTREAM_TIMEOUT_MS = 35000;
const DEFAULT_RETRY_DELAY_MS = 400;
const MAX_WRITE_ATTEMPTS = 3;

let writeQueueTail = Promise.resolve();

/**
 * Serializes upstream sheet writes within this Node process so concurrent
 * requests execute cleanly one-by-one without colliding on the sheet lock.
 */
function enqueueWrite(task) {
  const run = writeQueueTail.then(task, task);
  writeQueueTail = run.catch(() => {});
  return run;
}

function waitMs(ms) {
  return ms > 0 ? new Promise((resolve) => setTimeout(resolve, ms)) : Promise.resolve();
}

function loadEnvFile(envPath) {
  if (!fs.existsSync(envPath)) return;
  const content = fs.readFileSync(envPath, 'utf8');
  const lines = content.split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eqIdx = line.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = line.slice(0, eqIdx).trim();
    let value = line.slice(eqIdx + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (!Object.prototype.hasOwnProperty.call(process.env, key)) {
      process.env[key] = value;
    }
  }
}

function applySecurityHeaders(res, mode) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Permissions-Policy', 'geolocation=(), microphone=(), camera=()');
  if (mode === 'react-html') {
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'none'; style-src 'self'; script-src 'self'; connect-src 'self'; form-action 'self'; base-uri 'self'; frame-ancestors 'none'"
    );
    res.setHeader('Cache-Control', 'no-store');
  } else if (mode === 'asset') {
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
  } else {
    res.setHeader('Cache-Control', 'no-store');
  }
}

function sendJson(res, statusCode, payload) {
  applySecurityHeaders(res, 'api');
  res.statusCode = statusCode;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(JSON.stringify(payload));
}

function readRequestBody(req, maxBytes) {
  return new Promise((resolve, reject) => {
    let total = 0;
    const chunks = [];
    let aborted = false;

    req.on('data', (chunk) => {
      if (aborted) return;
      total += chunk.length;
      if (total > maxBytes) {
        aborted = true;
        const err = new Error('Payload too large');
        err.statusCode = 413;
        reject(err);
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      if (!aborted) {
        resolve(Buffer.concat(chunks).toString('utf8'));
      }
    });

    req.on('error', (err) => {
      if (!aborted) reject(err);
    });
  });
}

function parseFormPayload(rawBody, contentType) {
  const type = String(contentType || '').toLowerCase();
  if (type.includes('application/json')) {
    let parsed;
    try {
      parsed = JSON.parse(rawBody || '{}');
    } catch (_err) {
      const err = new Error('Malformed JSON payload.');
      err.statusCode = 400;
      throw err;
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      const err = new Error('JSON payload must be an object.');
      err.statusCode = 400;
      throw err;
    }
    return parsed;
  }

  if (type.includes('application/x-www-form-urlencoded') || type === '') {
    const params = new URLSearchParams(rawBody);
    const out = Object.create(null);
    for (const [k, v] of params.entries()) {
      if (k !== '__proto__' && k !== 'constructor' && k !== 'prototype') {
        out[k] = v;
      }
    }
    return out;
  }

  const err = new Error('Unsupported Content-Type.');
  err.statusCode = 415;
  throw err;
}

async function extractParsedPayload(req, maxBytes) {
  if (req.body !== undefined && req.body !== null) {
    if (typeof req.body === 'string') {
      if (Buffer.byteLength(req.body, 'utf8') > maxBytes) {
        const err = new Error('Payload too large');
        err.statusCode = 413;
        throw err;
      }
      return parseFormPayload(req.body, req.headers['content-type']);
    }
    if (typeof req.body === 'object' && !Array.isArray(req.body)) {
      const serialized = JSON.stringify(req.body);
      if (Buffer.byteLength(serialized, 'utf8') > maxBytes) {
        const err = new Error('Payload too large');
        err.statusCode = 413;
        throw err;
      }
      const out = Object.create(null);
      for (const [k, v] of Object.entries(req.body)) {
        if (k !== '__proto__' && k !== 'constructor' && k !== 'prototype') {
          out[k] = v;
        }
      }
      return out;
    }
    const err = new Error('Invalid request payload.');
    err.statusCode = 400;
    throw err;
  }

  const rawBody = await readRequestBody(req, maxBytes);
  return parseFormPayload(rawBody, req.headers['content-type']);
}

function cleanField(value, maxLen) {
  if (value === null || value === undefined || typeof value === 'object') {
    return '';
  }
  return String(value)
    .replace(/[\u0000-\u001F\u007F]+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

function normalizeLookupKey(key) {
  return String(key || '')
    .trim()
    .toLowerCase()
    .replace(/[\s_-]+/g, '');
}

function buildNormalizedPayload(data) {
  const map = Object.create(null);
  for (const [k, v] of Object.entries(data || {})) {
    const norm = normalizeLookupKey(k);
    if (norm && norm !== '__proto__' && norm !== 'constructor' && norm !== 'prototype') {
      map[norm] = v;
    }
  }
  return map;
}

function pickField(data, normMap, keys, maxLen) {
  for (const key of keys) {
    if (Object.prototype.hasOwnProperty.call(data, key)) {
      const val = cleanField(data[key], maxLen);
      if (val !== '') return val;
    }
    const norm = normalizeLookupKey(key);
    if (Object.prototype.hasOwnProperty.call(normMap, norm)) {
      const val = cleanField(normMap[norm], maxLen);
      if (val !== '') return val;
    }
  }
  return '';
}

function validateSubmission(data) {
  const normMap = buildNormalizedPayload(data);
  const honeypot = pickField(data, normMap, ['_honeypot', 'honeypot'], 100);
  if (honeypot !== '') {
    return { error: 'Invalid submission.' };
  }

  const email = pickField(data, normMap, ['Recruiter Email', 'recruiterEmail', 'email'], MAX_EMAIL_LENGTH);
  const name = pickField(data, normMap, ['Name', 'name', 'fullName'], MAX_FIELD_LENGTH);
  const role = pickField(data, normMap, ['Role', 'role'], MAX_FIELD_LENGTH);
  const company = pickField(data, normMap, ['Company', 'company'], MAX_FIELD_LENGTH);
  const location = pickField(data, normMap, ['Location', 'location'], MAX_FIELD_LENGTH);
  const marketingPerson = pickField(
    data,
    normMap,
    ['Marketing Person', 'marketingPerson', 'marketing_person'],
    MAX_FIELD_LENGTH
  );
  const rawStatus = pickField(data, normMap, ['Status', 'status'], 30) || 'New';
  const linkedinUrl = pickField(data, normMap, ['LinkedIn URL', 'linkedinUrl', 'linkedin'], MAX_URL_LENGTH);
  const notes = pickField(data, normMap, ['Notes', 'notes'], MAX_NOTES_LENGTH);

  if (!email || !EMAIL_REGEX.test(email)) {
    return { error: 'Please provide a valid Recruiter Email.' };
  }

  const missing = [];
  if (!name) missing.push('Name');
  if (!role) missing.push('Role');
  if (!company) missing.push('Company');
  if (!location) missing.push('Location');
  if (!marketingPerson) missing.push('Marketing Person');
  if (missing.length > 0) {
    return { error: `Missing required field(s): ${missing.join(', ')}.` };
  }

  if (!ALLOWED_STATUSES.has(rawStatus)) {
    return { error: 'Please select a valid recruiter status.' };
  }
  if (linkedinUrl && !HTTP_URL_REGEX.test(linkedinUrl)) {
    return { error: 'LinkedIn URL must be a valid http:// or https:// URL.' };
  }

  const rawRequestId = pickField(data, normMap, ['_requestId', 'requestId'], 80);
  const requestId = REQUEST_ID_REGEX.test(rawRequestId) ? rawRequestId : crypto.randomUUID();

  return {
    values: {
      'Recruiter Email': email,
      Name: name,
      Role: role,
      Company: company,
      Location: location,
      'Marketing Person': marketingPerson,
      Status: rawStatus,
      'LinkedIn URL': linkedinUrl,
      Notes: notes,
      _requestId: requestId
    }
  };
}

function isTransientWriteFailure(upstream) {
  if (!upstream) return true;
  if (upstream.status === 502) {
    return upstream.payload && upstream.payload.error === 'Unable to reach sheet service.';
  }
  if (
    upstream.status === 200 &&
    upstream.payload &&
    upstream.payload.result === 'error' &&
    /busy|try again/i.test(String(upstream.payload.error || ''))
  ) {
    return true;
  }
  return false;
}

async function callAppsScriptWithRetry(url, fetchInit, fetchImpl, options = {}) {
  const maxAttempts = options.maxAttempts || MAX_WRITE_ATTEMPTS;
  const retryDelayMs =
    options.retryDelayMs !== undefined ? options.retryDelayMs : DEFAULT_RETRY_DELAY_MS;

  let lastResult = null;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    lastResult = await callAppsScript(url, fetchInit, fetchImpl);
    if (!isTransientWriteFailure(lastResult) || attempt === maxAttempts) {
      return lastResult;
    }
    await waitMs(retryDelayMs * attempt);
  }
  return lastResult;
}

async function callAppsScript(url, fetchInit, fetchImpl = globalThis.fetch) {
  let upstreamRes;
  try {
    upstreamRes = await fetchImpl(url, {
      ...fetchInit,
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS)
    });
  } catch (_err) {
    return { status: 502, payload: { result: 'error', error: 'Unable to reach sheet service.' } };
  }

  const upstreamText = await upstreamRes.text();
  try {
    const upstreamJson = JSON.parse(upstreamText);
    return { status: 200, payload: upstreamJson };
  } catch (_err) {
    return {
      status: 502,
      payload: {
        result: 'error',
        error: 'Sheet service returned an unexpected response. Ensure Apps Script access is set to Anyone.'
      }
    };
  }
}

async function handleDataRequest(req, res, config = {}) {
  const appsScriptUrl = (config.appsScriptUrl !== undefined ? config.appsScriptUrl : process.env.APPS_SCRIPT_URL || '').trim();
  const apiSecret = (config.apiSecret !== undefined ? config.apiSecret : process.env.API_SECRET || '').trim();
  const fetchImpl = config.fetchImpl || globalThis.fetch;

  if (!APPS_SCRIPT_URL_REGEX.test(appsScriptUrl)) {
    sendJson(res, 500, { result: 'error', error: 'Server configuration error.' });
    return;
  }

  const reqUrl = new URL(req.url || '/api/data', 'http://localhost');
  const query = new URLSearchParams({ action: 'list' });
  const pageParam = reqUrl.searchParams.get('page');
  const limitParam = reqUrl.searchParams.get('limit');
  if (pageParam) query.set('page', pageParam);
  if (limitParam) query.set('limit', limitParam);
  if (apiSecret) {
    query.set('_token', apiSecret);
  }

  const upstream = await callAppsScript(`${appsScriptUrl}?${query.toString()}`, { method: 'GET' }, fetchImpl);
  if (upstream.status !== 200) {
    sendJson(res, upstream.status, upstream.payload);
    return;
  }

  if (upstream.payload && upstream.payload.result === 'success' && Array.isArray(upstream.payload.rows)) {
    sendJson(res, 200, {
      result: 'success',
      rows: upstream.payload.rows,
      page: upstream.payload.page || 1,
      limit: upstream.payload.limit || upstream.payload.rows.length,
      totalRows: upstream.payload.totalRows !== undefined ? upstream.payload.totalRows : upstream.payload.rows.length,
      totalPages: upstream.payload.totalPages || 1
    });
  } else if (upstream.payload && upstream.payload.result === 'ready') {
    sendJson(res, 502, {
      result: 'error',
      error: 'Apps Script deployment is outdated. Paste the latest appscript.js and deploy a New version (Deploy -> Manage deployments -> Edit -> New version -> Deploy).'
    });
  } else {
    sendJson(res, 400, {
      result: 'error',
      error: (upstream.payload && upstream.payload.error) || 'Failed to load data.'
    });
  }
}

async function handleSubmitRequest(req, res, config = {}) {
  const appsScriptUrl = (config.appsScriptUrl !== undefined ? config.appsScriptUrl : process.env.APPS_SCRIPT_URL || '').trim();
  const apiSecret = (config.apiSecret !== undefined ? config.apiSecret : process.env.API_SECRET || '').trim();
  const fetchImpl = config.fetchImpl || globalThis.fetch;

  if (!APPS_SCRIPT_URL_REGEX.test(appsScriptUrl)) {
    sendJson(res, 500, { result: 'error', error: 'Server configuration error.' });
    return;
  }

  let parsed;
  try {
    parsed = await extractParsedPayload(req, MAX_BODY_BYTES);
  } catch (err) {
    sendJson(res, err.statusCode || 400, { result: 'error', error: err.message });
    return;
  }

  const validated = validateSubmission(parsed);
  if (validated.error) {
    sendJson(res, 400, { result: 'error', error: validated.error });
    return;
  }

  const forwardParams = new URLSearchParams(validated.values);
  forwardParams.set('action', 'create');
  if (apiSecret) {
    forwardParams.set('_token', apiSecret);
  }

  const upstream = await enqueueWrite(() =>
    callAppsScriptWithRetry(
      appsScriptUrl,
      { method: 'POST', body: forwardParams },
      fetchImpl,
      {
        maxAttempts: config.maxAttempts,
        retryDelayMs: config.retryDelayMs
      }
    )
  );

  if (upstream.status !== 200) {
    sendJson(res, upstream.status, upstream.payload);
    return;
  }

  if (upstream.payload && upstream.payload.result === 'success') {
    sendJson(res, 200, {
      result: 'success',
      row: upstream.payload.row
    });
  } else {
    const errMsg = (upstream.payload && upstream.payload.error) || 'Failed to save data.';
    const statusCode = /busy|try again/i.test(errMsg) ? 503 : 400;
    sendJson(res, statusCode, {
      result: 'error',
      error: errMsg
    });
  }
}

module.exports = {
  APPS_SCRIPT_URL_REGEX,
  MAX_BODY_BYTES,
  RATE_LIMIT_MAX_REQUESTS,
  RATE_LIMIT_WINDOW_MS,
  applySecurityHeaders,
  callAppsScript,
  enqueueWrite,
  handleDataRequest,
  handleSubmitRequest,
  loadEnvFile,
  sendJson
};
