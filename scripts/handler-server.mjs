// Runs the exported request handler (the same one Vercel calls) behind a plain
// HTTP server, so the serverless code path can be tested locally.
//
//   node --no-warnings scripts/handler-server.mjs            # SQLite
//   SRC_DB=postgres SRC_PG_DRIVER=pglite node --no-warnings scripts/handler-server.mjs
//
// Then point the end-to-end script at it:
//   node --no-warnings scripts/smoke.mjs http://127.0.0.1:3441

import http from 'node:http';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { handleRequest } = require('../server.js');

const port = Number(process.env.PORT || 3441);
const server = http.createServer(handleRequest);
server.listen(port, '127.0.0.1', () => {
  console.log(`handler (no listener of its own) serving on http://127.0.0.1:${port}`);
});
