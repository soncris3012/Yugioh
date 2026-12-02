/**
 * Standard Elo calculation used by authoritative ranked/private PvP matches.
 */
export function computeEloUpdate(p1Elo = 1000, p2Elo = 1000, winnerIdx = null, kFactor = 32) {
  const r1 = Math.max(100, Number(p1Elo) || 1000);
  const r2 = Math.max(100, Number(p2Elo) || 1000);
  if (winnerIdx !== 0 && winnerIdx !== 1) {
    return { p1New: r1, p2New: r2, p1Delta: 0, p2Delta: 0 };
  }
  const expected1 = 1 / (1 + Math.pow(10, (r2 - r1) / 400));
  const actual1 = winnerIdx === 0 ? 1 : 0;
  const p1Delta = Math.round(kFactor * (actual1 - expected1));
  const p2Delta = -p1Delta;
  return {
    p1New: Math.max(100, r1 + p1Delta),
    p2New: Math.max(100, r2 + p2Delta),
    p1Delta,
    p2Delta
  };
}
