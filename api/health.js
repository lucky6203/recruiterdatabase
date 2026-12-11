const { APPS_SCRIPT_URL_REGEX, sendJson } = require('../lib/proxy');

module.exports = function handler(req, res) {
  if (req.method !== 'GET') {
    sendJson(res, 405, { result: 'error', error: 'Method not allowed.' });
    return;
  }
  const configured = APPS_SCRIPT_URL_REGEX.test((process.env.APPS_SCRIPT_URL || '').trim());
  sendJson(res, 200, { status: 'ok', configured });
};
