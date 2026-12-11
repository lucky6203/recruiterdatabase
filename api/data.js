const { handleDataRequest, sendJson } = require('../lib/proxy');

module.exports = async function handler(req, res) {
  if (req.method !== 'GET') {
    sendJson(res, 405, { result: 'error', error: 'Method not allowed.' });
    return;
  }
  try {
    await handleDataRequest(req, res);
  } catch (_err) {
    sendJson(res, 500, { result: 'error', error: 'Internal server error.' });
  }
};
