const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { PassThrough } = require('node:stream');
const { createRequestHandler } = require('../server');

const ROOT = path.resolve(__dirname, '..');
const APPS_SCRIPT_PATH = path.join(ROOT, 'appscript.js');
const GITIGNORE_PATH = path.join(ROOT, '.gitignore');

function createAppsScriptHarness(options = {}) {
  const code = fs.readFileSync(APPS_SCRIPT_PATH, 'utf8');
  const rows = options.initialRows ? options.initialRows.map((r) => r.slice()) : [];
  const props = Object.assign({ key: 'mock-sheet-id' }, options.scriptProps || {});
  const lockAcquired = options.lockAcquired !== undefined ? options.lockAcquired : true;
  let lockReleased = false;

  const mockSheet = {
    getLastRow: () => rows.length,
    getLastColumn: () => (rows.length ? rows[0].length : 0),
    getRange: (r, c, numR, numC) => ({
      getValues: () => {
        const out = [];
        for (let i = 0; i < numR; i++) {
          out.push(rows[r - 1 + i].slice(c - 1, c - 1 + numC));
        }
        return out;
      },
      setValues: (vals) => {
        for (let i = 0; i < vals.length; i++) {
          if (!rows[r - 1 + i]) {
            rows[r - 1 + i] = [];
          }
          for (let j = 0; j < vals[i].length; j++) {
            rows[r - 1 + i][c - 1 + j] = vals[i][j];
          }
        }
      }
    }),
    deleteRow: (rowNum) => {
      rows.splice(rowNum - 1, 1);
    }
  };

  const mockDoc = {
    getSheetByName: () => (options.missingSheet ? null : mockSheet),
    getSheets: () => (options.missingSheet ? [] : [mockSheet]),
    getId: () => 'mock-sheet-id'
  };

  const cacheStore = Object.create(null);
  let flushedCount = 0;

  const sandbox = {
    console: { error: () => {}, log: () => {} },
    CacheService: {
      getScriptCache: () => ({
        get: (k) => (Object.prototype.hasOwnProperty.call(cacheStore, k) ? cacheStore[k] : null),
        put: (k, v) => {
          cacheStore[k] = String(v);
        }
      })
    },
    PropertiesService: {
      getScriptProperties: () => ({
        getProperty: (k) => (Object.prototype.hasOwnProperty.call(props, k) ? props[k] : null),
        setProperty: (k, v) => {
          props[k] = v;
        }
      })
    },
    LockService: {
      getScriptLock: () => ({
        tryLock: () => lockAcquired,
        hasLock: () => lockAcquired && !lockReleased,
        releaseLock: () => {
          lockReleased = true;
        }
      })
    },
    SpreadsheetApp: {
      openById: () => mockDoc,
      getActiveSpreadsheet: () => mockDoc,
      flush: () => {
        flushedCount += 1;
      }
    },
    ContentService: {
      MimeType: { JSON: 'application/json' },
      createTextOutput: (txt) => ({
        setMimeType: () => txt
      })
    }
  };

  vm.runInNewContext(code, sandbox);
  return {
    sandbox,
    rows,
    wasLockReleased: () => lockReleased,
    getFlushedCount: () => flushedCount
  };
}

async function invokeHandler(handler, { method = 'GET', url = '/', headers = {}, body = '' } = {}) {
  const req = new PassThrough();
  req.method = method;
  req.url = url;
  req.headers = headers;
  req.socket = { remoteAddress: '127.0.0.1' };
  req.destroy = () => {};

  const responseHeaders = Object.create(null);
  let bodyText = '';
  let finishedResolve;
  const finished = new Promise((resolve) => {
    finishedResolve = resolve;
  });

  const res = {
    statusCode: 200,
    setHeader: (k, v) => {
      responseHeaders[k.toLowerCase()] = v;
    },
    end: (chunk = '') => {
      bodyText += String(chunk);
      finishedResolve();
    }
  };

  const handlerPromise = handler(req, res);
  if (body) {
    req.end(body);
  } else {
    req.end();
  }
  await Promise.all([handlerPromise, finished]);
  return { status: res.statusCode, headers: responseHeaders, text: bodyText };
}

test('appscript.js: valid FormData submission creates headers and appends sanitized row', () => {
  const { sandbox, rows, wasLockReleased } = createAppsScriptHarness();
  const res = JSON.parse(
    sandbox.doPost({
      parameter: {
        'Recruiter Email': '  hr@acme.com ',
        Name: 'Priya Sharma',
        Role: 'Technical Recruiter',
        Company: 'Acme Corp',
        Location: 'Bengaluru',
        'Marketing Person': 'Amit Verma'
      }
    })
  );

  assert.equal(res.result, 'success');
  assert.equal(res.row, 2);
  assert.equal(wasLockReleased(), true);
  assert.deepEqual(Array.from(rows[0]), [
    'Date',
    'Recruiter Email',
    'Name',
    'Role',
    'Company',
    'Location',
    'Marketing Person',
    'Status',
    'LinkedIn URL',
    'Notes'
  ]);
  assert.equal(rows[1][1], 'hr@acme.com');
  assert.equal(rows[1][2], 'Priya Sharma');
  assert.equal(rows[1][3], 'Technical Recruiter');
  assert.equal(rows[1][4], 'Acme Corp');
  assert.equal(rows[1][5], 'Bengaluru');
  assert.equal(rows[1][6], 'Amit Verma');
  assert.equal(rows[1][7], 'New');
});

test('appscript.js: valid JSON submission works', () => {
  const { sandbox, rows } = createAppsScriptHarness();
  const payload = JSON.stringify({
    'Recruiter Email': 'talent@example.org',
    Name: 'Rahul Verma',
    Role: 'Hiring Manager',
    Company: 'Example Ltd',
    Location: 'Remote',
    'Marketing Person': 'Neha Kapoor'
  });

  const res = JSON.parse(
    sandbox.doPost({
      postData: {
        type: 'application/json',
        length: payload.length,
        contents: payload
      }
    })
  );

  assert.equal(res.result, 'success');
  assert.equal(rows.length, 2);
  assert.equal(rows[1][1], 'talent@example.org');
});

test('Security (CWE-1236): neutralizes Google Sheets formula injection payloads', () => {
  const { sandbox, rows } = createAppsScriptHarness();
  const res = JSON.parse(
    sandbox.doPost({
      parameter: {
        'Recruiter Email': 'sec@example.com',
        Name: '=HYPERLINK("https://evil.example","Click")',
        Role: '+cmd|"/C calc"!A0',
        Company: '  -1+1@SUM(1,1)',
        Location: '=Mumbai',
        'Marketing Person': '+Rohan'
      }
    })
  );

  assert.equal(res.result, 'success');
  assert.equal(rows[1][2], '\'=HYPERLINK("https://evil.example","Click")');
  assert.equal(rows[1][3], '\'+cmd|"/C calc"!A0');
  assert.equal(rows[1][4], '\'-1+1@SUM(1,1)');
  assert.equal(rows[1][5], '\'=Mumbai');
  assert.equal(rows[1][6], '\'+Rohan');

  const formulaEmail = JSON.parse(
    sandbox.doPost({
      parameter: {
        'Recruiter Email': '=evil@example.com',
        Name: 'Test',
        Role: 'HR',
        Company: 'Co',
        Location: 'Pune',
        'Marketing Person': 'Amit'
      }
    })
  );
  assert.equal(formulaEmail.result, 'error');
  assert.equal(rows.length, 2);
});

test('appscript.js: doGet returns active status without leaking internals', () => {
  const { sandbox } = createAppsScriptHarness();
  const res = JSON.parse(sandbox.doGet());
  assert.equal(res.result, 'ready');
  assert.equal(typeof res.message, 'string');
});

test('Security: strips control characters and enforces max length', () => {
  const { sandbox, rows } = createAppsScriptHarness();
  const longCompany = 'A'.repeat(200);
  const res = JSON.parse(
    sandbox.doPost({
      parameter: {
        'Recruiter Email': 'hr@company.com',
        Name: 'Jane\x00\r\nDoe',
        Role: 'Recruiter',
        Company: longCompany,
        Location: 'Delhi',
        'Marketing Person': 'Amit'
      }
    })
  );

  assert.equal(res.result, 'success');
  assert.equal(rows[1][2], 'Jane Doe');
  assert.equal(rows[1][4].length, 120);
});

test('Security: rejects invalid email, missing required fields, and malformed JSON', () => {
  const { sandbox, rows } = createAppsScriptHarness();

  const badEmail = JSON.parse(
    sandbox.doPost({
      parameter: {
        'Recruiter Email': 'not-an-email',
        Name: 'Test',
        Role: 'HR',
        Company: 'Co',
        Location: 'Pune',
        'Marketing Person': 'Amit'
      }
    })
  );
  assert.equal(badEmail.result, 'error');

  const missingRole = JSON.parse(
    sandbox.doPost({
      parameter: {
        'Recruiter Email': 'a@b.com',
        Name: 'Test',
        Role: '   ',
        Company: 'Co',
        Location: 'Pune',
        'Marketing Person': 'Amit'
      }
    })
  );
  assert.equal(missingRole.result, 'error');

  const missingLocation = JSON.parse(
    sandbox.doPost({
      parameter: {
        'Recruiter Email': 'a@b.com',
        Name: 'Test',
        Role: 'HR',
        Company: 'Co',
        Location: '  ',
        'Marketing Person': 'Amit'
      }
    })
  );
  assert.equal(missingLocation.result, 'error');

  const missingMarketing = JSON.parse(
    sandbox.doPost({
      parameter: {
        'Recruiter Email': 'a@b.com',
        Name: 'Test',
        Role: 'HR',
        Company: 'Co',
        Location: 'Pune',
        'Marketing Person': ''
      }
    })
  );
  assert.equal(missingMarketing.result, 'error');

  const badJson = JSON.parse(
    sandbox.doPost({
      postData: {
        type: 'application/json',
        length: 5,
        contents: '{bad!'
      }
    })
  );
  assert.equal(badJson.result, 'error');
  assert.equal(rows.length, 0);
});

test('Security: rejects oversized payloads (> 8192 bytes)', () => {
  const { sandbox, rows } = createAppsScriptHarness();
  const res = JSON.parse(
    sandbox.doPost({
      postData: {
        type: 'application/json',
        length: 9000,
        contents: '{}'
      }
    })
  );

  assert.equal(res.result, 'error');
  assert.match(res.error, /too large/i);
  assert.equal(rows.length, 0);
});

test('Security: blocks honeypot bot submissions', () => {
  const { sandbox, rows } = createAppsScriptHarness();
  const res = JSON.parse(
    sandbox.doPost({
      parameter: {
        'Recruiter Email': 'bot@spam.com',
        Name: 'Bot',
        Role: 'Spam',
        Company: 'SpamCo',
        _honeypot: 'http://spam.example'
      }
    })
  );

  assert.equal(res.result, 'error');
  assert.equal(rows.length, 0);
});

test('Security: prevents prototype pollution keys', () => {
  const { sandbox, rows } = createAppsScriptHarness();
  const payload =
    '{"__proto__":{"polluted":true},"constructor":"bad","Recruiter Email":"hr@safe.com","Name":"Safe","Role":"HR","Company":"SafeCo","Location":"Pune","Marketing Person":"Amit"}';

  const res = JSON.parse(
    sandbox.doPost({
      postData: {
        type: 'application/json',
        length: payload.length,
        contents: payload
      }
    })
  );

  assert.equal(res.result, 'success');
  assert.equal(({}).polluted, undefined);
  assert.equal(rows.length, 2);
});

test('Security: handles lock timeout safely without writing', () => {
  const { sandbox, rows } = createAppsScriptHarness({ lockAcquired: false });
  const res = JSON.parse(
    sandbox.doPost({
      parameter: {
        'Recruiter Email': 'hr@safe.com',
        Name: 'Safe',
        Role: 'HR',
        Company: 'SafeCo',
        Location: 'Pune',
        'Marketing Person': 'Amit'
      }
    })
  );

  assert.equal(res.result, 'error');
  assert.match(res.error, /busy/i);
  assert.equal(rows.length, 0);
});

test('Security: sanitizes unexpected internal errors (no internal detail leak)', () => {
  const { sandbox } = createAppsScriptHarness({ missingSheet: true });
  const res = JSON.parse(
    sandbox.doPost({
      parameter: {
        'Recruiter Email': 'hr@safe.com',
        Name: 'Safe',
        Role: 'HR',
        Company: 'SafeCo',
        Location: 'Pune',
        'Marketing Person': 'Amit'
      }
    })
  );

  assert.equal(res.result, 'error');
  assert.equal(res.error, 'Unable to save submission. Please try again later.');
});

test('Security: enforces optional API_SECRET when configured', () => {
  const { sandbox, rows } = createAppsScriptHarness({
    scriptProps: { API_SECRET: 'super-secret-token' }
  });

  const denied = JSON.parse(
    sandbox.doPost({
      parameter: {
        'Recruiter Email': 'hr@safe.com',
        Name: 'Safe',
        Role: 'HR',
        Company: 'SafeCo',
        Location: 'Pune',
        'Marketing Person': 'Amit',
        _token: 'wrong'
      }
    })
  );
  assert.equal(denied.result, 'error');
  assert.equal(denied.error, 'Unauthorized request.');
  assert.equal(rows.length, 0);

  const allowed = JSON.parse(
    sandbox.doPost({
      parameter: {
        'Recruiter Email': 'hr@safe.com',
        Name: 'Safe',
        Role: 'HR',
        Company: 'SafeCo',
        Location: 'Pune',
        'Marketing Person': 'Amit',
        _token: 'super-secret-token'
      }
    })
  );
  assert.equal(allowed.result, 'success');
  assert.equal(rows.length, 2);

  const deniedList = JSON.parse(
    sandbox.doGet({
      parameter: { action: 'list', _token: 'wrong' }
    })
  );
  assert.equal(deniedList.result, 'error');
  assert.equal(deniedList.error, 'Unauthorized request.');

  const allowedList = JSON.parse(
    sandbox.doGet({
      parameter: { action: 'list', _token: 'super-secret-token' }
    })
  );
  assert.equal(allowedList.result, 'success');
  assert.equal(allowedList.rows.length, 1);
  assert.equal(allowedList.rows[0].recruiterEmail, 'hr@safe.com');
  assert.equal(allowedList.rows[0].company, 'SafeCo');
});

test('appscript.js: doGet action=list returns rows newest-first', () => {
  const { sandbox } = createAppsScriptHarness({
    initialRows: [
      ['Date', 'Recruiter Email', 'Name', 'Role', 'Company'],
      [new Date('2026-12-10T10:00:00Z'), 'first@co.com', 'First', 'HR', 'Co1'],
      [new Date('2026-12-11T10:00:00Z'), 'second@co.com', 'Second', 'Lead', 'Co2']
    ]
  });

  const res = JSON.parse(sandbox.doGet({ parameter: { action: 'list' } }));
  assert.equal(res.result, 'success');
  assert.equal(res.rows.length, 2);
  assert.equal(res.rows[0].row, 3);
  assert.equal(res.rows[0].recruiterEmail, 'second@co.com');
  assert.equal(res.rows[1].row, 2);
  assert.equal(res.rows[1].recruiterEmail, 'first@co.com');
});

test('server.js: hides APPS_SCRIPT_URL, sets security headers, forwards with API_SECRET, and blocks abuse', async () => {
  const secretUrl = 'https://script.google.com/macros/s/AKfycbxMockSecretDeploymentId1234567890/exec';
  const forwardedCalls = [];

  const handler = createRequestHandler({
    appsScriptUrl: secretUrl,
    apiSecret: 'server-only-secret',
    rateLimitMax: 6,
    fetchImpl: async (url, init) => {
      forwardedCalls.push({ url, body: init.body.toString() });
      return {
        text: async () => JSON.stringify({ result: 'success', row: 2 })
      };
    }
  });

  // 1. Form HTML served with strict security headers and no secret URL
  const pageRes = await invokeHandler(handler, { method: 'GET', url: '/' });
  assert.equal(pageRes.status, 200);
  assert.equal(pageRes.headers['x-content-type-options'], 'nosniff');
  assert.equal(pageRes.headers['x-frame-options'], 'DENY');
  assert.equal(pageRes.headers['referrer-policy'], 'no-referrer');
  assert.match(pageRes.headers['content-security-policy'] || '', /connect-src 'self'/);
  assert.equal(pageRes.text.includes(secretUrl), false);

  // 2. Health endpoint never reveals secret URL
  const healthRes = await invokeHandler(handler, { method: 'GET', url: '/api/health' });
  assert.equal(healthRes.status, 200);
  assert.deepEqual(JSON.parse(healthRes.text), { status: 'ok', configured: true });
  assert.equal(healthRes.text.includes(secretUrl), false);

  // 3. Valid submit proxies server-side with _token
  const okRes = await invokeHandler(handler, {
    method: 'POST',
    url: '/api/submit',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      'Recruiter Email': 'hr@company.com',
      Name: 'Ananya',
      Role: 'Recruiter',
      Company: 'TechCo',
      Location: 'Mumbai',
      'Marketing Person': 'Amit',
      _honeypot: ''
    }).toString()
  });
  assert.equal(okRes.status, 200);
  assert.deepEqual(JSON.parse(okRes.text), { result: 'success', row: 2 });
  assert.equal(forwardedCalls.length, 1);
  assert.equal(forwardedCalls[0].url, secretUrl);
  assert.match(forwardedCalls[0].body, /_token=server-only-secret/);

  // 4. Rejects honeypot & invalid email before calling upstream
  const botRes = await invokeHandler(handler, {
    method: 'POST',
    url: '/api/submit',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      'Recruiter Email': 'hr@company.com',
      Name: 'Bot',
      Role: 'HR',
      Company: 'Co',
      _honeypot: 'spam'
    }).toString()
  });
  assert.equal(botRes.status, 400);
  assert.equal(forwardedCalls.length, 1);

  // 5. Rejects oversized body (413)
  const bigRes = await invokeHandler(handler, {
    method: 'POST',
    url: '/api/submit',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ data: 'X'.repeat(9000) })
  });
  assert.equal(bigRes.status, 413);

  // 6. Rejects unsupported Content-Type (415)
  const typeRes = await invokeHandler(handler, {
    method: 'POST',
    url: '/api/submit',
    headers: { 'content-type': 'text/plain' },
    body: 'bad'
  });
  assert.equal(typeRes.status, 415);

  // 7. Rate limiting triggers 429 on 7th request (after 4 POSTs, send 3 more)
  await invokeHandler(handler, {
    method: 'POST',
    url: '/api/submit',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: 'a=1'
  });
  await invokeHandler(handler, {
    method: 'POST',
    url: '/api/submit',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: 'a=1'
  });
  const limitedRes = await invokeHandler(handler, {
    method: 'POST',
    url: '/api/submit',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: 'a=1'
  });
  assert.equal(limitedRes.status, 429);
});

test('server.js: upstream HTML login page never leaks APPS_SCRIPT_URL in error response', async () => {
  const secretUrl = 'https://script.google.com/macros/s/AKfycbxMockSecretDeploymentId1234567890/exec';
  const handler = createRequestHandler({
    appsScriptUrl: secretUrl,
    fetchImpl: async () => ({
      text: async () => '<!doctype html><html><body>Sign in</body></html>'
    })
  });

  const res = await invokeHandler(handler, {
    method: 'POST',
    url: '/api/submit',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      'Recruiter Email': 'hr@company.com',
      Name: 'Ananya',
      Role: 'Recruiter',
      Company: 'TechCo',
      Location: 'Mumbai',
      'Marketing Person': 'Amit'
    }).toString()
  });
  assert.equal(res.status, 502);
  assert.equal(res.text.includes(secretUrl), false);
});

test('server.js: GET /api/data proxies sheet rows with API_SECRET without leaking APPS_SCRIPT_URL', async () => {
  const secretUrl = 'https://script.google.com/macros/s/AKfycbxMockSecretDeploymentId1234567890/exec';
  const calls = [];
  const handler = createRequestHandler({
    appsScriptUrl: secretUrl,
    apiSecret: 'server-only-secret',
    fetchImpl: async (url, init) => {
      calls.push({ url, method: init.method });
      return {
        text: async () =>
          JSON.stringify({
            result: 'success',
            rows: [
              {
                row: 2,
                date: '2026-12-11T01:00:00.000Z',
                recruiterEmail: 'hr@company.com',
                name: 'Ananya',
                role: 'Recruiter',
                company: 'TechCo'
              }
            ]
          })
      };
    }
  });

  const res = await invokeHandler(handler, { method: 'GET', url: '/api/data' });
  assert.equal(res.status, 200);
  assert.equal(res.headers['cache-control'], 'no-store');
  assert.equal(res.text.includes(secretUrl), false);
  const json = JSON.parse(res.text);
  assert.equal(json.result, 'success');
  assert.equal(json.rows.length, 1);
  assert.equal(json.rows[0].recruiterEmail, 'hr@company.com');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].method, 'GET');
  assert.match(calls[0].url, /action=list/);
  assert.match(calls[0].url, /_token=server-only-secret/);
});

test('server.js: GET /api/data reports outdated Apps Script deployment clearly without leaking URL', async () => {
  const secretUrl = 'https://script.google.com/macros/s/AKfycbxMockSecretDeploymentId1234567890/exec';
  const handler = createRequestHandler({
    appsScriptUrl: secretUrl,
    fetchImpl: async () => ({
      text: async () => JSON.stringify({ result: 'ready', message: 'Apps Script Web App is active.' })
    })
  });

  const res = await invokeHandler(handler, { method: 'GET', url: '/api/data' });
  assert.equal(res.status, 502);
  assert.equal(res.text.includes(secretUrl), false);
  const json = JSON.parse(res.text);
  assert.equal(json.result, 'error');
  assert.match(json.error, /New version/i);
});

test('React source files expose zero Apps Script URLs and zero unsafe XSS sinks', () => {
  const reactFiles = [
    path.join(ROOT, 'index.html'),
    path.join(ROOT, 'src', 'main.jsx'),
    path.join(ROOT, 'src', 'App.jsx'),
    path.join(ROOT, 'src', 'utils', 'validation.js'),
    path.join(ROOT, 'src', 'components', 'RecruiterForm.jsx'),
    path.join(ROOT, 'src', 'components', 'SheetDataTable.jsx')
  ];

  for (const filePath of reactFiles) {
    const content = fs.readFileSync(filePath, 'utf8');
    assert.equal(/script\.google\.com/i.test(content), false, `Must not expose Google URL in ${filePath}`);
    assert.equal(/AKfycb[A-Za-z0-9_-]*/.test(content), false, `Must not expose Deployment ID in ${filePath}`);
    assert.equal(/dangerouslySetInnerHTML/.test(content), false, `No dangerouslySetInnerHTML in ${filePath}`);
    assert.equal(/\.innerHTML\s*=/.test(content), false, `No innerHTML in ${filePath}`);
    assert.equal(/\beval\s*\(/.test(content), false, `No eval in ${filePath}`);
    assert.equal(/new\s+Function\s*\(/.test(content), false, `No new Function in ${filePath}`);
    assert.equal(/\b(karein|daalein|nahi|ho gaya|dabayein|seedha|par click)\b/i.test(content), false, `English-only UI expected in ${filePath}`);
  }

  const formSource = fs.readFileSync(path.join(ROOT, 'src', 'components', 'RecruiterForm.jsx'), 'utf8');
  assert.match(formSource, /id="recruiter-location"[\s\S]*?required/);
  assert.match(formSource, /id="recruiter-marketing-person"[\s\S]*?required/);
  assert.equal(/Location \(Optional\)/.test(formSource), false);
  assert.equal(/Marketing Person \(Optional\)/.test(formSource), false);

  const tableSource = fs.readFileSync(path.join(ROOT, 'src', 'components', 'SheetDataTable.jsx'), 'utf8');
  assert.match(tableSource, /View Recruiter/);
  assert.match(tableSource, /id="filter-search"/);
  assert.match(tableSource, /id="filter-role"/);
  assert.match(tableSource, /id="filter-company"/);
  assert.match(tableSource, /id="filter-status"/);
  assert.match(tableSource, /id="filter-date"/);
  assert.match(tableSource, /id="stat-total"/);
  assert.equal(/export-csv-btn/.test(tableSource), false);
  assert.equal(/status-select/.test(tableSource), false);
  assert.match(tableSource, /status-badge/);
});

test('appscript.js: duplicate check, status/URL validation, sheet upgrade, and read-only lock against update/delete', () => {
  const { sandbox, rows } = createAppsScriptHarness({
    initialRows: [
      ['Date', 'Recruiter Email', 'Name', 'Role', 'Company'],
      [new Date('2026-12-10T10:00:00Z'), 'existing@co.com', 'Existing', 'HR', 'Co1']
    ]
  });

  // Duplicate email rejected on create
  const dupRes = JSON.parse(
    sandbox.doPost({
      parameter: {
        'Recruiter Email': 'EXISTING@co.com',
        Name: 'Dup',
        Role: 'HR',
        Company: 'Co1',
        Location: 'Pune',
        'Marketing Person': 'Amit'
      }
    })
  );
  assert.equal(dupRes.result, 'error');
  assert.match(dupRes.error, /already exists/i);
  assert.equal(rows.length, 2);

  // Invalid LinkedIn URL rejected (javascript: XSS)
  const badUrlRes = JSON.parse(
    sandbox.doPost({
      parameter: {
        'Recruiter Email': 'new@co.com',
        Name: 'New User',
        Role: 'Recruiter',
        Company: 'Co2',
        Location: 'Pune',
        'Marketing Person': 'Amit',
        'LinkedIn URL': 'javascript:alert(1)'
      }
    })
  );
  assert.equal(badUrlRes.result, 'error');
  assert.match(badUrlRes.error, /http:\/\//i);

  // Create succeeds and auto-upgrades 5-column sheet to 10 columns
  const createRes = JSON.parse(
    sandbox.doPost({
      parameter: {
        'Recruiter Email': 'new@co.com',
        Name: 'New User',
        Role: 'Recruiter',
        Company: 'Co2',
        Location: 'Bengaluru',
        'Marketing Person': '=Amit',
        Status: 'Emailed',
        'LinkedIn URL': 'https://www.linkedin.com/in/newuser',
        Notes: '=1+1'
      }
    })
  );
  assert.equal(createRes.result, 'success');
  assert.equal(createRes.row, 3);
  assert.equal(rows[0].length, 10);
  assert.equal(rows[2][5], 'Bengaluru');
  assert.equal(rows[2][6], "'=Amit");
  assert.equal(rows[2][7], 'Emailed');
  assert.equal(rows[2][8], 'https://www.linkedin.com/in/newuser');
  assert.equal(rows[2][9], "'=1+1");

  const listRes = JSON.parse(sandbox.doGet({ parameter: { action: 'list' } }));
  assert.equal(listRes.result, 'success');
  assert.equal(listRes.rows[0].location, 'Bengaluru');
  assert.equal(listRes.rows[0].marketingPerson, "'=Amit");

  // Update and delete are disabled so database status/rows cannot be altered
  const updateRes = JSON.parse(
    sandbox.doPost({
      parameter: {
        action: 'update',
        row: '3',
        'Recruiter Email': 'new@co.com',
        Name: 'New User',
        Role: 'Recruiter',
        Company: 'Co2',
        Status: 'Interview'
      }
    })
  );
  assert.equal(updateRes.result, 'error');
  assert.match(updateRes.error, /disabled/i);
  assert.equal(rows[2][7], 'Emailed');

  const deleteRes = JSON.parse(
    sandbox.doPost({
      parameter: { action: 'delete', row: '2' }
    })
  );
  assert.equal(deleteRes.result, 'error');
  assert.match(deleteRes.error, /disabled/i);
  assert.equal(rows.length, 3);
});

test('server.js: /api/update and /api/delete are disabled (404)', async () => {
  const secretUrl = 'https://script.google.com/macros/s/AKfycbxMockSecretDeploymentId1234567890/exec';
  let upstreamCalled = false;
  const handler = createRequestHandler({
    appsScriptUrl: secretUrl,
    fetchImpl: async () => {
      upstreamCalled = true;
      return { text: async () => '{}' };
    }
  });

  const updateRes = await invokeHandler(handler, {
    method: 'POST',
    url: '/api/update',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: 'row=3&Status=Interview'
  });
  assert.equal(updateRes.status, 404);

  const deleteRes = await invokeHandler(handler, {
    method: 'POST',
    url: '/api/delete',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: 'row=3'
  });
  assert.equal(deleteRes.status, 404);
  assert.equal(upstreamCalled, false);
});

test('filterRecruiters, sortRecruiters, and computeDirectoryStats work securely', async () => {
  const {
    filterRecruiters,
    sortRecruiters,
    computeDirectoryStats,
    toLocalDateKey,
    validateRecruiterInput
  } = await import('../src/utils/validation.js');

  assert.match(
    validateRecruiterInput({
      email: 'a@acme.com',
      name: 'Alice',
      role: 'HR',
      company: 'Acme',
      location: '',
      marketingPerson: 'Amit',
      status: 'New'
    }),
    /location/i
  );

  assert.match(
    validateRecruiterInput({
      email: 'a@acme.com',
      name: 'Alice',
      role: 'HR',
      company: 'Acme',
      location: 'Pune',
      marketingPerson: '',
      status: 'New'
    }),
    /marketing person/i
  );

  assert.match(
    validateRecruiterInput({
      email: 'a@acme.com',
      name: 'Alice',
      role: 'HR',
      company: 'Acme',
      location: 'Pune',
      marketingPerson: 'Amit',
      status: 'New',
      linkedinUrl: 'javascript:alert(1)'
    }),
    /http:\/\//i
  );

  const sample = [
    { row: 2, recruiterEmail: 'a@acme.com', name: 'Alice', role: 'Technical Recruiter', company: 'Acme Corp', location: 'Pune', marketingPerson: 'Rohan', status: 'New', notes: '=cmd', date: '2026-12-10' },
    { row: 3, recruiterEmail: 'b@beta.io', name: 'Bob', role: 'HR Manager', company: 'Beta Labs', location: 'Delhi', marketingPerson: 'Neha', status: 'Interview', notes: 'Great call, follow up', date: '2026-12-11' },
    { row: 4, recruiterEmail: 'c@acme.com', name: 'Cara', role: 'Talent Lead', company: 'Acme Corp', location: 'Remote', marketingPerson: 'Rohan', status: 'Emailed', notes: '', date: '2026-12-11' }
  ];

  assert.equal(filterRecruiters(sample, {}).length, 3);
  assert.deepEqual(
    filterRecruiters(sample, { search: 'b@beta' }).map((r) => r.name),
    ['Bob']
  );
  assert.deepEqual(
    filterRecruiters(sample, { search: 'neha' }).map((r) => r.name),
    ['Bob']
  );
  assert.deepEqual(
    filterRecruiters(sample, { search: 'pune' }).map((r) => r.name),
    ['Alice']
  );
  assert.deepEqual(
    filterRecruiters(sample, { status: 'Interview' }).map((r) => r.name),
    ['Bob']
  );
  assert.deepEqual(
    filterRecruiters(sample, { role: 'talent', company: 'acme', date: '2026-12-11' }).map((r) => r.name),
    ['Cara']
  );
  assert.equal(toLocalDateKey('2026-12-11'), '2026-12-11');

  assert.deepEqual(
    sortRecruiters(sample, { key: 'name', dir: 'desc' }).map((r) => r.name),
    ['Cara', 'Bob', 'Alice']
  );

  assert.deepEqual(computeDirectoryStats(sample, '2026-12-11'), {
    total: 3,
    addedToday: 2,
    uniqueCompanies: 2
  });
});

test('server.js: serves production dist/ with strict CSP (no unsafe-inline) and blocks path traversal', async () => {
  const distDir = path.join(ROOT, 'dist');
  if (!fs.existsSync(path.join(distDir, 'index.html'))) {
    assert.fail('dist/index.html must exist; run npm run build before npm test');
  }

  const handler = createRequestHandler({ distDir });

  const homeRes = await invokeHandler(handler, { method: 'GET', url: '/' });
  assert.equal(homeRes.status, 200);
  const csp = homeRes.headers['content-security-policy'] || '';
  assert.match(csp, /script-src 'self'/);
  assert.match(csp, /style-src 'self'/);
  assert.equal(csp.includes("'unsafe-inline'"), false);
  assert.equal(/script\.google\.com/i.test(homeRes.text), false);

  const traversalRes = await invokeHandler(handler, { method: 'GET', url: '/../.env' });
  assert.equal(traversalRes.status, 404);

  const encodedTraversalRes = await invokeHandler(handler, { method: 'GET', url: '/%2e%2e/.env' });
  assert.equal(encodedTraversalRes.status, 404);
});

test('Vercel serverless API functions and vercel.json work securely', async () => {
  const vercelJson = JSON.parse(fs.readFileSync(path.join(ROOT, 'vercel.json'), 'utf8'));
  assert.equal(vercelJson.outputDirectory, 'dist');
  assert.equal(vercelJson.buildCommand, 'npm run build');

  const healthHandler = require('../api/health');
  const submitHandler = require('../api/submit');
  const dataHandler = require('../api/data');
  const { handleSubmitRequest } = require('../lib/proxy');

  // Health handler rejects POST (405) and accepts GET (200) without leaking secret URL
  const prevUrl = process.env.APPS_SCRIPT_URL;
  process.env.APPS_SCRIPT_URL = 'https://script.google.com/macros/s/AKfycbxMockSecretDeploymentId1234567890/exec';
  try {
    const res405 = await invokeHandler(
      (req, res) => Promise.resolve(healthHandler(req, res)),
      { method: 'POST', url: '/api/health' }
    );
    assert.equal(res405.status, 405);

    const res200 = await invokeHandler(
      (req, res) => Promise.resolve(healthHandler(req, res)),
      { method: 'GET', url: '/api/health' }
    );
    assert.equal(res200.status, 200);
    assert.deepEqual(JSON.parse(res200.text), { status: 'ok', configured: true });
    assert.equal(res200.text.includes('AKfycb'), false);

    // Pre-parsed req.body (Vercel runtime behavior) works securely
    const calls = [];
    const req = {
      method: 'POST',
      url: '/api/submit',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: {
        'Recruiter Email': 'hr@verceltest.com',
        Name: 'Aarav',
        Role: 'Recruiter',
        Company: 'VercelDemo',
        Location: 'Bengaluru',
        'Marketing Person': 'Amit',
        Status: 'New',
        _honeypot: ''
      }
    };
    let status = 0;
    let out = '';
    const res = {
      setHeader: () => {},
      set statusCode(code) { status = code; },
      get statusCode() { return status; },
      end: (txt) => { out = txt; }
    };
    await handleSubmitRequest(req, res, {
      appsScriptUrl: process.env.APPS_SCRIPT_URL,
      apiSecret: 'vercel-secret',
      fetchImpl: async (url, init) => {
        calls.push({ url, body: init.body.toString() });
        return { text: async () => JSON.stringify({ result: 'success', row: 2 }) };
      }
    });
    assert.equal(status, 200);
    assert.deepEqual(JSON.parse(out), { result: 'success', row: 2 });
    assert.match(calls[0].body, /_token=vercel-secret/);

    // Submit & data handlers reject wrong HTTP methods cleanly
    const submitGet = await invokeHandler(
      (r, s) => submitHandler(r, s),
      { method: 'GET', url: '/api/submit' }
    );
    assert.equal(submitGet.status, 405);

    const dataPost = await invokeHandler(
      (r, s) => dataHandler(r, s),
      { method: 'POST', url: '/api/data' }
    );
    assert.equal(dataPost.status, 405);
  } finally {
    if (prevUrl === undefined) delete process.env.APPS_SCRIPT_URL;
    else process.env.APPS_SCRIPT_URL = prevUrl;
  }
});

test('Concurrency & Idempotency: flushes writes, prevents duplicates, serializes queue, and auto-retries without manual retry', async () => {
  // 1. appscript.js idempotency (_requestId) + flush + duplicate protection across 4 concurrent submissions
  const { sandbox, rows, getFlushedCount } = createAppsScriptHarness();
  const baseParams = (idx, email, reqId) => ({
    parameter: {
      'Recruiter Email': email,
      Name: `Recruiter ${idx}`,
      Role: 'Technical Recruiter',
      Company: `Company ${idx}`,
      Location: 'Bengaluru',
      'Marketing Person': `Marketer ${idx}`,
      _requestId: reqId
    }
  });

  const r1 = JSON.parse(sandbox.doPost(baseParams(1, 'one@co.com', 'req-id-0001')));
  const r2 = JSON.parse(sandbox.doPost(baseParams(2, 'two@co.com', 'req-id-0002')));
  const r3 = JSON.parse(sandbox.doPost(baseParams(3, 'three@co.com', 'req-id-0003')));
  const r4 = JSON.parse(sandbox.doPost(baseParams(4, 'four@co.com', 'req-id-0004')));
  assert.deepEqual([r1.row, r2.row, r3.row, r4.row], [2, 3, 4, 5]);
  assert.equal(getFlushedCount(), 4);
  assert.equal(rows.length, 5);

  // Automatic retry with same _requestId returns original row cleanly (no duplicate row, no false error)
  const retrySameId = JSON.parse(sandbox.doPost(baseParams(1, 'one@co.com', 'req-id-0001')));
  assert.equal(retrySameId.result, 'success');
  assert.equal(retrySameId.row, 2);
  assert.equal(retrySameId.deduplicated, true);
  assert.equal(rows.length, 5);

  // Different marketing person submitting same email with a different _requestId is blocked
  const dupDifferentId = JSON.parse(sandbox.doPost(baseParams(5, 'ONE@co.com', 'req-id-0005')));
  assert.equal(dupDifferentId.result, 'error');
  assert.match(dupDifferentId.error, /already exists/i);
  assert.equal(rows.length, 5);

  // 2. lib/proxy.js serializes concurrent writes and auto-retries transient busy errors with same _requestId
  const { handleSubmitRequest } = require('../lib/proxy');
  const seenRequestIds = [];
  let transientAttempts = 0;
  let activeInFlight = 0;
  let maxConcurrent = 0;

  const makeMockReqRes = (email) => {
    let statusCode = 0;
    let bodyText = '';
    const req = {
      method: 'POST',
      url: '/api/submit',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: {
        'Recruiter Email': email,
        Name: 'Concurrent User',
        Role: 'HR',
        Company: 'ConcurrentCo',
        Location: 'Delhi',
        'Marketing Person': 'Amit'
      }
    };
    const res = {
      setHeader: () => {},
      set statusCode(code) { statusCode = code; },
      get statusCode() { return statusCode; },
      end: (txt) => { bodyText = txt; }
    };
    return { req, res, getOut: () => ({ statusCode, body: JSON.parse(bodyText) }) };
  };

  const jobs = ['u1@co.com', 'u2@co.com', 'u3@co.com', 'u4@co.com'].map((email, idx) => {
    const io = makeMockReqRes(email);
    const promise = handleSubmitRequest(io.req, io.res, {
      appsScriptUrl: 'https://script.google.com/macros/s/AKfycbxMockSecretDeploymentId1234567890/exec',
      retryDelayMs: 0,
      fetchImpl: async (_url, init) => {
        activeInFlight += 1;
        maxConcurrent = Math.max(maxConcurrent, activeInFlight);
        await new Promise((r) => setTimeout(r, 5));
        activeInFlight -= 1;

        const params = new URLSearchParams(init.body.toString());
        seenRequestIds.push(params.get('_requestId'));

        if (idx === 1 && transientAttempts === 0) {
          transientAttempts += 1;
          return { text: async () => JSON.stringify({ result: 'error', error: 'Server is busy. Please try again.' }) };
        }
        return { text: async () => JSON.stringify({ result: 'success', row: idx + 2 }) };
      }
    }).then(() => io.getOut());
    return promise;
  });

  const results = await Promise.all(jobs);
  assert.equal(maxConcurrent, 1, 'Writes must serialize strictly one at a time');
  assert.equal(transientAttempts, 1);
  assert.equal(results.every((r) => r.statusCode === 200 && r.body.result === 'success'), true);
  // Request 2 retried automatically using the exact same _requestId
  assert.equal(seenRequestIds.length, 5);
  assert.equal(seenRequestIds[1], seenRequestIds[2]);
});

test('vite.config.js: localApiPlugin handles /api routes without external proxy ECONNREFUSED', async () => {
  const viteConfigSrc = fs.readFileSync(path.join(ROOT, 'vite.config.js'), 'utf8');
  assert.equal(/script\.google\.com/i.test(viteConfigSrc), false);
  assert.equal(/AKfycb[A-Za-z0-9_-]*/.test(viteConfigSrc), false);

  const viteConfigModule = await import('../vite.config.js');
  const config = viteConfigModule.default;
  const plugin = config.plugins.find((p) => p && p.name === 'local-api-proxy');
  assert.ok(plugin, 'local-api-proxy plugin must exist');

  let middleware = null;
  plugin.configureServer({
    middlewares: {
      use: (fn) => {
        middleware = fn;
      }
    }
  });
  assert.equal(typeof middleware, 'function');

  // Non-API paths call next()
  let nextCalled = false;
  await middleware({ method: 'GET', url: '/src/App.jsx' }, {}, () => {
    nextCalled = true;
  });
  assert.equal(nextCalled, true);

  // /api/health returns 200 JSON directly
  const healthRes = await invokeHandler(
    (req, res) => middleware(req, res, () => {}),
    { method: 'GET', url: '/api/health' }
  );
  assert.equal(healthRes.status, 200);
  const parsed = JSON.parse(healthRes.text);
  assert.equal(parsed.status, 'ok');
  assert.equal(typeof parsed.configured, 'boolean');

  // Unknown /api route returns 404 JSON
  const notFoundRes = await invokeHandler(
    (req, res) => middleware(req, res, () => {}),
    { method: 'GET', url: '/api/unknown' }
  );
  assert.equal(notFoundRes.status, 404);
});

test('appscript.js & lib/proxy.js: parse urlencoded fallback, accept camelCase aliases, and name exact missing fields', async () => {
  const { sandbox, rows } = createAppsScriptHarness();
  const encodedBody = new URLSearchParams({
    'Recruiter Email': 'fallback@co.com',
    Name: 'Kiran',
    Role: 'Recruiter',
    Company: 'CoZ',
    Location: 'Hyderabad',
    'Marketing Person': 'Amit'
  }).toString();

  const fallbackRes = JSON.parse(
    sandbox.doPost({
      parameter: {},
      postData: {
        type: 'application/x-www-form-urlencoded;charset=UTF-8',
        length: encodedBody.length,
        contents: encodedBody
      }
    })
  );
  assert.equal(fallbackRes.result, 'success');
  assert.equal(rows[1][5], 'Hyderabad');
  assert.equal(rows[1][6], 'Amit');

  const missingRes = JSON.parse(
    sandbox.doPost({
      parameter: {
        'Recruiter Email': 'miss@co.com',
        Name: 'Kiran',
        Role: 'Recruiter',
        Company: 'CoZ'
      }
    })
  );
  assert.equal(missingRes.result, 'error');
  assert.equal(missingRes.error, 'Missing required field(s): Location, Marketing Person.');

  // Proxy accepts camelCase aliases and names exact missing fields
  const { handleSubmitRequest } = require('../lib/proxy');
  let status = 0;
  let out = '';
  await handleSubmitRequest(
    {
      method: 'POST',
      url: '/api/submit',
      headers: { 'content-type': 'application/json' },
      body: {
        recruiterEmail: 'camel@co.com',
        name: 'Ria',
        role: 'HR',
        company: 'CoX',
        location: 'Noida',
        marketingPerson: 'Amit'
      }
    },
    {
      setHeader: () => {},
      set statusCode(c) { status = c; },
      get statusCode() { return status; },
      end: (t) => { out = t; }
    },
    {
      appsScriptUrl: 'https://script.google.com/macros/s/AKfycbxMockSecretDeploymentId1234567890/exec',
      fetchImpl: async () => ({ text: async () => JSON.stringify({ result: 'success', row: 2 }) })
    }
  );
  assert.equal(status, 200);
  assert.deepEqual(JSON.parse(out), { result: 'success', row: 2 });
});

test('.gitignore excludes .env secrets from version control', () => {
  const gitignore = fs.readFileSync(GITIGNORE_PATH, 'utf8');
  assert.match(gitignore, /^\.env$/m);
  assert.match(gitignore, /^dist\/$/m);
});

test('SheetDataTable.jsx displays sequential 1,2,3 numbers newest-first instead of sheet row numbers', () => {
  const tableSrc = fs.readFileSync(
    path.join(ROOT, 'src', 'components', 'SheetDataTable.jsx'),
    'utf8'
  );
  assert.match(tableSrc, /useState\(\{\s*key:\s*'row',\s*dir:\s*'desc'\s*\}\)/);
  assert.match(tableSrc, /const serialNumber = \(currentPage - 1\) \* PAGE_SIZE \+ index \+ 1;/);
  assert.match(tableSrc, /<span className="row-badge">\{serialNumber\}<\/span>/);
  assert.equal(tableSrc.includes('#{String(item.row'), false);
});
