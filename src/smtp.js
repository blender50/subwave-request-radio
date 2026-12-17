import net from 'node:net';
import tls from 'node:tls';
import { randomBytes } from 'node:crypto';

// Minimal SMTP client (no dependencies): STARTTLS on 587, implicit TLS on 465, or plain (tests only).
// Enough to send one multipart text+HTML message with AUTH LOGIN.
export async function sendMail(cfg, { to, subject, text, html }) {
  const secure = cfg.secure || (Number(cfg.port) === 465 ? 'tls' : 'starttls');
  let sock =
    secure === 'tls'
      ? tls.connect({ host: cfg.host, port: cfg.port, servername: cfg.host })
      : net.connect({ host: cfg.host, port: cfg.port });
  sock.setTimeout(30000, () => sock.destroy(new Error('SMTP timeout')));
  let reader = lineReader(sock);

  const expect = async (code) => {
    const { code: got, text } = await reader();
    if (String(got) !== String(code)) throw new Error(`SMTP expected ${code}, got ${got} ${text}`);
    return text;
  };
  const cmd = async (line, code) => {
    sock.write(line + '\r\n');
    return expect(code);
  };

  try {
    await expect(220);
    const host = cfg.heloName || 'subwave-request-radio';
    await cmd(`EHLO ${host}`, 250);
    if (secure === 'starttls') {
      await cmd('STARTTLS', 220);
      sock = tls.connect({ socket: sock, servername: cfg.host });
      await new Promise((res, rej) => (sock.once('secureConnect', res), sock.once('error', rej)));
      reader = lineReader(sock);
      await cmd(`EHLO ${host}`, 250);
    }
    if (cfg.user) {
      await cmd('AUTH LOGIN', 334);
      await cmd(Buffer.from(cfg.user).toString('base64'), 334);
      await cmd(Buffer.from(cfg.pass || '').toString('base64'), 235);
    }
    const from = parseAddress(cfg.from || cfg.user, 'Report: from');
    const rcpts = [].concat(to).map((r) => parseAddress(r, 'Report: send to'));
    await cmd(`MAIL FROM:<${from.email}>`, 250);
    for (const r of rcpts) await cmd(`RCPT TO:<${r.email}>`, 250);
    await cmd('DATA', 354);
    sock.write(message({ from: header(from), to: rcpts.map(header).join(', '), subject, text, html }) + '\r\n.\r\n');
    await expect(250);
    sock.write('QUIT\r\n');
  } finally {
    sock.end();
  }
}

// "Request Radio <radio@example.com>", or the same without the angle brackets ("Request Radio
// radio@example.com": Unraid's template page hides <…> in its hints), or a bare address.
export function parseAddress(s, field = 'address') {
  const raw = String(s || '').trim();
  const bracketed = raw.match(/^(.*)<\s*([^<>\s]+@[^<>\s]+)\s*>\s*$/);
  const bare = !bracketed && raw.match(/^(.*?)\s*([^\s<>"']+@[^\s<>"']+)\s*$/);
  const m = bracketed || bare;
  if (!m) throw new Error(`${field} has no email address: “${raw}”`);
  const name = m[1].trim().replace(/^"(.*)"$/, '$1').trim();
  return { name, email: m[2] };
}

// For the From/To headers: the name quoted (and encoded if it isn't plain ASCII).
function header({ name, email }) {
  if (!name) return email;
  const shown = /^[\x20-\x7e]*$/.test(name) ? `"${name.replace(/["\\]/g, '\\$&')}"` : `=?UTF-8?B?${Buffer.from(name, 'utf8').toString('base64')}?=`;
  return `${shown} <${email}>`;
}

function message({ from, to, subject, text, html }) {
  const b = 'b_' + randomBytes(8).toString('hex');
  const enc = (s) => Buffer.from(s, 'utf8').toString('base64').replace(/.{76}/g, '$&\r\n');
  return [
    `From: ${from}`,
    `To: ${to}`,
    `Subject: =?UTF-8?B?${Buffer.from(subject, 'utf8').toString('base64')}?=`,
    `Date: ${new Date().toUTCString()}`,
    `Message-ID: <${randomBytes(12).toString('hex')}@subwave-request-radio>`,
    'MIME-Version: 1.0',
    `Content-Type: multipart/alternative; boundary="${b}"`,
    '',
    `--${b}`,
    'Content-Type: text/plain; charset=utf-8',
    'Content-Transfer-Encoding: base64',
    '',
    enc(text),
    `--${b}`,
    'Content-Type: text/html; charset=utf-8',
    'Content-Transfer-Encoding: base64',
    '',
    enc(html),
    `--${b}--`,
  ].join('\r\n');
}

// Reads one (possibly multi-line) SMTP reply at a time.
function lineReader(sock) {
  let buf = '';
  const waiting = [];
  const replies = [];
  let failure = null;
  const flush = () => {
    while (waiting.length && (replies.length || failure)) {
      const w = waiting.shift();
      replies.length ? w.res(replies.shift()) : w.rej(failure);
    }
  };
  let lines = [];
  sock.on('data', (d) => {
    buf += d.toString('utf8');
    let i;
    while ((i = buf.indexOf('\r\n')) >= 0) {
      const line = buf.slice(0, i);
      buf = buf.slice(i + 2);
      lines.push(line.slice(4));
      if (line[3] !== '-') {
        replies.push({ code: Number(line.slice(0, 3)), text: lines.join(' ') });
        lines = [];
      }
    }
    flush();
  });
  sock.on('error', (e) => ((failure = e), flush()));
  sock.on('close', () => ((failure ||= new Error('SMTP connection closed')), flush()));
  return () => new Promise((res, rej) => (waiting.push({ res, rej }), flush()));
}
