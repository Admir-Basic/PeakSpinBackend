import { TARGET_PRIORITY, type GameMode, type RuleSetTarget } from './common';

/** Minimalni oblik RuleSeta potreban za izbor (radi i za Peaks i za Spin Yamb). */
export interface ResolvableRuleSet<R> {
  id: string;
  version: number;
  status: 'draft' | 'published' | 'archived';
  target: RuleSetTarget;
  validFrom?: string;
  validTo?: string;
  rules: R;
}

export interface ResolveContext {
  mode: GameMode;
  /** ISO vrijeme početka meča */
  now: string;
  eventId?: string;
  groupPresetKey?: string;
}

/**
 * Bira pravila za meč: samo objavljena i važeća u trenutku `now`;
 * najspecifičniji target pobjeđuje (event > groupPreset > modes > global);
 * kod istog nivoa pobjeđuje veća verzija.
 */
export function resolveRuleSet<R>(sets: readonly ResolvableRuleSet<R>[], ctx: ResolveContext): ResolvableRuleSet<R> | undefined {
  const t = Date.parse(ctx.now);
  const applies = (s: ResolvableRuleSet<R>) => {
    if (s.status !== 'published') return false;
    if (s.validFrom && Date.parse(s.validFrom) > t) return false;
    if (s.validTo && Date.parse(s.validTo) <= t) return false;
    switch (s.target.type) {
      case 'global':
        return true;
      case 'modes':
        return s.target.modes.includes(ctx.mode);
      case 'event':
        return s.target.eventId === ctx.eventId;
      case 'groupPreset':
        return s.target.presetKey === ctx.groupPresetKey;
    }
  };
  return sets
    .filter(applies)
    .sort((a, b) => TARGET_PRIORITY[b.target.type] - TARGET_PRIORITY[a.target.type] || b.version - a.version)[0];
}
