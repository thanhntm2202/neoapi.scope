export interface ForeignFlowRow {
  ts?: string | null;
  ts_ms?: number | null;
  f_remain?: number | null;
  f_room?: number | null;
  d_f_net_val?: number | null;
}

export type RoomRiskBand = 'NO_DATA' | 'CRITICAL' | 'LOW' | 'WATCH' | 'SUFFICIENT';

export interface ForeignRoomSummary {
  latestRemain: number | null;
  latestRoom: number | null;
  remainPct: number | null;
  peakRemainPct: number | null;
  lowRemainPct: number | null;
  consumedPct: number | null;
  changePctPoints: number | null;
  riskBand: RoomRiskBand;
  roomSeries: { ts: string; remain: number; total: number; remainPct: number }[];
  flowSeries: { ts: string; net: number }[];
  netFlowWindow: number;
  buyFlowCount: number;
  sellFlowCount: number;
}

export function roomRiskBand(remainPct: number | null): RoomRiskBand {
  if (remainPct === null || !Number.isFinite(remainPct)) return 'NO_DATA';
  if (remainPct < 5) return 'CRITICAL';
  if (remainPct < 10) return 'LOW';
  if (remainPct < 20) return 'WATCH';
  return 'SUFFICIENT';
}

export function summarizeForeignFlow(rows: ForeignFlowRow[], provider: string): ForeignRoomSummary {
  const roomSeries = rows
    .filter((r) => r.f_remain != null && r.f_room != null && Number(r.f_room) > 0)
    .map((r) => {
      const remain = Number(r.f_remain);
      const total = Number(r.f_room);
      return {
        ts: r.ts || '',
        remain,
        total,
        remainPct: (remain / total) * 100,
      };
    })
    .filter((r) => r.ts && Number.isFinite(r.remain) && Number.isFinite(r.total) && Number.isFinite(r.remainPct));

  const latest = roomSeries.length ? roomSeries[roomSeries.length - 1] : null;
  const first = roomSeries.length ? roomSeries[0] : null;
  const pctValues = roomSeries.map((r) => r.remainPct);
  const remainPct = latest?.remainPct ?? null;

  const flowRows = provider === 'SSI'
    ? []
    : rows.filter((r) => r.d_f_net_val != null && Number.isFinite(Number(r.d_f_net_val)));
  const flowSeries = flowRows.map((r) => ({ ts: r.ts || '', net: Number(r.d_f_net_val) }))
    .filter((r) => r.ts && Number.isFinite(r.net));
  const netFlowWindow = flowSeries.reduce((sum, r) => sum + r.net, 0);

  return {
    latestRemain: latest?.remain ?? null,
    latestRoom: latest?.total ?? null,
    remainPct,
    peakRemainPct: pctValues.length ? Math.max(...pctValues) : null,
    lowRemainPct: pctValues.length ? Math.min(...pctValues) : null,
    consumedPct: latest && latest.total > 0 ? ((latest.total - latest.remain) / latest.total) * 100 : null,
    changePctPoints: latest && first ? latest.remainPct - first.remainPct : null,
    riskBand: roomRiskBand(remainPct),
    roomSeries,
    flowSeries,
    netFlowWindow,
    buyFlowCount: flowSeries.filter((r) => r.net > 0).length,
    sellFlowCount: flowSeries.filter((r) => r.net < 0).length,
  };
}
