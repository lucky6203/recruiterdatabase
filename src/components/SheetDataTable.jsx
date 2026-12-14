import { useEffect, useMemo, useState } from 'react';
import {
  EMAIL_REGEX,
  HTTP_URL_REGEX,
  RECRUITER_STATUSES,
  computeDirectoryStats,
  filterRecruiters,
  formatDateParts,
  sortRecruiters
} from '../utils/validation';

const PAGE_SIZE = 10;

function getRoleToneClass(roleText) {
  const str = String(roleText || '').trim().toLowerCase();
  let hash = 0;
  for (let i = 0; i < str.length; i++) {
    hash = (hash * 31 + str.charCodeAt(i)) % 5;
  }
  return `role-pill role-tone-${Math.abs(hash)}`;
}

function getStatusBadgeClass(statusValue) {
  const key = String(statusValue || 'New').trim().toLowerCase();
  return `status-badge status-${key}`;
}

/**
 * Right-aligned read-only recruiter directory with summary stats, multi-filter search,
 * column sorting, copy/mailto actions, and pagination.
 */
export default function SheetDataTable({
  rows,
  hasLoaded,
  isLoading,
  error,
  onViewData
}) {
  const [searchFilter, setSearchFilter] = useState('');
  const [roleFilter, setRoleFilter] = useState('');
  const [companyFilter, setCompanyFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [dateFilter, setDateFilter] = useState('');
  const [sortConfig, setSortConfig] = useState({ key: 'row', dir: 'desc' });
  const [currentPage, setCurrentPage] = useState(1);
  const [copiedRow, setCopiedRow] = useState(null);

  const hasActiveFilters =
    searchFilter.trim() !== '' ||
    roleFilter.trim() !== '' ||
    companyFilter.trim() !== '' ||
    statusFilter.trim() !== '' ||
    dateFilter.trim() !== '';

  const stats = useMemo(() => computeDirectoryStats(rows), [rows]);

  const filteredRows = useMemo(
    () =>
      filterRecruiters(rows, {
        search: searchFilter,
        role: roleFilter,
        company: companyFilter,
        status: statusFilter,
        date: dateFilter
      }),
    [rows, searchFilter, roleFilter, companyFilter, statusFilter, dateFilter]
  );

  const sortedRows = useMemo(
    () => sortRecruiters(filteredRows, sortConfig),
    [filteredRows, sortConfig]
  );

  const totalPages = Math.max(1, Math.ceil(sortedRows.length / PAGE_SIZE));

  useEffect(() => {
    setCurrentPage(1);
  }, [searchFilter, roleFilter, companyFilter, statusFilter, dateFilter, rows.length]);

  useEffect(() => {
    if (currentPage > totalPages) {
      setCurrentPage(totalPages);
    }
  }, [currentPage, totalPages]);

  const pagedRows = useMemo(() => {
    const start = (currentPage - 1) * PAGE_SIZE;
    return sortedRows.slice(start, start + PAGE_SIZE);
  }, [sortedRows, currentPage]);

  function clearFilters() {
    setSearchFilter('');
    setRoleFilter('');
    setCompanyFilter('');
    setStatusFilter('');
    setDateFilter('');
  }

  function handleSort(columnKey) {
    setSortConfig((prev) => {
      if (prev.key === columnKey) {
        return { key: columnKey, dir: prev.dir === 'asc' ? 'desc' : 'asc' };
      }
      return { key: columnKey, dir: columnKey === 'row' || columnKey === 'date' ? 'desc' : 'asc' };
    });
  }

  function renderSortArrow(columnKey) {
    if (sortConfig.key !== columnKey) return '';
    return sortConfig.dir === 'asc' ? ' ↑' : ' ↓';
  }

  async function handleCopyEmail(rowNum, email) {
    if (!email || !navigator.clipboard || typeof navigator.clipboard.writeText !== 'function') {
      return;
    }
    try {
      await navigator.clipboard.writeText(email);
      setCopiedRow(rowNum);
      setTimeout(() => {
        setCopiedRow((prev) => (prev === rowNum ? null : prev));
      }, 1500);
    } catch (_err) {
      // Clipboard write unavailable or denied
    }
  }

  const countText = !hasLoaded
    ? 'Click "View Recruiter" to load saved records from Google Sheets.'
    : rows.length === 0
      ? 'Total records: 0'
      : hasActiveFilters
        ? `Showing ${sortedRows.length} of ${rows.length} record${rows.length === 1 ? '' : 's'}`
        : `Showing ${rows.length} record${rows.length === 1 ? '' : 's'} (newest first)`;

  return (
    <section className="card data-card" aria-labelledby="data-heading">
      <div className="data-header">
        <div>
          <div className="data-title-row">
            <span className="eyebrow">Recruiter Directory</span>
            {hasLoaded && (
              <span className="count-badge">
                {hasActiveFilters ? `${sortedRows.length}/${rows.length}` : rows.length}
              </span>
            )}
          </div>
          <h2 id="data-heading">View Recruiter</h2>
          <p id="data-count">{countText}</p>
        </div>
        <div className="header-actions">
          <button
            id="view-data-btn"
            className="btn-view"
            type="button"
            onClick={onViewData}
            disabled={isLoading}
          >
            {isLoading ? 'Loading...' : hasLoaded ? 'Refresh' : 'View Recruiter'}
          </button>
        </div>
      </div>

      {hasLoaded && (
        <div className="stats-grid" aria-label="Recruiter summary metrics">
          <div className="stat-card">
            <span className="stat-label">Total Recruiters</span>
            <strong className="stat-value" id="stat-total">{stats.total}</strong>
          </div>
          <div className="stat-card">
            <span className="stat-label">Added Today</span>
            <strong className="stat-value" id="stat-today">{stats.addedToday}</strong>
          </div>
          <div className="stat-card">
            <span className="stat-label">Unique Companies</span>
            <strong className="stat-value" id="stat-companies">{stats.uniqueCompanies}</strong>
          </div>
        </div>
      )}

      {hasLoaded && rows.length > 0 && (
        <div className="filter-bar" role="search" aria-label="Filter recruiters">
          <div className="filter-field">
            <label htmlFor="filter-search">Search Directory</label>
            <input
              id="filter-search"
              type="search"
              maxLength={120}
              placeholder="Name, email, location, marketing..."
              value={searchFilter}
              onChange={(e) => setSearchFilter(e.target.value)}
            />
          </div>
          <div className="filter-field">
            <label htmlFor="filter-role">Find by Role</label>
            <input
              id="filter-role"
              type="search"
              maxLength={120}
              placeholder="e.g. Technical Recruiter"
              value={roleFilter}
              onChange={(e) => setRoleFilter(e.target.value)}
            />
          </div>
          <div className="filter-field">
            <label htmlFor="filter-company">Find by Company</label>
            <input
              id="filter-company"
              type="search"
              maxLength={120}
              placeholder="e.g. Acme Corp"
              value={companyFilter}
              onChange={(e) => setCompanyFilter(e.target.value)}
            />
          </div>
          <div className="filter-field">
            <label htmlFor="filter-status">Status</label>
            <select
              id="filter-status"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
            >
              <option value="">All Statuses</option>
              {RECRUITER_STATUSES.map((opt) => (
                <option key={opt} value={opt}>
                  {opt}
                </option>
              ))}
            </select>
          </div>
          <div className="filter-field">
            <label htmlFor="filter-date">Find by Date</label>
            <input
              id="filter-date"
              type="date"
              value={dateFilter}
              onChange={(e) => setDateFilter(e.target.value)}
            />
          </div>
          <button
            id="clear-filters-btn"
            className="btn-secondary"
            type="button"
            onClick={clearFilters}
            disabled={!hasActiveFilters}
          >
            Clear
          </button>
        </div>
      )}

      {error && (
        <div id="data-status" className="status error" role="status" aria-live="polite">
          {error}
        </div>
      )}

      {!hasLoaded && (
        <div id="data-placeholder" className="empty-note">
          No records loaded yet. Click &quot;View Recruiter&quot; to fetch entries from the sheet.
        </div>
      )}

      {hasLoaded && rows.length === 0 && (
        <div id="data-placeholder" className="empty-note">
          No entries found in the Google Sheet yet.
        </div>
      )}

      {hasLoaded && rows.length > 0 && sortedRows.length === 0 && (
        <div id="data-placeholder" className="empty-note">
          No recruiters match your current search or filter criteria.
        </div>
      )}

      {hasLoaded && pagedRows.length > 0 && (
        <>
          <div id="data-table-wrap" className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>
                    <button type="button" className="sort-btn" onClick={() => handleSort('row')}>
                      #{renderSortArrow('row')}
                    </button>
                  </th>
                  <th className="th-left">
                    <button type="button" className="sort-btn" onClick={() => handleSort('name')}>
                      Recruiter{renderSortArrow('name')}
                    </button>
                  </th>
                  <th>Role</th>
                  <th>
                    <button type="button" className="sort-btn" onClick={() => handleSort('company')}>
                      Company{renderSortArrow('company')}
                    </button>
                  </th>
                  <th>
                    <button
                      type="button"
                      className="sort-btn"
                      onClick={() => handleSort('marketingPerson')}
                    >
                      Marketing Person{renderSortArrow('marketingPerson')}
                    </button>
                  </th>
                  <th>
                    <button type="button" className="sort-btn" onClick={() => handleSort('status')}>
                      Status{renderSortArrow('status')}
                    </button>
                  </th>
                  <th>
                    <button type="button" className="sort-btn" onClick={() => handleSort('date')}>
                      Added{renderSortArrow('date')}
                    </button>
                  </th>
                </tr>
              </thead>
              <tbody id="data-tbody">
                {pagedRows.map((item, index) => {
                  const serialNumber = (currentPage - 1) * PAGE_SIZE + index + 1;
                  const rowEmail = String(item.recruiterEmail || '');
                  const isSafeEmail = EMAIL_REGEX.test(rowEmail);
                  const isSafeLinkedIn =
                    item.linkedinUrl && HTTP_URL_REGEX.test(String(item.linkedinUrl));
                  const rowStatus = RECRUITER_STATUSES.includes(item.status)
                    ? item.status
                    : 'New';
                  const dateParts = formatDateParts(item.date);

                  return (
                    <tr key={String(item.row) + '-' + rowEmail}>
                      <td className="col-row">
                        <span className="row-badge">{serialNumber}</span>
                      </td>
                      <td className="col-recruiter">
                        <div className="recruiter-top">
                          <span className="recruiter-name">{String(item.name || '')}</span>
                          {isSafeLinkedIn && (
                            <a
                              className="linkedin-link"
                              href={String(item.linkedinUrl)}
                              target="_blank"
                              rel="noopener noreferrer"
                            >
                              LinkedIn ↗
                            </a>
                          )}
                        </div>
                        <div className="email-cell">
                          {isSafeEmail ? (
                            <a className="email-link" href={`mailto:${rowEmail}`}>
                              {rowEmail}
                            </a>
                          ) : (
                            <span className="email-text">{rowEmail}</span>
                          )}
                          {rowEmail && (
                            <button
                              type="button"
                              className={`mini-btn copy-btn${copiedRow === item.row ? ' copied' : ''}`}
                              onClick={() => handleCopyEmail(item.row, rowEmail)}
                              title="Copy email"
                            >
                              {copiedRow === item.row ? 'Copied!' : 'Copy'}
                            </button>
                          )}
                        </div>
                        {item.notes && <div className="row-notes">{String(item.notes)}</div>}
                      </td>
                      <td className="col-nowrap">
                        <span className={getRoleToneClass(item.role)}>
                          {String(item.role || '')}
                        </span>
                      </td>
                      <td className="col-nowrap">
                        <div className="company-stack">
                          <span className="company-tag">{String(item.company || '')}</span>
                          {item.location && (
                            <span className="location-tag">{String(item.location)}</span>
                          )}
                        </div>
                      </td>
                      <td className="col-nowrap">
                        {item.marketingPerson ? (
                          <span className="marketing-pill">{String(item.marketingPerson)}</span>
                        ) : (
                          <span className="muted-dash">-</span>
                        )}
                      </td>
                      <td className="col-nowrap">
                        <span className={getStatusBadgeClass(rowStatus)}>{rowStatus}</span>
                      </td>
                      <td className="col-date">
                        <div className="date-main">{dateParts.dateLabel}</div>
                        {dateParts.timeLabel && <div className="date-sub">{dateParts.timeLabel}</div>}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {totalPages > 1 && (
            <div className="pagination-bar" aria-label="Directory pagination">
              <button
                type="button"
                className="btn-secondary"
                disabled={currentPage <= 1}
                onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
              >
                Previous
              </button>
              <span className="page-info">
                Page {currentPage} of {totalPages}
              </span>
              <button
                type="button"
                className="btn-secondary"
                disabled={currentPage >= totalPages}
                onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
              >
                Next
              </button>
            </div>
          )}
        </>
      )}
    </section>
  );
}
