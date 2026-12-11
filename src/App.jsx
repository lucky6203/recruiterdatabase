import { useCallback, useState } from 'react';
import RecruiterForm from './components/RecruiterForm';
import SheetDataTable from './components/SheetDataTable';

const API_DATA_ENDPOINT = '/api/data';
const REQUEST_TIMEOUT_MS = 15000;

/**
 * Root application layout: top bar, left recruiter form,
 * and right read-only recruiter directory with search, filters, and stats.
 */
export default function App() {
  const [rows, setRows] = useState([]);
  const [hasLoaded, setHasLoaded] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [dataError, setDataError] = useState('');

  const loadSheetData = useCallback(async () => {
    setIsLoading(true);
    setDataError('');

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

    try {
      const response = await fetch(`${API_DATA_ENDPOINT}?limit=500`, {
        method: 'GET',
        credentials: 'same-origin',
        referrerPolicy: 'no-referrer',
        signal: controller.signal
      });

      const result = await response.json();
      if (response.ok && result && result.result === 'success' && Array.isArray(result.rows)) {
        setRows(result.rows);
        setHasLoaded(true);
      } else {
        setDataError(
          'Failed to load data: ' + ((result && result.error) || `HTTP ${response.status}`)
        );
      }
    } catch (err) {
      const message =
        err && err.name === 'AbortError'
          ? 'Request timed out. Please try again.'
          : err
            ? err.message
            : 'Network error';
      setDataError(`Failed to load data (${message}).`);
    } finally {
      clearTimeout(timeoutId);
      setIsLoading(false);
    }
  }, []);

  return (
    <div className="page-shell">
      <header className="topbar">
        <div className="brand">
          <span className="brand-dot" aria-hidden="true" />
          <span className="brand-title">Recruiter Database</span>
        </div>
        <span className="status-pill">Google Sheets Sync</span>
      </header>

      <main className="layout">
        <RecruiterForm onSubmitted={loadSheetData} />
        <SheetDataTable
          rows={rows}
          hasLoaded={hasLoaded}
          isLoading={isLoading}
          error={dataError}
          onViewData={loadSheetData}
        />
      </main>
    </div>
  );
}
