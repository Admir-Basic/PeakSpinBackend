import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Socket } from 'node:net';
import { createMailer, sendSmtp } from '../src/auth/mailer';
import { consoleMailer } from '../src/auth/service';

/** Lažni SMTP server (bez TLS): bilježi komande i tijelo poruke. */
async function fakeSmtp(ehloExt: string[]) {
  const log: string[] = [];
  let data = '';
  const srv = createServer((s: Socket) => {
    s.setEncoding('utf8');
    let inData = false;
    let buf = '';
    s.write('220 fake ESMTP\r\n');
    s.on('data', (d: string) => {
      buf += d;
      if (inData) {
        const end = buf.indexOf('\r\n.\r\n');
        if (end < 0) return;
        data = buf.slice(0, end);
        buf = buf.slice(end + 5);
        inData = false;
        s.write('250 queued\r\n');
      }
      let i: number;
      while (!inData && (i = buf.indexOf('\r\n')) >= 0) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 2);
        log.push(line);
        if (line.startsWith('EHLO')) s.write(['250-fake', ...ehloExt.map((e) => `250-${e}`), '250 OK'].join('\r\n') + '\r\n');
        else if (line.startsWith('AUTH PLAIN')) s.write('235 ok\r\n');
        else if (line === 'DATA') {
          inData = true;
          s.write('354 go\r\n');
          const end = buf.indexOf('\r\n.\r\n');
          if (end >= 0) s.emit('data', '');
        } else if (line === 'QUIT') s.end('221 bye\r\n');
        else s.write('250 ok\r\n');
      }
    });
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  const port = (srv.address() as { port: number }).port;
  return { port, log, body: () => data, close: () => new Promise<void>((r) => srv.close(() => r())) };
}

test('SMTP: poruka stiže sa ispravnim zaglavljima i base64 tijelom', async () => {
  const s = await fakeSmtp([]);
  try {
    await sendSmtp({ url: `smtp://127.0.0.1:${s.port}`, from: 'PeakSpin <no-reply@peakspin.test>' }, { to: 'igrac@example.com', subject: 'Kod: 123456 ✓', text: 'Tvoj kod je 123456.\n.tačka' });
    assert.ok(s.log.includes('MAIL FROM:<no-reply@peakspin.test>'));
    assert.ok(s.log.includes('RCPT TO:<igrac@example.com>'));
    const body = s.body();
    assert.match(body, /^From: PeakSpin <no-reply@peakspin\.test>/m);
    assert.match(body, /^Subject: =\?UTF-8\?B\?/m);
    const b64 = (body.split('\r\n\r\n')[1] ?? '').replace(/\r\n/g, '');
    assert.equal(Buffer.from(b64, 'base64').toString('utf8'), 'Tvoj kod je 123456.\n.tačka');
  } finally {
    await s.close();
  }
});

test('SMTP: lozinka se ne šalje bez TLS-a', async () => {
  const s = await fakeSmtp(['AUTH PLAIN LOGIN']);
  try {
    await assert.rejects(sendSmtp({ url: `smtp://user:tajna@127.0.0.1:${s.port}`, from: 'a@b.c' }, { to: 'x@y.z', subject: 's', text: 't' }), /STARTTLS/);
    assert.ok(!s.log.some((l) => l.startsWith('AUTH')));
  } finally {
    await s.close();
  }
});

test('createMailer: bez SMTP_URL je konzola, sa njim šalje kod', async () => {
  assert.equal(createMailer({}), consoleMailer);
  const s = await fakeSmtp([]);
  try {
    await createMailer({ smtpUrl: `smtp://127.0.0.1:${s.port}`, mailFrom: 'no-reply@peakspin.test' }).sendLoginCode('igrac@example.com', '654321');
    assert.match(s.body(), /PeakSpin kod: 654321/);
  } finally {
    await s.close();
  }
});
