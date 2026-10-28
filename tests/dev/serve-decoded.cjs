#!/usr/bin/env node
// Serves a repo's decoded/ folder for local userscript testing.
//
//   node tests/dev/serve-decoded.cjs [--port 8123] [--root <repo-folder>]
//
// Only /decoded/... paths are served, from <root>/decoded/. Point the
// userscript at it by running this once on the cigarpage page:
//   localStorage.setItem('cigarpage-decoded-base', 'http://127.0.0.1:8123/decoded')
// (remove the key to go back to the GitHub source).
//
// The GitHub base is fetched cross-origin from the cigarpage.com page, so every
// response here sends Access-Control-Allow-Origin: * and no-store caching.
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');

const PREFIX = '/decoded';

function parseArgs(argv) {
  const options = { port: 8123, root: path.resolve(__dirname, '..', '..') };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--port') options.port = Number(argv[++i]);
    else if (argv[i] === '--root') options.root = path.resolve(argv[++i]);
  }
  return options;
}

const options = parseArgs(process.argv.slice(2));
const decodedRoot = path.join(options.root, 'decoded');

const CONTENT_TYPES = {
  '.json': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
};

function corsHeaders(extra) {
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, OPTIONS',
    'Access-Control-Allow-Headers': '*',
    // Required by Chrome's Private Network Access check for fetches from a
    // public https page to a loopback address.
    'Access-Control-Allow-Private-Network': 'true',
    'Access-Control-Max-Age': '60',
    'Cache-Control': 'no-store',
    ...extra,
  };
}

function send(res, status, headers, body) {
  res.writeHead(status, corsHeaders(headers));
  res.end(body);
}

const server = http.createServer((req, res) => {
  if (req.method === 'OPTIONS') {
    res.writeHead(204, corsHeaders());
    res.end();
    return;
  }
  const url = new URL(req.url, 'http://127.0.0.1');
  const relative = decodeURIComponent(url.pathname);
  if (relative === '/' || relative === PREFIX || relative === PREFIX + '/') {
    send(res, 200, { 'Content-Type': 'application/json; charset=utf-8' }, JSON.stringify({ files: [] }));
    return;
  }
  if (!relative.startsWith(PREFIX + '/')) {
    send(res, 404, { 'Content-Type': 'text/plain; charset=utf-8' }, 'only ' + PREFIX + '/ paths are served');
    return;
  }
  const filePath = path.resolve(decodedRoot, '.' + relative.slice(PREFIX.length));
  if (!filePath.startsWith(decodedRoot + path.sep)) {
    send(res, 403, {}, 'forbidden');
    return;
  }
  fs.readFile(filePath, (error, data) => {
    if (error) {
      send(res, 404, { 'Content-Type': 'text/plain; charset=utf-8' }, 'not found: ' + relative);
      return;
    }
    const type = CONTENT_TYPES[path.extname(filePath).toLowerCase()] || 'application/octet-stream';
    send(res, 200, { 'Content-Type': type }, data);
  });
});

server.listen(options.port, '127.0.0.1', () => {
  console.log(`serving ${decodedRoot} at http://127.0.0.1:${options.port}${PREFIX}`);
});
