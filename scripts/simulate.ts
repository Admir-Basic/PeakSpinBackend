/**
 * Simulator: bot odigra N partija i ispiše statistiku.
 * Isto će raditi i dugme "Simuliraj" u adminu (za težinu nivoa i ciljeve rundi).
 *
 * Upotreba: npx tsx scripts/simulate.ts [brojPartija]
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { PEAKS_DEFAULT_RULES, PeaksLayoutSchema, SPINYAMB_DEFAULT_RULES, SPINYAMB_MULTIPLAYER_RULES, type SpinYambRules } from '@peakspin/rules-schema';
import { playPeaks, playSpinYamb } from '@peakspin/bots';

const N = Number(process.argv[2] ?? 500);
const pct = (x: number) => `${(x * 100).toFixed(1)} %`;
const quantile = (xs: number[], q: number) => {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(q * s.length))] ?? 0;
};
const avg = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / Math.max(1, xs.length);
const fmt = (n: number) => Math.round(n).toLocaleString('bs-BA');

const report: Record<string, unknown> = { runs: N, date: new Date().toISOString() };

console.log(`\n=== Peaks (${N} partija po nivou, bot sa 5 % pogrešnih dodira, ~1,2 s po potezu) ===`);
console.log('nivo      | očišćeno | prosjek  | p50      | p90      | max streak (prosj.)');
const peaks: Record<string, unknown> = {};
for (const n of [1, 2, 3]) {
  const layout = PeaksLayoutSchema.parse(JSON.parse(readFileSync(`packages/docs/examples/layouts/proto-${n}.json`, 'utf8')));
  const res = Array.from({ length: N }, (_, i) => playPeaks(PEAKS_DEFAULT_RULES, layout, `sim-${n}-${i}`, { mistakeRate: 0.05 }).result);
  const scores = res.map((r) => r.score);
  const row = {
    winRate: avg(res.map((r) => (r.cleared ? 1 : 0))),
    avgScore: avg(scores),
    p50Score: quantile(scores, 0.5),
    p90Score: quantile(scores, 0.9),
    avgMaxStreak: avg(res.map((r) => r.maxStreak)),
    endReasons: Object.fromEntries(['cleared', 'noMoves', 'timeUp'].map((k) => [k, res.filter((r) => r.endReason === k).length])),
  };
  peaks[`proto-${n}`] = row;
  console.log(`proto-${n}   | ${pct(row.winRate).padStart(8)} | ${fmt(row.avgScore).padStart(8)} | ${fmt(row.p50Score).padStart(8)} | ${fmt(row.p90Score).padStart(8)} | ${row.avgMaxStreak.toFixed(1)}`);
}
report.peaks = peaks;

function simSpin(name: string, rules: SpinYambRules) {
  const res = Array.from({ length: N }, (_, i) => playSpinYamb(rules, `sy-${name}-${i}`).result);
  const rounds = rules.rounds.count;
  console.log(`\n=== Spin Yamb: ${name} (${N} partija, ~1,8 s po vrtnji + 0,7 s odluka) ===`);
  console.log('runda | cilj     | dostignut | prosj. bodova | prosj. upisa');
  const perRound = [];
  for (let r = 0; r < rounds; r++) {
    const rs = res.map((x) => x.rounds[r]!).filter(Boolean);
    const row = {
      round: r + 1,
      goal: rs[0]?.goal ?? 0,
      goalRate: avg(rs.map((x) => (x.goalReached ? 1 : 0))),
      avgScore: avg(rs.map((x) => x.score)),
      avgPicks: avg(rs.map((x) => x.picks.length)),
    };
    perRound.push(row);
    console.log(`${String(row.round).padStart(5)} | ${fmt(row.goal).padStart(8)} | ${pct(row.goalRate).padStart(9)} | ${fmt(row.avgScore).padStart(13)} | ${row.avgPicks.toFixed(1)}`);
  }
  const totals = res.map((x) => x.totalScore);
  const summary = { avgTotal: avg(totals), p50Total: quantile(totals, 0.5), p90Total: quantile(totals, 0.9), allGoalsRate: avg(res.map((x) => (x.goalsReached === rounds ? 1 : 0))) };
  console.log(`ukupno: prosjek ${fmt(summary.avgTotal)}, p50 ${fmt(summary.p50Total)}, p90 ${fmt(summary.p90Total)}, svih 5 ciljeva: ${pct(summary.allGoalsRate)}`);
  return { perRound, ...summary };
}
report.spinyamb = { solo: simSpin('solo', SPINYAMB_DEFAULT_RULES), multiplayer: simSpin('multiplayer', SPINYAMB_MULTIPLAYER_RULES) };

writeFileSync('packages/docs/examples/simulation.json', JSON.stringify(report, null, 2) + '\n');
console.log('\nSačuvano u packages/docs/examples/simulation.json');
