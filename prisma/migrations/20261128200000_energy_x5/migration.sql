-- Energija ×5 (2026-11-28): iste vrijednosti u finijim jedinicama.
-- Igrači: trenutna energija ×5 (gornja granica 999, kao energyHardCap u šemi).
UPDATE "Player" SET "energy" = LEAST("energy" * 5, 999);

-- Snimljena pravila nagrada (Setting 'rewards', sve verzije): energija u pravilima ×5,
-- punjenje 6 puta brže po jedinici (30 min za 1 → 5 min za 1, isto kao 5 ⚡ za 25 min).
CREATE OR REPLACE FUNCTION pg_temp.x5(v jsonb, path text[], cap int) RETURNS jsonb AS $$
  SELECT CASE WHEN v #> path IS NULL THEN v
              ELSE jsonb_set(v, path, to_jsonb(LEAST((v #>> path)::int * 5, cap))) END
$$ LANGUAGE sql;

UPDATE "Setting" SET "value" =
  pg_temp.x5(pg_temp.x5(pg_temp.x5(pg_temp.x5(pg_temp.x5(pg_temp.x5(pg_temp.x5(pg_temp.x5(
    "value"::jsonb,
    '{economy,energyMax}', 250),
    '{economy,energyHardCap}', 999),
    '{economy,campaignCost}', 50),
    '{economy,onlineCost}', 50),
    '{economy,shop,energy1,energy}', 500),
    '{economy,store,energy10,energy}', 999),
    '{economy,store,energy30,energy}', 999),
    '{economy,store,starter,energy}', 999)
WHERE "key" = 'rewards';

UPDATE "Setting" SET "value" = jsonb_set("value"::jsonb, '{economy,energyRegenMinutes}',
  to_jsonb(GREATEST(1, ROUND(("value"::jsonb #>> '{economy,energyRegenMinutes}')::numeric / 6))::int))
WHERE "key" = 'rewards' AND "value"::jsonb #> '{economy,energyRegenMinutes}' IS NOT NULL;
