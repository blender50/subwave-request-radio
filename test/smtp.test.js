import { test } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { sendMail, parseAddress } from '../src/smtp.js';

// A tiny SMTP server that rejects a sender address that isn't a plain address, as iCloud does.
async function server() {
  const seen = [];
  const srv = net.createServer((s) => {
    let data = false, buf = '';
    s.write('220 hi\r\n');
    s.on('data', (d) => {
      buf += d;
      let i;
      while ((i = buf.indexOf('\r\n')) >= 0) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 2);
        seen.push(line);
        if (data) { if (line === '.') { data = false; s.write('250 queued\r\n'); } continue; }
        if (/^EHLO/.test(line)) s.write('250 ok\r\n');
        else if (/^MAIL FROM:<[^\s<>]+@[^\s<>]+>$/.test(line)) s.write('250 ok\r\n');
        else if (/^MAIL FROM/.test(line)) s.write('501 5.1.7 Bad sender address syntax\r\n');
        else if (/^RCPT TO/.test(line)) s.write('250 ok\r\n');
        else if (line === 'DATA') { data = true; s.write('354 go\r\n'); }
        else if (line === 'QUIT') { s.write('221 bye\r\n'); s.end(); }
      }
    });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  return { srv, port: srv.address().port, seen };
}

test('a sender without angle brackets ("Request Radio steve@…") still sends, with a proper From header', async () => {
  const { srv, port, seen } = await server();
  try {
    await sendMail({ host: '127.0.0.1', port, secure: 'plain', from: 'Request Radio steve@blandford.example' }, { to: 'steve@blandford.example', subject: 'Report', text: 'x', html: '<p>x</p>' });
    assert.ok(seen.includes('MAIL FROM:<steve@blandford.example>'));
    assert.ok(seen.includes('From: "Request Radio" <steve@blandford.example>'));
  } finally {
    srv.close();
  }
});

test('parseAddress: with or without brackets, quoted names, bare addresses; none is an error', () => {
  assert.deepEqual(parseAddress('Request Radio <r@x.y>'), { name: 'Request Radio', email: 'r@x.y' });
  assert.deepEqual(parseAddress('"Request Radio" <r@x.y>'), { name: 'Request Radio', email: 'r@x.y' });
  assert.deepEqual(parseAddress('Request Radio r@x.y'), { name: 'Request Radio', email: 'r@x.y' });
  assert.deepEqual(parseAddress('r@x.y'), { name: '', email: 'r@x.y' });
  assert.throws(() => parseAddress('Request Radio', 'Report: from'), /Report: from has no email address/);
});
