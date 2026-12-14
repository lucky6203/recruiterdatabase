const sheetName = 'Sheet1';
const defaultHeaders = [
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
];
const scriptProp = PropertiesService.getScriptProperties();

const MAX_PAYLOAD_BYTES = 8192;
const MAX_EMAIL_LENGTH = 254;
const MAX_FIELD_LENGTH = 120;
const MAX_URL_LENGTH = 300;
const MAX_NOTES_LENGTH = 300;
const DEFAULT_PAGE_LIMIT = 200;
const MAX_PAGE_LIMIT = 500;
const EMAIL_REGEX = /^[A-Za-z0-9][A-Za-z0-9._%+-]*@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/;
const HTTP_URL_REGEX = /^https?:\/\/[^\s/$.?#].[^\s]*$/i;
const FORBIDDEN_KEYS = { __proto__: true, constructor: true, prototype: true };

const ALLOWED_STATUSES = Object.assign(Object.create(null), {
  New: true,
  Emailed: true,
  Replied: true,
  Interview: true,
  Rejected: true
});

const HEADER_ALIASES = Object.assign(Object.create(null), {
  recruiteremail: ['recruitermail', 'email', 'mail'],
  recruitermail: ['recruiteremail', 'email', 'mail'],
  email: ['recruiteremail', 'recruitermail'],
  company: ['companyname', 'organization', 'org'],
  role: ['position', 'jobrole', 'designation', 'title'],
  name: ['recruitername', 'fullname'],
  location: ['city', 'recruiterlocation', 'office'],
  marketingperson: ['marketingpersonname', 'marketing', 'marketer', 'assignedto'],
  status: ['outreachstatus', 'stage'],
  linkedinurl: ['linkedin', 'profileurl'],
  notes: ['note', 'comment', 'comments']
});

function ValidationError(message) {
  this.name = 'ValidationError';
  this.message = message;
}
ValidationError.prototype = Object.create(Error.prototype);

function initialSetup() {
  const activeSpreadsheet = SpreadsheetApp.getActiveSpreadsheet();
  scriptProp.setProperty('key', activeSpreadsheet.getId());
}

function normalizeKey(key) {
  return String(key || '')
    .trim()
    .toLowerCase()
    .replace(/[\s_-]+/g, '');
}

function sanitizeText(value, maxLen) {
  if (value === null || value === undefined) {
    return '';
  }
  if (typeof value === 'object') {
    throw new ValidationError('Invalid field value type.');
  }
  const cleaned = String(value)
    .replace(/[\u0000-\u001F\u007F]+/g, ' ')
    .trim()
    .slice(0, maxLen);

  // Neutralize Google Sheets formula injection (=, +, -, @)
  if (/^[=+\-@]/.test(cleaned)) {
    return "'" + cleaned;
  }
  return cleaned;
}

function sanitizeOptionalUrl(value) {
  if (value === null || value === undefined || value === '') {
    return '';
  }
  if (typeof value === 'object') {
    throw new ValidationError('Invalid URL field type.');
  }
  const cleaned = String(value)
    .replace(/[\u0000-\u001F\u007F]+/g, '')
    .trim();
  if (!cleaned) {
    return '';
  }
  if (cleaned.length > MAX_URL_LENGTH || !HTTP_URL_REGEX.test(cleaned)) {
    throw new ValidationError('LinkedIn URL must be a valid http:// or https:// URL.');
  }
  return cleaned;
}

function resolveRawValue(header, data, normalizedData) {
  if (!FORBIDDEN_KEYS[header] && Object.prototype.hasOwnProperty.call(data, header)) {
    return data[header];
  }

  const normalizedHeader = normalizeKey(header);
  if (Object.prototype.hasOwnProperty.call(normalizedData, normalizedHeader)) {
    return normalizedData[normalizedHeader];
  }

  const candidates = HEADER_ALIASES[normalizedHeader] || [];
  for (let i = 0; i < candidates.length; i++) {
    if (Object.prototype.hasOwnProperty.call(normalizedData, candidates[i])) {
      return normalizedData[candidates[i]];
    }
  }

  return '';
}

function safeEquals(a, b) {
  const strA = String(a || '');
  const strB = String(b || '');
  if (strA.length !== strB.length) {
    return false;
  }
  let diff = 0;
  for (let i = 0; i < strA.length; i++) {
    diff |= strA.charCodeAt(i) ^ strB.charCodeAt(i);
  }
  return diff === 0;
}

function checkSecurityGate(normalizedData) {
  const honeypot = normalizedData.honeypot || '';
  if (String(honeypot).trim() !== '') {
    throw new ValidationError('Invalid submission.');
  }

  const apiSecret = scriptProp.getProperty('API_SECRET');
  if (apiSecret) {
    const providedToken = normalizedData.token || '';
    if (!safeEquals(providedToken, apiSecret)) {
      throw new ValidationError('Unauthorized request.');
    }
  }
}

function parseIncomingData(e) {
  if (!e) {
    throw new ValidationError('Missing request payload.');
  }

  if (e.postData && typeof e.postData.length === 'number' && e.postData.length > MAX_PAYLOAD_BYTES) {
    throw new ValidationError('Request payload is too large.');
  }

  if (e.postData && e.postData.contents && e.postData.type && e.postData.type.indexOf('application/json') !== -1) {
    if (e.postData.contents.length > MAX_PAYLOAD_BYTES) {
      throw new ValidationError('Request payload is too large.');
    }
    let parsed;
    try {
      parsed = JSON.parse(e.postData.contents);
    } catch (_err) {
      throw new ValidationError('Malformed JSON payload.');
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new ValidationError('JSON payload must be an object.');
    }
    return parsed;
  }

  if (
    e.postData &&
    e.postData.contents &&
    e.postData.type &&
    e.postData.type.indexOf('application/x-www-form-urlencoded') !== -1 &&
    (!e.parameter || Object.keys(e.parameter).length === 0)
  ) {
    const out = Object.create(null);
    const pairs = String(e.postData.contents).split('&');
    for (let i = 0; i < pairs.length; i++) {
      if (!pairs[i]) continue;
      const eqIdx = pairs[i].indexOf('=');
      const rawK = eqIdx === -1 ? pairs[i] : pairs[i].slice(0, eqIdx);
      const rawV = eqIdx === -1 ? '' : pairs[i].slice(eqIdx + 1);
      const k = decodeURIComponent(rawK.replace(/\+/g, ' '));
      const v = decodeURIComponent(rawV.replace(/\+/g, ' '));
      if (!FORBIDDEN_KEYS[k]) {
        out[k] = v;
      }
    }
    return out;
  }

  return e.parameter || {};
}

function buildNormalizedMap(data) {
  const normalizedData = Object.create(null);
  const keys = Object.keys(data);

  for (let i = 0; i < keys.length; i++) {
    const key = keys[i];
    if (FORBIDDEN_KEYS[key] || !Object.prototype.hasOwnProperty.call(data, key)) {
      continue;
    }
    const norm = normalizeKey(key);
    if (!norm || FORBIDDEN_KEYS[norm]) {
      continue;
    }
    normalizedData[norm] = data[key];
  }
  return normalizedData;
}

function validateAndNormalizePayload(data, normalizedData) {
  const rawEmail = resolveRawValue('Recruiter Email', data, normalizedData);
  const email = typeof rawEmail === 'string'
    ? rawEmail.replace(/[\u0000-\u001F\u007F]+/g, '').trim()
    : '';
  if (!email || email.length > MAX_EMAIL_LENGTH || !EMAIL_REGEX.test(email)) {
    throw new ValidationError('Please provide a valid Recruiter Email.');
  }

  const name = sanitizeText(resolveRawValue('Name', data, normalizedData), MAX_FIELD_LENGTH);
  const role = sanitizeText(resolveRawValue('Role', data, normalizedData), MAX_FIELD_LENGTH);
  const company = sanitizeText(resolveRawValue('Company', data, normalizedData), MAX_FIELD_LENGTH);
  const location = sanitizeText(resolveRawValue('Location', data, normalizedData), MAX_FIELD_LENGTH);
  const marketingPerson = sanitizeText(
    resolveRawValue('Marketing Person', data, normalizedData),
    MAX_FIELD_LENGTH
  );

  const missing = [];
  if (!name) missing.push('Name');
  if (!role) missing.push('Role');
  if (!company) missing.push('Company');
  if (!location) missing.push('Location');
  if (!marketingPerson) missing.push('Marketing Person');
  if (missing.length > 0) {
    throw new ValidationError('Missing required field(s): ' + missing.join(', ') + '.');
  }

  const rawStatus = sanitizeText(resolveRawValue('Status', data, normalizedData), 30);
  const status = rawStatus ? (ALLOWED_STATUSES[rawStatus] ? rawStatus : '') : 'New';
  if (!status) {
    throw new ValidationError('Invalid recruiter status.');
  }

  const linkedinUrl = sanitizeOptionalUrl(resolveRawValue('LinkedIn URL', data, normalizedData));
  const notes = sanitizeText(resolveRawValue('Notes', data, normalizedData), MAX_NOTES_LENGTH);

  return {
    recruiteremail: email,
    name: name,
    role: role,
    company: company,
    location: location,
    marketingperson: marketingPerson,
    status: status,
    linkedinurl: linkedinUrl,
    notes: notes
  };
}

function jsonResponse(payload) {
  return ContentService
    .createTextOutput(JSON.stringify(payload))
    .setMimeType(ContentService.MimeType.JSON);
}

function getTargetSheet() {
  const storedKey = scriptProp.getProperty('key');
  const doc = storedKey
    ? SpreadsheetApp.openById(storedKey)
    : SpreadsheetApp.getActiveSpreadsheet();
  const sheet = doc.getSheetByName(sheetName) || doc.getSheets()[0];
  if (!sheet) {
    throw new Error('Target sheet not found.');
  }
  return sheet;
}

function ensureRequiredHeaders(sheet) {
  if (sheet.getLastRow() === 0 || sheet.getLastColumn() === 0) {
    sheet.getRange(1, 1, 1, defaultHeaders.length).setValues([defaultHeaders]);
    return defaultHeaders.slice();
  }

  const existing = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0];
  const existingMap = Object.create(null);
  for (let i = 0; i < existing.length; i++) {
    existingMap[normalizeKey(existing[i])] = true;
  }

  const missing = [];
  for (let j = 0; j < defaultHeaders.length; j++) {
    if (!existingMap[normalizeKey(defaultHeaders[j])]) {
      missing.push(defaultHeaders[j]);
    }
  }

  if (missing.length > 0) {
    sheet.getRange(1, existing.length + 1, 1, missing.length).setValues([missing]);
    return existing.concat(missing);
  }
  return existing;
}

function findEmailColumnIndex(headers) {
  for (let i = 0; i < headers.length; i++) {
    const norm = normalizeKey(headers[i]);
    if (norm === 'recruiteremail' || norm === 'recruitermail' || norm === 'email') {
      return i;
    }
  }
  return -1;
}

function hasDuplicateEmail(sheet, headers, email, excludeRow) {
  const lastRow = sheet.getLastRow();
  if (lastRow <= 1) {
    return false;
  }
  const emailColIdx = findEmailColumnIndex(headers);
  if (emailColIdx === -1) {
    return false;
  }
  const target = email.toLowerCase();
  const emailValues = sheet.getRange(2, emailColIdx + 1, lastRow - 1, 1).getValues();
  for (let i = 0; i < emailValues.length; i++) {
    const rowNum = i + 2;
    if (excludeRow && rowNum === excludeRow) {
      continue;
    }
    const existingEmail = String(emailValues[i][0] || '').trim().toLowerCase();
    if (existingEmail && existingEmail === target) {
      return true;
    }
  }
  return false;
}

function parseTargetRowNumber(rawRow, lastRow) {
  const num = Number(rawRow);
  if (!Number.isInteger(num) || num < 2 || num > lastRow) {
    throw new ValidationError('Invalid target row number.');
  }
  return num;
}

function buildRowCells(headers, rawData, normalizedData, validated, existingDateValue) {
  return headers.map(function (header, idx) {
    const normHeader = normalizeKey(header);
    if (normHeader === 'date') {
      return existingDateValue !== undefined ? existingDateValue[idx] || new Date() : new Date();
    }
    if (normHeader === 'recruiteremail' || normHeader === 'recruitermail' || normHeader === 'email') {
      return validated.recruiteremail;
    }
    if (normHeader === 'name' || normHeader === 'recruitername' || normHeader === 'fullname') {
      return validated.name;
    }
    if (normHeader === 'role' || normHeader === 'position' || normHeader === 'jobrole' || normHeader === 'designation' || normHeader === 'title') {
      return validated.role;
    }
    if (normHeader === 'company' || normHeader === 'companyname' || normHeader === 'organization' || normHeader === 'org') {
      return validated.company;
    }
    if (normHeader === 'location' || normHeader === 'city' || normHeader === 'recruiterlocation' || normHeader === 'office') {
      return validated.location;
    }
    if (normHeader === 'marketingperson' || normHeader === 'marketingpersonname' || normHeader === 'marketing' || normHeader === 'marketer' || normHeader === 'assignedto') {
      return validated.marketingperson;
    }
    if (normHeader === 'status' || normHeader === 'outreachstatus' || normHeader === 'stage') {
      return validated.status;
    }
    if (normHeader === 'linkedinurl' || normHeader === 'linkedin' || normHeader === 'profileurl') {
      return validated.linkedinurl;
    }
    if (normHeader === 'notes' || normHeader === 'note' || normHeader === 'comment' || normHeader === 'comments') {
      return validated.notes;
    }
    return sanitizeText(resolveRawValue(header, rawData, normalizedData), MAX_FIELD_LENGTH);
  });
}

function formatCellForJson(value) {
  if (value === null || value === undefined) {
    return '';
  }
  if (value instanceof Date || (typeof value === 'object' && typeof value.toISOString === 'function')) {
    return value.toISOString();
  }
  return String(value);
}

function doGet(e) {
  const params = (e && e.parameter) ? e.parameter : {};
  if (params.action !== 'list') {
    return jsonResponse({ result: 'ready', message: 'Apps Script Web App is active.' });
  }

  try {
    const apiSecret = scriptProp.getProperty('API_SECRET');
    if (apiSecret && !safeEquals(params._token || '', apiSecret)) {
      return jsonResponse({ result: 'error', error: 'Unauthorized request.' });
    }

    const sheet = getTargetSheet();
    const lastRow = sheet.getLastRow();
    const lastCol = sheet.getLastColumn();
    if (lastRow <= 1 || lastCol === 0) {
      return jsonResponse({
        result: 'success',
        rows: [],
        page: 1,
        limit: DEFAULT_PAGE_LIMIT,
        totalRows: 0,
        totalPages: 1
      });
    }

    const parsedLimit = Number(params.limit);
    const limit = Number.isInteger(parsedLimit) && parsedLimit > 0
      ? Math.min(parsedLimit, MAX_PAGE_LIMIT)
      : DEFAULT_PAGE_LIMIT;
    const totalRows = lastRow - 1;
    const totalPages = Math.max(1, Math.ceil(totalRows / limit));
    const parsedPage = Number(params.page);
    const page = Number.isInteger(parsedPage) && parsedPage > 0
      ? Math.min(parsedPage, totalPages)
      : 1;

    // Fetch newest-first slice for the requested page
    const endRow = lastRow - (page - 1) * limit;
    const startRow = Math.max(2, endRow - limit + 1);
    const numRows = endRow - startRow + 1;

    const headers = sheet.getRange(1, 1, 1, lastCol).getValues()[0];
    const values = numRows > 0 ? sheet.getRange(startRow, 1, numRows, lastCol).getValues() : [];

    const rows = [];
    for (let i = values.length - 1; i >= 0; i--) {
      const rowValues = values[i];
      const entry = {
        row: startRow + i,
        date: '',
        recruiterEmail: '',
        name: '',
        role: '',
        company: '',
        location: '',
        marketingPerson: '',
        status: 'New',
        linkedinUrl: '',
        notes: ''
      };

      for (let c = 0; c < headers.length; c++) {
        const normHeader = normalizeKey(headers[c]);
        const cellText = formatCellForJson(rowValues[c]);
        if (normHeader === 'date') {
          entry.date = cellText;
        } else if (normHeader === 'recruiteremail' || normHeader === 'recruitermail' || normHeader === 'email') {
          entry.recruiterEmail = cellText;
        } else if (normHeader === 'name' || normHeader === 'recruitername' || normHeader === 'fullname') {
          entry.name = cellText;
        } else if (normHeader === 'role' || normHeader === 'position' || normHeader === 'jobrole' || normHeader === 'designation' || normHeader === 'title') {
          entry.role = cellText;
        } else if (normHeader === 'company' || normHeader === 'companyname' || normHeader === 'organization' || normHeader === 'org') {
          entry.company = cellText;
        } else if (normHeader === 'location' || normHeader === 'city' || normHeader === 'recruiterlocation' || normHeader === 'office') {
          entry.location = cellText;
        } else if (normHeader === 'marketingperson' || normHeader === 'marketingpersonname' || normHeader === 'marketing' || normHeader === 'marketer' || normHeader === 'assignedto') {
          entry.marketingPerson = cellText;
        } else if (normHeader === 'status' || normHeader === 'outreachstatus' || normHeader === 'stage') {
          entry.status = cellText || 'New';
        } else if (normHeader === 'linkedinurl' || normHeader === 'linkedin' || normHeader === 'profileurl') {
          entry.linkedinUrl = cellText;
        } else if (normHeader === 'notes' || normHeader === 'note' || normHeader === 'comment' || normHeader === 'comments') {
          entry.notes = cellText;
        }
      }

      rows.push(entry);
    }

    return jsonResponse({
      result: 'success',
      rows: rows,
      page: page,
      limit: limit,
      totalRows: totalRows,
      totalPages: totalPages
    });
  } catch (error) {
    console.error('doGet list failed:', error);
    return jsonResponse({ result: 'error', error: 'Unable to load sheet data.' });
  }
}

function getSafeRequestId(normalizedData) {
  const raw = String(normalizedData.requestid || '').trim();
  return /^[A-Za-z0-9_-]{8,80}$/.test(raw) ? raw : '';
}

function getScriptCacheSafe() {
  if (typeof CacheService !== 'undefined' && CacheService && typeof CacheService.getScriptCache === 'function') {
    return CacheService.getScriptCache();
  }
  return null;
}

function doPost(e) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(25000)) {
    return jsonResponse({ result: 'error', error: 'Server is busy. Please try again.' });
  }

  try {
    const rawData = parseIncomingData(e);
    const normalizedData = buildNormalizedMap(rawData);
    checkSecurityGate(normalizedData);

    const action = String(normalizedData.action || 'create').trim().toLowerCase();

    if (action !== 'create') {
      throw new ValidationError('Modifications to existing records are disabled.');
    }

    const requestId = getSafeRequestId(normalizedData);
    const cache = requestId ? getScriptCacheSafe() : null;
    if (cache) {
      const cachedRow = cache.get('req_' + requestId);
      if (cachedRow) {
        return jsonResponse({ result: 'success', row: Number(cachedRow), deduplicated: true });
      }
    }

    const validated = validateAndNormalizePayload(rawData, normalizedData);
    const sheet = getTargetSheet();
    const headers = ensureRequiredHeaders(sheet);

    if (hasDuplicateEmail(sheet, headers, validated.recruiteremail, null)) {
      throw new ValidationError('A recruiter with this email already exists.');
    }

    const nextRow = sheet.getLastRow() + 1;
    const newRow = buildRowCells(headers, rawData, normalizedData, validated);
    sheet.getRange(nextRow, 1, 1, newRow.length).setValues([newRow]);

    // Flush immediately before releasing lock so next concurrent request sees the new row
    if (typeof SpreadsheetApp.flush === 'function') {
      SpreadsheetApp.flush();
    }

    if (cache) {
      cache.put('req_' + requestId, String(nextRow), 21600);
    }

    return jsonResponse({ result: 'success', row: nextRow });
  } catch (error) {
    if (error instanceof ValidationError) {
      return jsonResponse({ result: 'error', error: error.message });
    }
    console.error('doPost failed:', error);
    return jsonResponse({ result: 'error', error: 'Unable to save submission. Please try again later.' });
  } finally {
    if (lock.hasLock()) {
      lock.releaseLock();
    }
  }
}
