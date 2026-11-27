/**
 * Jednokratna konverzija nivoa iz prototipa (testsolitarie/src/data/levels/*.ts)
 * u novi PeaksLayout JSON.
 *
 * Upotreba: npx tsx scripts/convert-prototype-levels.ts <folder sa data/levels> <izlazni folder>
 *
 * Prototip nema z (svi zIndex: 0), nego eksplicitne zavisnosti. z se ovdje izvodi iz
 * zavisnosti (pločica koja pokriva druge je sloj iznad njih), a zatim se compileLayout()
 * provjerava da li automatsko računanje po preklapanju daje iste zavisnosti.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { compileLayout, type PeaksLayout, type PeaksLayoutDraftInput, type PeaksTileDraft } from '@peakspin/rules-schema';

interface ProtoTile {
  id: number;
  position: { x: number; y: number } | null;
  location: string;
  type: string;
  listOfPositionIdsThisIdDependsOn: number[];
  cardLockedByOtherCard?: number[];
}

const [srcDir, outDir] = process.argv.slice(2);
if (!srcDir || !outDir) throw new Error('Upotreba: convert-prototype-levels.ts <src data folder> <out folder>');
mkdirSync(outDir, { recursive: true });

const report: string[] = [];

for (const level of [1, 2, 3]) {
  const mod = await import(pathToFileURL(resolve(srcDir, 'levels', `${level}.ts`)).href);
  const proto: Record<string, ProtoTile> = mod.default;
  const field = Object.values(proto).filter((t) => t.location === 'field');
  const tid = (n: number) => `t${n}`;

  // z: 0 ako ne pokriva ništa, inače 1 + max z pločica koje pokriva
  const covers = new Map<number, number[]>(field.map((t) => [t.id, []]));
  for (const t of field) for (const d of t.listOfPositionIdsThisIdDependsOn) covers.get(d)?.push(t.id);
  const zMemo = new Map<number, number>();
  const z = (id: number): number => {
    if (zMemo.has(id)) return zMemo.get(id)!;
    const below = covers.get(id) ?? [];
    const v = below.length === 0 ? 0 : 1 + Math.max(...below.map(z));
    zMemo.set(id, v);
    return v;
  };

  const tiles: PeaksTileDraft[] = field.map((t) => ({
    id: tid(t.id),
    kind: t.type === 'lock' ? 'key' : 'card',
    x: t.position!.x,
    y: t.position!.y,
    z: z(t.id),
    ...(t.cardLockedByOtherCard?.length ? { lockedByKey: tid(t.cardLockedByOtherCard[0]!) } : {}),
  }));

  const draft: PeaksLayoutDraftInput = {
    id: `proto-${level}`,
    name: { bs: `Prototip nivo ${level}`, en: `Prototype level ${level}` },
    version: 1,
    pools: ['campaign', 'quick'],
    campaignOrder: level,
    tags: ['prototype'],
    tiles,
  };
  const layout: PeaksLayout = compileLayout(draft);

  // poređenje: automatsko pokrivanje vs ručne zavisnosti iz prototipa
  let diffs = 0;
  for (const t of field) {
    const expected = new Set(t.listOfPositionIdsThisIdDependsOn.map(tid));
    const got = new Set(layout.tiles.find((x) => x.id === tid(t.id))!.coveredBy);
    const missing = [...expected].filter((e) => !got.has(e));
    const extra = [...got].filter((g) => !expected.has(g));
    if (missing.length || extra.length) {
      diffs++;
      report.push(`nivo ${level} ${tid(t.id)}: fali [${missing}] višak [${extra}]`);
    }
  }
  const keys = tiles.filter((t) => t.kind === 'key').length;
  report.push(
    `nivo ${level}: ${tiles.length} pločica (${keys} ključ), slojeva ${Math.max(...tiles.map((t) => t.z)) + 1}, razlika u pokrivanju: ${diffs}`,
  );
  writeFileSync(join(outDir, `proto-${level}.json`), JSON.stringify(layout, null, 2) + '\n');
}

console.log(report.join('\n'));
