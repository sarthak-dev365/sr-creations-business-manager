'use strict';

// Vercel serverless entry point.
//
// Every request is routed here (see vercel.json) and handed to the same request
// handler the local server uses, so there is one code path in both places.
// The handler is imported, not started: on Vercel there is no listening socket.

const { handleRequest } = require('../server');

module.exports = async (req, res) => {
  try {
    await handleRequest(req, res);
  } catch (err) {
    console.error('[fatal]', err);
    if (!res.headersSent) {
      res.statusCode = 500;
      res.setHeader('content-type', 'text/plain; charset=utf-8');
      res.end('Something went wrong. Please try again.');
    } else {
      res.end();
    }
  }
};

// The app reads the raw request stream itself (forms, multipart uploads and the
// payment webhook all need the untouched body), so Vercel must not pre-parse it.
module.exports.config = { api: { bodyParser: false } };
