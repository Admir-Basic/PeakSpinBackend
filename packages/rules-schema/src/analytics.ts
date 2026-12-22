import { z } from 'zod';

/**
 * Analitika korištenja (PLAN A21): katalog evenata koje aplikacija šalje, server čuva, a dashboard prikazuje.
 *
 * Svaki event ima `n` (vrsta), `k` (šta: ekran, dugme, igra, reklama) i `c` (gdje / kako: ekran, način, korak).
 * Nikad se ne šalje tekst koji je igrač upisao, ime, email ni tekst poruke: ključevi su samo sigurni znakovi.
 *
 * | n          | k                         | c                                             |
 * |------------|---------------------------|-----------------------------------------------|
 * | session    | start                     | jezik aplikacije                              |
 * | screen     | ekran (`game:peaks`)      | prethodni ekran; `ms` vrijeme, `r` = nastavak |
 * | leave      | ekran                     | aplikacija otišla u pozadinu                  |
 * | tap        | dugme (ključ teksta)      | ekran                                         |
 * | game_start | igra                      | način; `lv` nivo                              |
 * | game_end   | igra                      | način; `o` ishod, `ms`, `lv`, `s` bodovi      |
 * | ad         | vrsta reklame             | korak (AD_STEPS); `sc` ekran                  |
 * | tutorial   | uputstvo                  | shown / done                                  |
 * | shop       | `open:<odakle>` / `tap:…` | ekran                                         |
 * | error      | vrsta greške              | ekran                                         |
 */
export const APP_EVENT_NAMES = ['session', 'screen', 'leave', 'tap', 'game_start', 'game_end', 'ad', 'tutorial', 'shop', 'error'] as const;
export type AppEventName = (typeof APP_EVENT_NAMES)[number];

/** ishod partije: pobjeda, poraz, završena bez pobjednika (npr. utrka, igra na bodove), odustao (izašao prije kraja) */
export const GAME_OUTCOMES = ['won', 'lost', 'done', 'left'] as const;
export type GameOutcome = (typeof GAME_OUTCOMES)[number];

/** put reklame: ponuđena → pritisnuta → prikazana → odgledana → nagrada; inače nema reklame, zatvorena ili bez nagrade */
export const AD_STEPS = ['offer', 'tap', 'shown', 'watched', 'granted', 'nofill', 'closed', 'noreward'] as const;
export type AdStep = (typeof AD_STEPS)[number];

/** najviše evenata u jednom paketu */
export const APP_EVENTS_MAX_BATCH = 200;
/** pojedinačni eventi se čuvaju ovoliko dana; dnevni zbirovi ostaju */
export const APP_EVENTS_KEEP_DAYS = 90;

/** siguran ključ: slova, cifre i `_ - : . /`, bez razmaka (pa ne može nositi rečenicu ni email) */
export const EVENT_KEY_RE = /^[A-Za-z0-9_\-:./]{1,60}$/;
export const eventKey = (raw: string): string | null => {
  const k = raw.trim().slice(0, 60);
  return EVENT_KEY_RE.test(k) ? k : null;
};

const key = z.string().regex(EVENT_KEY_RE);
export const AppEventSchema = z
  .object({
    /** redni broj u sesiji: (igrač, sesija, broj) je jedinstveno, pa ponovljen paket ne broji dvaput */
    q: z.number().int().min(0).max(1_000_000),
    /** sesija (slučajna oznaka jednog korištenja aplikacije) */
    sid: z.string().regex(/^[A-Za-z0-9]{8,24}$/),
    /** vrijeme telefona (ms) */
    at: z.number().int().positive(),
    n: z.enum(APP_EVENT_NAMES),
    k: key,
    c: key.optional(),
    /** trajanje (ekran, partija) */
    ms: z.number().int().min(0).max(86_400_000).optional(),
    /** nastavak istog ekrana poslije pozadine: vrijeme se sabira, posjeta ne */
    r: z.literal(true).optional(),
    /** nivo kampanje */
    lv: key.optional(),
    o: z.enum(GAME_OUTCOMES).optional(),
    /** razlog kraja (timeUp, noMoves, ...) */
    why: key.optional(),
    /** bodovi */
    s: z.number().int().min(-1e9).max(1e9).optional(),
    /** ekran na kojem je reklama ponuđena */
    sc: key.optional(),
  })
  .strip();
export type AppEvent = z.infer<typeof AppEventSchema>;

export const AppEventsBatchSchema = z.object({
  /** sat telefona u trenutku slanja: server ispravlja pogrešan sat */
  sentAt: z.number().int().positive(),
  platform: z.string().max(20).optional(),
  appVersion: z.string().max(20).optional(),
  /** provjeravaju se jedan po jedan; neispravan se preskoči, da novija aplikacija ne izgubi cijeli paket */
  events: z.array(z.unknown()).min(1).max(APP_EVENTS_MAX_BATCH),
});

/** Red dnevnog zbira: `name`, `key`, `ctx`, koliko puta i koliko milisekundi. */
export interface EventTally {
  name: string;
  key: string;
  ctx: string;
  n: number;
  ms: number;
}

/**
 * Šta jedan event dodaje u dnevne zbirove. Partija sa nivoom daje i red `level` (`igra/nivo`, start ili ishod),
 * iz kojeg se vidi gdje igrači zapinju; reklama nosi i ekran (`vrsta@ekran`).
 */
export function tallyOf(e: AppEvent): EventTally[] {
  const row = (name: string, k: string, ctx: string | undefined, n = 1, ms = 0): EventTally => ({ name, key: k, ctx: ctx ?? '', n, ms });
  switch (e.n) {
    case 'screen':
      return [row('screen', e.k, e.c, e.r ? 0 : 1, e.ms ?? 0)];
    case 'game_start':
      return [row('game_start', e.k, e.c), ...(e.lv ? [row('level', `${e.k}/${e.lv}`, 'start')] : [])];
    case 'game_end': {
      const o = e.o ?? 'done';
      return [row(`game_${o}`, e.k, e.c, 1, e.ms ?? 0), ...(e.lv ? [row('level', `${e.k}/${e.lv}`, o, 1, e.ms ?? 0)] : [])];
    }
    case 'ad':
      return [row('ad', `${e.k}@${e.sc ?? ''}`, e.c)];
    default:
      return [row(e.n, e.k, e.c, 1, e.ms ?? 0)];
  }
}
