export const EMAIL_REGEX = /^[A-Za-z0-9][A-Za-z0-9._%+-]*@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/;
export const HTTP_URL_REGEX = /^https?:\/\/[^\s/$.?#].[^\s]*$/i;
export const MAX_EMAIL_LENGTH = 254;
export const MAX_FIELD_LENGTH = 120;
export const MAX_URL_LENGTH = 300;
export const MAX_NOTES_LENGTH = 300;
export const RECRUITER_STATUSES = ['New', 'Emailed', 'Replied', 'Interview', 'Rejected'];

/**
 * Validates and trims recruiter form inputs before submission.
 * Returns an error string when invalid, or empty string when valid.
 */
export function validateRecruiterInput(values) {
  const email = String(values.email || '').trim();
  const name = String(values.name || '').trim();
  const role = String(values.role || '').trim();
  const company = String(values.company || '').trim();
  const location = String(values.location || '').trim();
  const marketingPerson = String(values.marketingPerson || '').trim();
  const status = String(values.status || 'New').trim();
  const linkedinUrl = String(values.linkedinUrl || '').trim();
  const notes = String(values.notes || '').trim();

  if (!email || email.length > MAX_EMAIL_LENGTH || !EMAIL_REGEX.test(email)) {
    return 'Please enter a valid recruiter email address.';
  }
  if (!name || name.length > MAX_FIELD_LENGTH) {
    return 'Please enter a valid name (max 120 characters).';
  }
  if (!role || role.length > MAX_FIELD_LENGTH) {
    return 'Please enter a valid role (max 120 characters).';
  }
  if (!company || company.length > MAX_FIELD_LENGTH) {
    return 'Please enter a valid company name (max 120 characters).';
  }
  if (!location || location.length > MAX_FIELD_LENGTH) {
    return 'Please enter a valid location (max 120 characters).';
  }
  if (!marketingPerson || marketingPerson.length > MAX_FIELD_LENGTH) {
    return 'Please enter a valid marketing person name (max 120 characters).';
  }
  if (!RECRUITER_STATUSES.includes(status)) {
    return 'Please select a valid outreach status.';
  }
  if (linkedinUrl && (linkedinUrl.length > MAX_URL_LENGTH || !HTTP_URL_REGEX.test(linkedinUrl))) {
    return 'LinkedIn URL must start with http:// or https:// (max 300 characters).';
  }
  if (notes.length > MAX_NOTES_LENGTH) {
    return 'Notes must be 300 characters or fewer.';
  }
  return '';
}

/**
 * Converts a timestamp or date string into a YYYY-MM-DD key in local time.
 */
export function toLocalDateKey(rawDate) {
  if (!rawDate) return '';
  const str = String(rawDate).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(str)) {
    return str;
  }
  const parsed = new Date(str);
  if (Number.isNaN(parsed.getTime())) {
    return '';
  }
  const year = parsed.getFullYear();
  const month = String(parsed.getMonth() + 1).padStart(2, '0');
  const day = String(parsed.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/**
 * Filters recruiter rows by global search (name/email), role, company, status, and date.
 */
export function filterRecruiters(rows, filters) {
  if (!Array.isArray(rows)) return [];
  const searchQuery = String((filters && filters.search) || '').trim().toLowerCase();
  const roleQuery = String((filters && filters.role) || '').trim().toLowerCase();
  const companyQuery = String((filters && filters.company) || '').trim().toLowerCase();
  const statusQuery = String((filters && filters.status) || '').trim();
  const dateQuery = String((filters && filters.date) || '').trim();

  if (!searchQuery && !roleQuery && !companyQuery && !statusQuery && !dateQuery) {
    return rows;
  }

  return rows.filter((item) => {
    const nameText = String((item && item.name) || '').toLowerCase();
    const emailText = String((item && item.recruiterEmail) || '').toLowerCase();
    const roleText = String((item && item.role) || '').toLowerCase();
    const companyText = String((item && item.company) || '').toLowerCase();
    const locationText = String((item && item.location) || '').toLowerCase();
    const marketingText = String((item && item.marketingPerson) || '').toLowerCase();
    const statusText = String((item && item.status) || 'New').trim();

    const matchesSearch =
      !searchQuery ||
      nameText.includes(searchQuery) ||
      emailText.includes(searchQuery) ||
      locationText.includes(searchQuery) ||
      marketingText.includes(searchQuery);
    const matchesRole = !roleQuery || roleText.includes(roleQuery);
    const matchesCompany = !companyQuery || companyText.includes(companyQuery);
    const matchesStatus = !statusQuery || statusText === statusQuery;
    const matchesDate = !dateQuery || toLocalDateKey(item && item.date) === dateQuery;

    return matchesSearch && matchesRole && matchesCompany && matchesStatus && matchesDate;
  });
}

/**
 * Returns a sorted copy of recruiter rows by the chosen column and direction.
 */
export function sortRecruiters(rows, sortConfig) {
  if (!Array.isArray(rows)) return [];
  const key = (sortConfig && sortConfig.key) || 'row';
  const dir = (sortConfig && sortConfig.dir) === 'asc' ? 1 : -1;

  return rows.slice().sort((a, b) => {
    if (key === 'row') {
      return ((Number(a.row) || 0) - (Number(b.row) || 0)) * dir;
    }
    if (key === 'date') {
      const timeA = Date.parse(a.date || '') || 0;
      const timeB = Date.parse(b.date || '') || 0;
      return (timeA - timeB) * dir;
    }
    const strA = String((a && a[key]) || '').toLowerCase();
    const strB = String((b && b[key]) || '').toLowerCase();
    return strA.localeCompare(strB) * dir;
  });
}

/**
 * Computes summary dashboard metrics from all loaded recruiter records.
 */
export function computeDirectoryStats(rows, todayKey) {
  if (!Array.isArray(rows) || rows.length === 0) {
    return { total: 0, addedToday: 0, uniqueCompanies: 0 };
  }
  const activeToday = todayKey || toLocalDateKey(new Date().toISOString());
  const companies = new Set();
  let addedToday = 0;

  for (const item of rows) {
    if (toLocalDateKey(item && item.date) === activeToday) {
      addedToday += 1;
    }
    const company = String((item && item.company) || '').trim().toLowerCase();
    if (company) {
      companies.add(company);
    }
  }

  return {
    total: rows.length,
    addedToday,
    uniqueCompanies: companies.size
  };
}

/**
 * Formats an ISO timestamp string into a readable local date/time.
 */
export function formatDisplayDate(rawDate) {
  if (!rawDate) return '-';
  const parsed = new Date(rawDate);
  if (Number.isNaN(parsed.getTime())) {
    return String(rawDate);
  }
  return parsed.toLocaleString();
}

/**
 * Splits a timestamp into compact date and time labels for clean table display.
 */
export function formatDateParts(rawDate) {
  if (!rawDate) return { dateLabel: '-', timeLabel: '' };
  const parsed = new Date(rawDate);
  if (Number.isNaN(parsed.getTime())) {
    return { dateLabel: String(rawDate), timeLabel: '' };
  }
  return {
    dateLabel: parsed.toLocaleDateString(undefined, {
      month: 'short',
      day: 'numeric',
      year: 'numeric'
    }),
    timeLabel: parsed.toLocaleTimeString(undefined, {
      hour: 'numeric',
      minute: '2-digit'
    })
  };
}
