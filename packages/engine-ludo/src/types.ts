import type { ActionRejection } from '@peakspin/engine-core';
import type { LudoPower, LudoRules, LudoTrap } from '@peakspin/rules-schema';

/**
 * Ko sjedi za stolom: boja svakog mjesta (0 zelena, 1 ljubičasta, 2 žuta, 3 plava; na plusu startovi 0, 10, 20, 30).
 * Dva igrača obično sjede jedan naspram drugog: [0, 2].
 */
export interface LudoSetup {
  colors: number[];
  /**
   * Mjesta koja igraju botovi (engine v4, 2026-12-16). Kad svi ostali (ljudi) završe ili odustanu, partija se odmah
   * završi, a botovi koji nisu stigli dobiju mjesta po napretku (`buildLudoResult`), da igrač ne čeka botove.
   */
  bots?: number[];
}

export type LudoStatus = 'ready' | 'playing' | 'ended';
/** finished = svi osim jednog (ili prvi, `end.mode = firstFinish`) doveli figure; resigned = ostao jedan igrač */
export type LudoEndReason = 'finished' | 'resigned';
/** roll = čeka se bacanje, move = bačeno, čeka se izbor figure */
export type LudoPhase = 'roll' | 'move';

/**
 * Položaj figure je napredak od svog starta: -1 = u kolibi, 0..track-1 = na stazi (0 = svoj start),
 * track..track+home-1 = mjesto u kućici. Na planinskoj stazi svi kreću sa polja 0, a vrh je `track` za sve figure.
 */
export const IN_BASE = -1;

export interface LudoSeatStats {
  rolls: number;
  sixes: number;
  moves: number;
  /** pojedene tuđe figure */
  captures: number;
  /** koliko puta su ovom igraču pojeli figuru */
  captured: number;
  /** uzeta "?" polja (Zabava) */
  picked: number;
  /** iskorištena pojačanja */
  powers: number;
  /** skupljeni kristali (planinska staza) */
  crystals: number;
  /** koliko puta je figura ovog igrača nagazila bombu / zaspala na krevetu */
  bombed: number;
  slept: number;
}

export interface LudoState {
  readonly rules: LudoRules;
  readonly seed: string;
  readonly colors: number[];
  status: LudoStatus;
  endReason: LudoEndReason | null;
  nowMs: number;
  /** početak tekuće faze (sat poteza se mjeri od njega) */
  phaseStartMs: number;
  /** položaji figura po mjestu */
  pieces: number[][];
  /** mjesto na potezu */
  current: number;
  phase: LudoPhase;
  /** zadnje bacanje (u fazi move = broj koji se igra) */
  dice: number | null;
  /** redni broj bacanja u partiji: kocka = rng(seed, broj), pa svi vide isto */
  rollCount: number;
  /** preostala bacanja u ovom potezu kad nema figure koja se može pomjeriti (tri bacanja) */
  triesLeft: number;
  /** šestice zaredom u ovom potezu */
  sixesInRow: number;
  /** mjesta koja su završila, redom */
  finished: number[];
  /** mjesta botova iz `setup.bots` (prazno = svi su ljudi, igra se do kraja kao prije) */
  bots: number[];
  /** mjesta koja su odustala (figure su vraćene u kolibu, preskaču se) */
  resigned: boolean[];
  stats: LudoSeatStats[];
  /** broj poteza (svaka promjena igrača na potezu) */
  turns: number;

  // ── Zabava (faza 4): sve je prazno kad `rules.powers.enabled` nije uključeno ──
  /** apsolutna polja staze sa "?" */
  powerFields: number[];
  /** pojačanja u džepu po mjestu */
  pockets: LudoPower[][];
  /** figura pod štitom po mjestu (do sljedećeg poteza tog igrača), ili null */
  shield: (number | null)[];
  /** mjesto preskače svoj sljedeći potez */
  frozen: boolean[];
  /** mjesto je preskočilo zadnji potez (ne može ponovo biti zaleđeno dok ne odigra) */
  skipped: boolean[];
  /** igrač na potezu je već iskoristio pojačanje u ovom potezu */
  powerUsed: boolean;
  /** v6: igrač na potezu je iskoristio Odigraj opet, pa kad potez završi baca još jednom */
  extra?: boolean;
  /**
   * v6: igrač na potezu je upravo izvukao Odigraj opet, a potez bi prešao na sljedećeg: čeka se izbor
   * (pojačanje `extra` = baca odmah, `pass` = sačuva kartu i potez ide dalje). Faza je tada `roll`, ali bacanja nema.
   */
  offer?: boolean;
  /** brojači za rng: izvučena pojačanja i nova "?" polja */
  powerDraws: number;
  fieldSpawns: number;

  // ── Zamke (v5): prazno kad `rules.traps.enabled` nije uključeno ili je tabla staza ──
  /** zamke na stazi (apsolutno polje; `by` = mjesto koje ju je postavilo pojačanjem, v6: ne obnavlja se) */
  traps: { field: number; kind: LudoTrap; by?: number }[];
  /**
   * San figure po mjestu: 0 = budna, 2 = upravo zaspala (ovaj potez), 1 = spava kroz sljedeći potez vlasnika.
   * Kad potez vlasnika prođe (ili ga preskoči), broj se smanji; na 0 se budi (događaj `woke`).
   */
  sleep: number[][];
  /** brojač za rng novih zamki */
  trapSpawns: number;

  // ── Planinska staza (faza 6): prazno kad `rules.board.shape` nije `trail` ──
  /** preostali prelasci po polju staze (važi samo za mostove; 0 = most je pukao) */
  bridgeLeft: number[];
  /** polja sa kristalom koji još niko nije uzeo */
  crystals: number[];
  /** krugovi: koliko puta je mjesto 0 počelo potez (lavina ide po krugovima) */
  round: number;
}

export type LudoAction =
  | { type: 'start'; at: 0 }
  | { type: 'roll'; at: number; seat: number }
  | { type: 'move'; at: number; seat: number; piece: number }
  /** sat poteza je istekao: engine sam odigra tekuću fazu (baci ili zadani potez) */
  | { type: 'timeout'; at: number; seat: number }
  /** igrač je napustio partiju (u sobi ga obično preuzme bot, pa ovo dolazi samo kad bota nema) */
  | { type: 'resign'; at: number; seat: number }
  /** v6: ne koristi sada izvučeno Odigraj opet (karta ostaje u džepu), potez ide dalje */
  | { type: 'pass'; at: number; seat: number }
  /**
   * Zabava: iskoristi pojačanje iz džepa (`piece` za štit i izlazak, `target` = protivnik za zaleđivanje,
   * `field` = apsolutno polje staze za bombu i krevet, v6)
   */
  | { type: 'power'; at: number; seat: number; power: LudoPower; piece?: number; target?: number; field?: number };

export type LudoRejectionCode =
  | 'NOT_STARTED'
  | 'ALREADY_STARTED'
  | 'ENDED'
  | 'TIME_ORDER'
  | 'NOT_YOUR_TURN'
  | 'WRONG_PHASE'
  | 'BAD_PIECE'
  | 'ILLEGAL_MOVE'
  | 'TOO_EARLY'
  | 'NO_TIMER'
  | 'BAD_SEAT'
  | 'NO_POWERS'
  | 'NO_POWER'
  | 'POWER_USED'
  | 'BAD_TARGET'
  | 'BAD_FIELD'
  | 'NO_OFFER';

export type LudoRejection = ActionRejection<LudoRejectionCode>;

export type LudoEvent =
  | { type: 'started' }
  | { type: 'rolled'; seat: number; value: number; rollCount: number }
  /** nema poteza za ovo bacanje; `again` = igrač baca ponovo */
  | { type: 'noMove'; seat: number; value: number; again: boolean }
  /** pomjerena figura; `path` = napredak polje po polje (za animaciju) */
  | { type: 'moved'; seat: number; piece: number; from: number; to: number; path: number[] }
  | { type: 'entered'; seat: number; piece: number }
  /** `to` = gdje pojedena figura ide (na stazi zadnji kamp ispod nje; bez polja = kolibu) */
  | { type: 'captured'; seat: number; piece: number; victimSeat: number; victimPiece: number; field: number; to?: number }
  | { type: 'homed'; seat: number; piece: number; spot: number }
  | { type: 'seatFinished'; seat: number; place: number }
  /** šestica (ili Odigraj opet, `extra`): isti igrač baca ponovo */
  | { type: 'rollAgain'; seat: number; extra?: boolean }
  /** v6: izvučeno Odigraj opet, igrač bira da li ga koristi odmah */
  | { type: 'extraOffer'; seat: number }
  /** v6: igrač nije iskoristio ponuđeno Odigraj opet */
  | { type: 'passed'; seat: number }
  | { type: 'turn'; seat: number }
  | { type: 'timedOut'; seat: number; phase: LudoPhase }
  | { type: 'resigned'; seat: number }
  | { type: 'ended'; reason: LudoEndReason }
  /** Zabava: figura je stala na "?" i uzela pojačanje */
  | { type: 'powerPicked'; seat: number; piece: number; field: number; power: LudoPower }
  /** novo "?" polje na stazi */
  | { type: 'powerSpawned'; field: number }
  | { type: 'powerUsed'; seat: number; power: LudoPower; piece?: number; target?: number; field?: number }
  /** nova zamka na stazi (`by` = postavio ju je igrač pojačanjem) */
  | { type: 'trapSpawned'; field: number; kind: LudoTrap; by?: number }
  /**
   * Figura je stala na zamku: bomba = figura ide u kolibu, krevet = zaspi. `blocked` = štit ju je zaštitio
   * (zamka nestane bez posljedica).
   */
  | { type: 'trap'; seat: number; piece: number; field: number; kind: LudoTrap; blocked?: boolean }
  /** figura se probudila (prošao je potez vlasnika u kojem je spavala) */
  | { type: 'woke'; seat: number; piece: number }
  /** štit je istekao (počeo je sljedeći potez vlasnika) */
  | { type: 'shieldEnded'; seat: number; piece: number }
  /** zaleđeno mjesto je preskočilo potez */
  | { type: 'skipped'; seat: number }
  /**
   * Planinska staza: polje je pomjerilo figuru poslije koraka (`moved` ima `to` = konačno polje, a `path` samo
   * korake do polja na kojem je stala). `fall` = most je pukao, figura pada do kampa (`to` = IN_BASE ili kamp).
   */
  | { type: 'trail'; seat: number; piece: number; effect: TrailEffect; from: number; to: number }
  /** most je pukao (ko stoji na njemu pada, svako dobije svoj `trail` događaj sa `fall`) */
  | { type: 'bridgeBroke'; field: number }
  /** figura je uzela kristal */
  | { type: 'crystal'; seat: number; piece: number; field: number }
  /** lavina: figure u zoni ispod vrha se vraćaju do kampa ispod zone */
  | { type: 'avalanche'; moves: { seat: number; piece: number; from: number; to: number }[] };

/** šta je polje staze uradilo figuri */
export type TrailEffect = 'rockfall' | 'ice' | 'lift' | 'wind' | 'fall';

export interface LudoResult {
  /** mjesta po plasmanu (prvi = pobjednik) */
  order: number[];
  /** plasman po mjestu (1 = prvi) */
  places: number[];
  winner: number;
  endReason: LudoEndReason;
  durationMs: number;
  turns: number;
  rolls: number;
  stats: LudoSeatStats[];
  /** figure u kućici po mjestu */
  home: number[];
}
