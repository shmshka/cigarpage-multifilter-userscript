// Minimal bladebro MCP stdio client (newline-delimited JSON-RPC 2.0).
// Reusable by the e2e suites. The browser persists for the lifetime of this
// process, so a suite can navigate/inject/assert across many tools/call steps.
'use strict';

const { spawn } = require('child_process');
const fs = require('fs');

class BladebroClient {
  constructor(bin = 'bladebro') {
    this.bin = bin;
    this.nextId = 1;
    this.pending = new Map();
    this.buf = '';
    this.proc = null;
    this.ready = null;
    this.stderr = '';
  }

  _onData(chunk) {
    this.buf += chunk.toString();
    let idx;
    while ((idx = this.buf.indexOf('\n')) >= 0) {
      const line = this.buf.slice(0, idx).trim();
      this.buf = this.buf.slice(idx + 1);
      if (!line) continue;
      let msg;
      try {
        msg = JSON.parse(line);
      } catch {
        continue;
      }
      if (msg && msg.id && this.pending.has(msg.id)) {
        const { resolve, timer } = this.pending.get(msg.id);
        clearTimeout(timer);
        this.pending.delete(msg.id);
        resolve(msg);
      }
    }
  }

  start() {
    // Resolve bladebro's real Node entry (npm global bin path) and spawn node
    // directly so stdio piping is reliable on Windows (no shell wrapper).
    const npmDir = (process.env.APPDATA || '') + '\\npm';
    const binJs = npmDir + '\\node_modules\\bladebro\\bin.js';
    const nodeBin = process.execPath;
    this.proc = spawn(nodeBin, [binJs, 'mcp'], { stdio: ['pipe', 'pipe', 'pipe'] });
    this.proc.stdout.on('data', d => this._onData(d));
    this.proc.stderr.on('data', d => {
      this.stderr += d.toString();
    });
    this.ready = this._rpc('initialize', {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: { name: 'cigarpage-e2e', version: '1.0.0' },
    }).then(() => {
      // Notification: no id, no response.
      this.proc.stdin.write(
        JSON.stringify({
          jsonrpc: '2.0',
          method: 'notifications/initialized',
          params: {},
        }) + '\n'
      );
    });
    return this;
  }

  _rpc(method, params, timeout = 120000) {
    return new Promise((resolve, reject) => {
      const id = this.nextId++;
      const timer = setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          reject(new Error(`bladebro ${method} timed out`));
        }
      }, timeout);
      this.pending.set(id, { resolve, timer });
      this.proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    });
  }

  // Call an MCP tool (act/run/see/state/vision). Returns parsed text.
  async tool(name, args) {
    await this.ready;
    const r = await this._rpc('tools/call', { name, arguments: args });
    if (r.error) throw new Error(`bladebro tool ${name} error: ${JSON.stringify(r.error)}`);
    if (r.result && r.result.isError) {
      throw new Error(
        `bladebro tool ${name} reported isError: ${JSON.stringify(r.result.content)}`
      );
    }
    if (r.result && r.result.content) {
      return r.result.content.map(c => c.text || '').join('\n');
    }
    return JSON.stringify(r.result || r);
  }

  // Convenience: navigate.
  async nav(url) {
    return this.tool('act', { action: 'navigate', url });
  }

  // Inject a userscript by chunking its source. Bladebro caps a single eval
  // payload, and the built userscript is larger than that cap; concatenating in
  // page context keeps the harness out of the product's way.
  async injectScript(source) {
    const CHUNK = 90000;
    await this.evalJS(`window.__cpUserscriptSource = ''; 'ok'`);
    for (let offset = 0; offset < source.length; offset += CHUNK) {
      const part = source.slice(offset, offset + CHUNK);
      await this.evalJS(`window.__cpUserscriptSource += ${JSON.stringify(part)}; 'ok'`);
    }
    return this.evalJS(`(function(){
      var script = document.createElement('script');
      script.textContent = window.__cpUserscriptSource;
      document.body.appendChild(script);
      delete window.__cpUserscriptSource;
      return 'ok';
    })()`);
  }

  // Evaluate JS in the page and return the parsed semantic result.
  // Bladebro's act eval returns "result: <json>" (or "result: <string>").
  //
  // A CDP deadline is transient: the page may be re-rendering, or the browser may
  // be busy. Retrying turns a flaky harness into a real signal, and the retry is
  // only for that specific failure — an assertion error is never retried.
  async evalJS(js, attempt = 0) {
    let raw;
    try {
      raw = await this.tool('act', { action: 'eval', js });
    } catch (err) {
      const message = String(err && err.message ? err.message : err);
      if (attempt < 2 && /CDP command timed out/i.test(message)) {
        await this.sleep(2500);
        return this.evalJS(js, attempt + 1);
      }
      throw err;
    }
    return BladebroClient.parseEval(raw);
  }

  static parseEval(raw) {
    // raw looks like `result: <value>` where <value> is JSON or a string.
    // bladebro double-encodes: `result: "<json-ish string>"`, so unwrap fully.
    // It also appends advisory text ("--- current page state ---", "note: …")
    // that is not part of the payload; strip it before parsing.
    let s = String(raw == null ? '' : raw).trim();
    s = s.split(/\r?\n--- current page state ---/)[0].trim();
    s = s.split(/\r?\nnote: /)[0].trim();

    const prefix = 'result: ';
    if (s.startsWith(prefix)) s = s.slice(prefix.length).trim();

    // Payloads over ~8 KB spill to an artifact file instead of returning inline.
    const artifact = s.match(/^artifact \([^\n]*\)[\s\S]*?full payload: ([^\r\n—]+)/);
    if (artifact) {
      try {
        const text = fs.readFileSync(artifact[1].trim(), 'utf8');
        try {
          const parsed = JSON.parse(text);
          return typeof parsed === 'string' ? BladebroClient.parseEval(parsed) : parsed;
        } catch (_) {
          return text;
        }
      } catch (_) {
        return s;
      }
    }

    // Peel the outer JSON string repeatedly until it's no longer a string
    // wrapping more JSON, so we end with a real value/array/object.
    for (let i = 0; i < 3; i++) {
      if (s == null) break;
      if (typeof s !== 'string') break;
      const trimmed = s.trim();
      if (trimmed === '') break;
      const first = trimmed[0];
      // Only try to peel if it's clearly a quoted JSON container or string.
      if (
        first === '{' ||
        first === '[' ||
        first === '"' ||
        first === 't' ||
        first === 'f' ||
        first === '-' ||
        (first >= '0' && first <= '9') ||
        first === 'n'
      ) {
        try {
          const parsed = JSON.parse(trimmed);
          // If we just peeled a string that is itself JSON, keep going.
          if (typeof parsed === 'string') {
            s = parsed.trim();
            continue;
          }
          return parsed;
        } catch {
          // Not valid JSON overall — if it's a bare quoted string, unwrap once.
          if (first === '"') {
            try {
              return JSON.parse(trimmed);
            } catch {
              return trimmed;
            }
          }
          return trimmed;
        }
      }
      return trimmed;
    }
    return s;
  }

  async wait(condition, timeout = 15) {
    return this.tool('act', { action: 'wait', condition, timeout });
  }

  async sleep(ms) {
    await new Promise(r => setTimeout(r, ms));
  }

  // Reset any persisted userscript state so each scenario starts clean.
  async resetStorageAndReload(url) {
    await this.nav(url);
    // Clear userscript state, then reload so the fresh page has clean storage.
    await this.evalJS(`localStorage.removeItem('cigarpage-filter-state'); 'cleared'`);
    await this.tool('act', { action: 'reload' });
    await this.sleep(1500);
  }

  stop() {
    const p = this.proc;
    if (!p || !p.pid) {
      this.proc = null;
      return;
    }
    // Kill the whole tree: bladebro spawns a Chrome child that keeps the
    // stdio pipe open, which otherwise leaves the parent shell command hanging
    // (killed later as a timeout). taskkill /T /F nukes child processes too.
    try {
      require('child_process').spawnSync('taskkill', ['/pid', String(p.pid), '/T', '/F'], {
        windowsHide: true,
      });
    } catch {}
    try {
      p.stdin.end();
    } catch {}
    try {
      p.kill('SIGKILL');
    } catch {}
    this.proc = null;
  }
}

module.exports = { BladebroClient };
