# Recruiter Sheet Manager (React + Node.js + Google Apps Script)

Production-ready React.js + JavaScript web application that submits recruiter details (`Recruiter Email`, `Name`, `Role`, `Company`) to Google Sheets through a secure backend proxy so the Google Apps Script Web App URL is never exposed to the browser.

## Features

- **Left-aligned Recruiter Form** (`Recruiter Email`, `Name`, `Role`, `Company`) with client & server validation and anti-bot honeypot.
- **Right-aligned Inserted Sheet Data Viewer** triggered on demand via the **View Data** / **Refresh Data** button.
- **Hidden Apps Script URL:** Stored strictly in `.env` on the server (`server.js` proxies `/api/submit` and `/api/data`).
- **Security Hardening:** Strict Content-Security-Policy (`script-src 'self'`), `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, rate limiting, payload size limit (`8192` bytes), optional `API_SECRET`, and CWE-1236 spreadsheet formula injection protection in `appscript.js`.

## Setup

### 1. Google Apps Script
1. Open your Google Sheet → **Extensions → Apps Script**.
2. Paste the contents of `appscript.js` and save.
3. Run `initialSetup` once and authorize permissions.
4. Click **Deploy → New deployment** (or **Manage deployments → Edit → New version**):
   - **Select type:** `Web app`
   - **Execute as:** `Me`
   - **Who has access:** `Anyone`
5. Copy the Web app `/exec` URL into `.env` as `APPS_SCRIPT_URL=...`.

### 2. Local / Production Run
```powershell
npm install
npm run build
npm start
```
Open `http://localhost:3000`.

### 3. Security Tests
```powershell
npm test
```
