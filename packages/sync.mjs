/**
 * Zajednički paketi (engine, pravila, protokol, bot) imaju po jednu kopiju u svakom repozitoriju:
 * app/packages, backend/packages, dashboard/packages. Kopije MORAJU biti iste: server ponovo odigra
 * replay svojim engineom, pa razlika znači odbijene partije.
 *
 *   node packages/sync.mjs          provjeri susjedne kopije (../app, ../backend, ../dashboard)
 *   node packages/sync.mjs push     kopiraj OVU kopiju u susjedne (pregazi ih)
 *
 * U repo skriptama: `pnpm shared:check` i `pnpm shared:push`.
 * Radi samo kad su repozitoriji jedan pored drugog (npr. PeakSpin/app, PeakSpin/backend, ...).
 */
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const repo = dirname(here);
const parent = dirname(repo);
const SKIP = new Set(['node_modules', '.turbo', 'dist']);

function files(dir) {
  const out = [];
  const walk = (d) => {
    for (const name of readdirSync(d)) {
      if (SKIP.has(name)) continue;
      const p = join(d, name);
      if (statSync(p).isDirectory()) walk(p);
      else out.push(relative(dir, p).split(sep).join('/'));
    }
  };
  walk(dir);
  return out.sort();
}

/** Sadržaj bez razlike u krajevima redova (git na Windowsu može pretvoriti LF u CRLF). */
const digest = (p) => createHash('sha256').update(readFileSync(p, 'utf8').replace(/\r\n/g, '\n')).digest('hex');

function hashOf(dir) {
  const h = createHash('sha256');
  for (const f of files(dir)) h.update(f + '\0' + digest(join(dir, f)) + '\n');
  return h.digest('hex').slice(0, 12);
}

function diff(a, b) {
  const fa = new Set(files(a));
  const fb = new Set(files(b));
  const out = [];
  for (const f of fa) if (!fb.has(f)) out.push(`  - nema: ${f}`);
  for (const f of fb) if (!fa.has(f)) out.push(`  + višak: ${f}`);
  for (const f of fa) if (fb.has(f) && digest(join(a, f)) !== digest(join(b, f))) out.push(`  ~ razlika: ${f}`);
  return out;
}

const siblings = ['app', 'backend', 'dashboard']
  .filter((n) => n !== basename(repo))
  .map((n) => resolve(parent, n, 'packages'))
  .filter((p) => existsSync(p));

const mine = hashOf(here);
console.log(`${basename(repo)}/packages  ${mine}`);

if (process.argv[2] === 'push') {
  for (const dst of siblings) {
    for (const f of files(dst)) if (!existsSync(join(here, f))) rmSync(join(dst, f));
    for (const f of files(here)) {
      mkdirSync(dirname(join(dst, f)), { recursive: true });
      copyFileSync(join(here, f), join(dst, f));
    }
    console.log(`→ ${relative(parent, dst)}  ${hashOf(dst)}`);
  }
} else {
  let bad = 0;
  for (const dst of siblings) {
    const h = hashOf(dst);
    const same = h === mine;
    console.log(`${relative(parent, dst).split(sep).join('/')}  ${h}  ${same ? 'isto' : 'RAZLIKUJE SE'}`);
    if (!same) {
      bad++;
      for (const line of diff(here, dst)) console.log(line);
    }
  }
  if (!siblings.length) console.log('(nema susjednih kopija za provjeru)');
  if (bad) {
    console.log('\nKopije nisu iste. Odluči koja je ispravna i iz nje pokreni `pnpm shared:push`.');
    process.exit(1);
  }
}
