import { useState } from 'react';
import {
  MAX_EMAIL_LENGTH,
  MAX_FIELD_LENGTH,
  MAX_NOTES_LENGTH,
  MAX_URL_LENGTH,
  RECRUITER_STATUSES,
  validateRecruiterInput
} from '../utils/validation';

const API_SUBMIT_ENDPOINT = '/api/submit';
const REQUEST_TIMEOUT_MS = 15000;

const INITIAL_VALUES = {
  email: '',
  name: '',
  role: '',
  company: '',
  location: '',
  marketingPerson: '',
  status: 'New',
  linkedinUrl: '',
  notes: '',
  honeypot: ''
};

/**
 * Left-aligned compact recruiter entry form backed by the secure proxy API.
 */
export default function RecruiterForm({ onSubmitted }) {
  const [values, setValues] = useState(INITIAL_VALUES);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [status, setStatus] = useState({ type: '', text: '' });

  function handleChange(field) {
    return (event) => {
      const nextValue = event.target.value;
      setValues((prev) => ({ ...prev, [field]: nextValue }));
    };
  }

  async function handleSubmit(event) {
    event.preventDefault();
    if (isSubmitting) return;

    const validationError = validateRecruiterInput(values);
    if (validationError) {
      setStatus({ type: 'error', text: validationError });
      return;
    }

    setIsSubmitting(true);
    setStatus({ type: '', text: '' });

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

    try {
      const payload = new URLSearchParams({
        'Recruiter Email': values.email.trim(),
        Name: values.name.trim(),
        Role: values.role.trim(),
        Company: values.company.trim(),
        Location: values.location.trim(),
        'Marketing Person': values.marketingPerson.trim(),
        Status: values.status,
        'LinkedIn URL': values.linkedinUrl.trim(),
        Notes: values.notes.trim(),
        _honeypot: values.honeypot
      });

      const response = await fetch(API_SUBMIT_ENDPOINT, {
        method: 'POST',
        body: payload,
        credentials: 'same-origin',
        referrerPolicy: 'no-referrer',
        signal: controller.signal
      });

      const result = await response.json();
      if (response.ok && result && result.result === 'success') {
        setStatus({
          type: 'success',
          text: 'Add Recruiter Successful 🎉🎉🎊'
        });
        setValues(INITIAL_VALUES);
        if (typeof onSubmitted === 'function') {
          onSubmitted();
        }
      } else {
        setStatus({
          type: 'error',
          text: 'Save failed: ' + ((result && result.error) || `HTTP ${response.status}`)
        });
      }
    } catch (err) {
      const message =
        err && err.name === 'AbortError'
          ? 'Request timed out. Please try again.'
          : err
            ? err.message
            : 'Network error';
      setStatus({ type: 'error', text: `Submission failed (${message}).` });
    } finally {
      clearTimeout(timeoutId);
      setIsSubmitting(false);
    }
  }

  return (
    <section className="card form-card" aria-labelledby="form-heading">
      <div className="card-header">
        <span className="eyebrow">New Entry</span>
        <h1 id="form-heading">Recruiter Details</h1>
        <p className="subtitle">Fill recruiter details to save directly to Google Sheets.</p>
      </div>

      <form id="recruiter-form" method="POST" action={API_SUBMIT_ENDPOINT} onSubmit={handleSubmit}>
        <div className="field-row-even">
          <div className="field">
            <label htmlFor="recruiter-email">Recruiter Email *</label>
            <input
              id="recruiter-email"
              name="Recruiter Email"
              type="email"
              maxLength={MAX_EMAIL_LENGTH}
              autoComplete="email"
              placeholder="recruiter@company.com"
              value={values.email}
              onChange={handleChange('email')}
              required
            />
          </div>

          <div className="field">
            <label htmlFor="recruiter-name">Full Name *</label>
            <input
              id="recruiter-name"
              name="Name"
              type="text"
              maxLength={MAX_FIELD_LENGTH}
              autoComplete="name"
              placeholder="e.g. Sarah Johnson"
              value={values.name}
              onChange={handleChange('name')}
              required
            />
          </div>
        </div>

        <div className="field-row">
          <div className="field">
            <label htmlFor="recruiter-role">Role *</label>
            <input
              id="recruiter-role"
              name="Role"
              type="text"
              maxLength={MAX_FIELD_LENGTH}
              autoComplete="organization-title"
              placeholder="e.g. Technical Recruiter"
              value={values.role}
              onChange={handleChange('role')}
              required
            />
          </div>

          <div className="field">
            <label htmlFor="recruiter-status">Status</label>
            <select
              id="recruiter-status"
              name="Status"
              value={values.status}
              onChange={handleChange('status')}
            >
              {RECRUITER_STATUSES.map((opt) => (
                <option key={opt} value={opt}>
                  {opt}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="field-row-even">
          <div className="field">
            <label htmlFor="recruiter-company">Company *</label>
            <input
              id="recruiter-company"
              name="Company"
              type="text"
              maxLength={MAX_FIELD_LENGTH}
              autoComplete="organization"
              placeholder="e.g. Acme Corp"
              value={values.company}
              onChange={handleChange('company')}
              required
            />
          </div>

          <div className="field">
            <label htmlFor="recruiter-location">Location *</label>
            <input
              id="recruiter-location"
              name="Location"
              type="text"
              maxLength={MAX_FIELD_LENGTH}
              placeholder="e.g. Bengaluru, Remote"
              value={values.location}
              onChange={handleChange('location')}
              required
            />
          </div>
        </div>

        <div className="field-row-even">
          <div className="field">
            <label htmlFor="recruiter-marketing-person">Marketing Person *</label>
            <input
              id="recruiter-marketing-person"
              name="Marketing Person"
              type="text"
              maxLength={MAX_FIELD_LENGTH}
              placeholder="e.g. Amit Verma"
              value={values.marketingPerson}
              onChange={handleChange('marketingPerson')}
              required
            />
          </div>

          <div className="field">
            <label htmlFor="recruiter-linkedin">LinkedIn URL</label>
            <input
              id="recruiter-linkedin"
              name="LinkedIn URL"
              type="url"
              maxLength={MAX_URL_LENGTH}
              placeholder="https://linkedin.com/in/..."
              value={values.linkedinUrl}
              onChange={handleChange('linkedinUrl')}
            />
          </div>
        </div>

        <div className="field">
          <label htmlFor="recruiter-notes">Notes</label>
          <input
            id="recruiter-notes"
            name="Notes"
            type="text"
            maxLength={MAX_NOTES_LENGTH}
            placeholder="Follow-up notes, referral details, or interview stage..."
            value={values.notes}
            onChange={handleChange('notes')}
          />
        </div>

        <div className="honeypot" aria-hidden="true">
          <label htmlFor="hp-field">Leave blank</label>
          <input
            id="hp-field"
            name="_honeypot"
            type="text"
            tabIndex={-1}
            autoComplete="off"
            value={values.honeypot}
            onChange={handleChange('honeypot')}
          />
        </div>

        <div className="form-actions">
          <button id="submit-btn" className="btn-primary" type="submit" disabled={isSubmitting}>
            {isSubmitting ? 'Saving...' : 'Save to Sheet'}
          </button>
        </div>
      </form>

      {status.text && (
        <div id="status-msg" className={`status ${status.type}`} role="alert" aria-live="polite">
          {status.text}
        </div>
      )}
    </section>
  );
}
