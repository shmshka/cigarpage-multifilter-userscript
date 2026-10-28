import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parseMbox, classifyEmailLink, decodeQuotedPrintable } from '../scripts/lib/emails.mjs';

test('quoted-printable and link classification', () => {
  assert.equal(decodeQuotedPrintable('href=3D"https://x.test/a=3Db"'),
    'href="https://x.test/a=b"');
  assert.deepEqual(classifyEmailLink('https://trk.sitevibes.io/t/abc'), {
    kind: 'tracking', url: 'https://trk.sitevibes.io/t/abc',
  });
  assert.deepEqual(classifyEmailLink('https://www.cigarpage.com/sale.html?utm=1'), {
    kind: 'direct', url: 'https://www.cigarpage.com/sale.html',
  });
  assert.equal(classifyEmailLink('https://cdn.sitevibes.com/image.png'), null);
  assert.equal(classifyEmailLink('https://www.cigarpage.com/'), null);
});

test('parses an mbox, logs messages and unique links', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'deal-log-mail-'));
  const file = path.join(dir, 'mailbox');
  const first = [
    'From - Wed Oct 28 12:00:00 2026',
    'Message-ID: <one@example.test>',
    'Subject: First sale',
    'From: Cigar Page <info@example.test>',
    'Date: Wed, 28 Oct 2026 12:00:00 -0400',
    'Content-Type: text/html; charset=utf-8',
    'Content-Transfer-Encoding: quoted-printable',
    '',
    '<a href=3D"https://trk.sitevibes.io/t/abc">sale</a>',
    '<a href=3D"https://trk.sitevibes.io/t/abc?utm=1">duplicate</a>',
    '<a href=3D"https://www.cigarpage.com/sale.html?utm=1">direct</a>',
    '',
  ].join('\r\n');
  const second = [
    'From - Wed Oct 28 13:00:00 2026',
    'Message-ID: <two@example.test>',
    'Subject: Second sale',
    'From: Cigar Page <info@example.test>',
    'Date: Wed, 28 Oct 2026 13:00:00 -0400',
    'Content-Type: text/html; charset=utf-8',
    '',
    '<a href="https://www.cigarpage.com/another.html">another</a>',
    '',
  ].join('\r\n');
  writeFileSync(file, first + second, 'utf8');
  try {
    const messages = parseMbox(file);
    assert.equal(messages.length, 2);
    assert.equal(messages[0].messageKey, 'one@example.test');
    assert.equal(messages[0].links.length, 3); // two tracking URLs + one direct
    assert.equal(messages[1].messageKey, 'two@example.test');
    assert.equal(messages[1].links.length, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
