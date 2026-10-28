// Minimal stdio client for the bladebro MCP server. The server owns a
// task-owned Chrome instance, so the collector never touches the user's normal
// browser profile and can evaluate same-origin fetch calls under the site's
// Cloudflare session.

import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

export class BladebroClient {
  constructor({ bin = null, cwd = process.cwd() } = {}) {
    this.bin = bin;
    this.cwd = cwd;
    this.nextId = 1;
    this.pending = new Map();
    this.buf = '';
    this.proc = null;
    this.ready = null;
    this.stderr = '';
  }

  _resolveCommand() {
    if (this.bin && existsSync(this.bin)) return { command: process.execPath, args: [this.bin, 'mcp'] };
    const npmDir = (process.env.APPDATA || '') + '\\npm';
    const binJs = path.join(npmDir, 'node_modules', 'bladebro', 'bin.js');
    if (existsSync(binJs)) return { command: process.execPath, args: [binJs, 'mcp'] };
    return { command: 'bladebro', args: ['mcp'], shell: true };
  }

  start() {
    const { command, args, shell } = this._resolveCommand();
    this.proc = spawn(command, args, {
      cwd: this.cwd,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      shell: Boolean(shell),
    });
    this.proc.stdout.on('data', chunk => this._onData(chunk));
    this.proc.stderr.on('data', chunk => { this.stderr += chunk.toString(); });
    this.ready = this._rpc('initialize', {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: { name: 'cigarpage-deal-log', version: '1.0.0' },
    }).then(() => {
      this.proc.stdin.write(JSON.stringify({
        jsonrpc: '2.0', method: 'notifications/initialized', params: {},
      }) + '\n');
    });
    return this;
  }

  _onData(chunk) {
    this.buf += chunk.toString();
    let idx;
    while ((idx = this.buf.indexOf('\n')) >= 0) {
      const line = this.buf.slice(0, idx).trim();
      this.buf = this.buf.slice(idx + 1);
      if (!line) continue;
      let msg;
      try { msg = JSON.parse(line); } catch { continue; }
      if (msg && msg.id && this.pending.has(msg.id)) {
        const { resolve, timer } = this.pending.get(msg.id);
        clearTimeout(timer);
        this.pending.delete(msg.id);
        resolve(msg);
      }
    }
  }

  _rpc(method, params, timeout = 120000) {
    return new Promise((resolve, reject) => {
      const id = this.nextId++;
      const timer = setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          reject(new Error(`bladebro ${method} timed out after ${timeout}ms`));
        }
      }, timeout);
      this.pending.set(id, { resolve, timer });
      this.proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    });
  }

  async tool(name, args) {
    await this.ready;
    const response = await this._rpc('tools/call', { name, arguments: args });
    if (response.error) throw new Error(`bladebro ${name}: ${JSON.stringify(response.error)}`);
    if (response.result && response.result.isError) {
      throw new Error(`bladebro ${name}: ${JSON.stringify(response.result.content)}`);
    }
    if (response.result && response.result.content) {
      return response.result.content.map(c => c.text || '').join('\n');
    }
    return JSON.stringify(response.result || response);
  }

  async nav(url) {
    return this.tool('act', { action: 'navigate', url });
  }

  async evalJS(js) {
    const raw = await this.tool('act', { action: 'eval', js });
    let text = String(raw == null ? '' : raw).trim();
    if (text.startsWith('result: ')) text = text.slice(8).trim();
    if (text.startsWith('artifact')) {
      const match = text.match(/full payload:\s*(.+?)(?:\s+—|\r?\n|$)/);
      if (!match) throw new Error('bladebro returned an artifact without a payload path');
      const file = match[1].trim();
      let parsed = JSON.parse(readFileSync(file, 'utf8'));
      if (typeof parsed === 'string') parsed = JSON.parse(parsed);
      return parsed;
    }
    return BladebroClient.parseEval(raw);
  }

  async wait(condition, timeout = 15) {
    return this.tool('act', { action: 'wait', condition, timeout });
  }

  async sleep(ms) {
    await new Promise(resolve => setTimeout(resolve, ms));
  }

  static parseEval(raw) {
    let s = String(raw == null ? '' : raw).trim();
    if (s.startsWith('result: ')) s = s.slice(8).trim();
    for (let i = 0; i < 3; i++) {
      if (typeof s !== 'string') break;
      const trimmed = s.trim();
      if (!trimmed) break;
      const first = trimmed[0];
      if ('{[":tfn-0123456789'.includes(first)) {
        try {
          const parsed = JSON.parse(trimmed);
          if (typeof parsed === 'string') { s = parsed.trim(); continue; }
          return parsed;
        } catch {
          if (first === '"') { try { return JSON.parse(trimmed); } catch { return trimmed; } }
          return trimmed;
        }
      }
      return trimmed;
    }
    return s;
  }

  stop() {
    const proc = this.proc;
    if (!proc || !proc.pid) return;
    try {
      if (process.platform === 'win32') {
        spawnSync('taskkill', ['/pid', String(proc.pid), '/T', '/F'], { windowsHide: true });
      } else {
        proc.kill('SIGKILL');
      }
    } catch {}
    try { proc.stdin.end(); } catch {}
    this.proc = null;
  }
}
