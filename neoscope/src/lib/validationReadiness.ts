export type PiCoverageReadiness =
  | 'unavailable'
  | 'below-target-inconclusive'
  | 'undercovered'
  | 'at-or-above-target';

export function assessPiCoverage(
  coverage: number | null | undefined,
  wilsonUpper: number | null | undefined,
  target = 0.9,
): PiCoverageReadiness {
  if (
    coverage == null ||
    wilsonUpper == null ||
    !Number.isFinite(coverage) ||
    !Number.isFinite(wilsonUpper) ||
    !Number.isFinite(target) ||
    target <= 0 ||
    target >= 1
  ) {
    return 'unavailable';
  }
  if (coverage >= target) return 'at-or-above-target';
  return wilsonUpper < target ? 'undercovered' : 'below-target-inconclusive';
}
