const { handleSubmitRequest, sendJson } = require('../lib/proxy');

module.exports = async function handler(req, res) {
  if (req.method !== 'POST') {
    sendJson(res, 405, { result: 'error', error: 'Method not allowed.' });
    return;
  }
  try {
    await handleSubmitRequest(req, res);
  } catch (_err) {
    sendJson(res, 500, { result: 'error', error: 'Internal server error.' });
  }
};
