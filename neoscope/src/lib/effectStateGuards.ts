export interface FocusedAlertRef {
  session_date: string;
  symbol: string;
  ts_ms: number;
  type?: string;
}

export function sameStringArray(a: readonly string[], b: readonly string[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

export function reuseArrayIfEqual(
  prev: string[],
  next: string[],
): string[] {
  return sameStringArray(prev, next) ? prev : next;
}

export function appendUniqueString(prev: string[], value: string): string[] {
  if (!value || prev.includes(value)) return prev;
  return [...prev, value];
}

export function mergePortfolioWeights(
  prev: Record<string, number>,
  symbols: readonly string[],
): Record<string, number> {
  if (!symbols.length) {
    return Object.keys(prev).length === 0 ? prev : {};
  }
  const defaultW = Math.round((100 / symbols.length) * 10) / 10;
  const next: Record<string, number> = {};
  for (const s of symbols) {
    next[s] = prev[s] !== undefined ? prev[s] : defaultW;
  }
  const prevKeys = Object.keys(prev);
  if (
    prevKeys.length === symbols.length &&
    symbols.every((s) => Object.prototype.hasOwnProperty.call(prev, s) && prev[s] === next[s])
  ) {
    return prev;
  }
  return next;
}

export function resolveSecondaryComparisonSymbol(
  symOptions: readonly string[],
  symA: string,
  currentSymB: string,
): string {
  if (!symOptions.length) return '';
  if (symOptions.length === 1) return symOptions[0];
  const anchorA = symA && symOptions.includes(symA) ? symA : symOptions[0];
  if (currentSymB && symOptions.includes(currentSymB) && currentSymB !== anchorA) {
    return currentSymB;
  }
  return symOptions.find((x) => x !== anchorA) || symOptions[0];
}

export function matchesFocusedAlert(row: any, focused: FocusedAlertRef): boolean {
  return (
    row?.session_date === focused.session_date &&
    row?.symbol === focused.symbol &&
    row?.ts_ms === focused.ts_ms &&
    (!focused.type || row?.type === focused.type)
  );
}

export function resolveFocusedAlertDisposition(
  focused: FocusedAlertRef | null | undefined,
  allAlerts: readonly any[],
  filteredSortedAlerts: readonly any[],
): { action: 'none' | 'match' | 'wait_filters' | 'missing_consume'; matchIdx: number } {
  if (!focused) return { action: 'none', matchIdx: -1 };
  const matchIdx = filteredSortedAlerts.findIndex((a) => matchesFocusedAlert(a, focused));
  if (matchIdx >= 0) {
    return { action: 'match', matchIdx };
  }
  const existsInAll = allAlerts.some((a) => matchesFocusedAlert(a, focused));
  if (existsInAll) {
    return { action: 'wait_filters', matchIdx: -1 };
  }
  return { action: 'missing_consume', matchIdx: -1 };
}
