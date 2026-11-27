import { z } from 'zod';

/**
 * Metapodaci za admin forme. Admin panel čita JSON Schema (z.toJSONSchema)
 * i iz ovih polja crta labelu, pomoć, jedinicu i grupu polja.
 */
export interface LocalizedText {
  bs: string;
  en: string;
}

export type FieldUnit = 's' | 'pts' | '%' | 'x' | 'cards' | 'reels' | 'players' | 'count';

export interface FieldMeta {
  title: string; // en, za alate koji razumiju samo standardni JSON Schema title
  label: LocalizedText;
  help?: LocalizedText;
  unit?: FieldUnit;
  /** Polje se ne smije mijenjati u rangiranim i turnirskim pravilima (fer igra). */
  lockedInRanked?: boolean;
}

export const LocalizedTextSchema = z.object({
  bs: z.string().min(1),
  en: z.string().min(1),
});

/** Kratki helper: m('Labela', 'Label', { unit: 's' }) */
export function m(
  bs: string,
  en: string,
  extra: Omit<Partial<FieldMeta>, 'title' | 'label'> & { helpBs?: string; helpEn?: string } = {},
): FieldMeta & Record<string, unknown> {
  const { helpBs, helpEn, ...rest } = extra;
  return {
    title: en,
    label: { bs, en },
    ...(helpBs && helpEn ? { help: { bs: helpBs, en: helpEn } } : {}),
    ...rest,
  };
}
