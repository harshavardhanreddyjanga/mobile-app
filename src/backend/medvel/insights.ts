/**
 * Medvel management figures, alerts and settings mapped onto the app's
 * contract. Routes (apps/api/src/modules/managementFacts, managementAlerts,
 * managementBranches):
 *   GET /management/insights/home | metrics/:metric | beds | open-dues | filters
 *   GET /management/branches
 *   GET /management/alerts, PATCH /management/alerts/:id/read
 *   GET|PUT /management/alerts/preferences, GET|POST /management/alerts/rules, PATCH|DELETE /management/alerts/rules/:id
 *   GET /management/insights/targets | bills
 * Money arrives in paise and leaves here in rupees.
 */
import type {
  AlertDetails,
  BranchCompare,
  BranchCompareCell,
  BranchCompareKey,
  DailySummary,
  DailySummaryFigure,
  StaffDirectory,
  AlertRule,
  AlertRuleKind,
  AlertRules,
  AppAlert,
  BillsBehind,
  BuiltInAlert,
  Targets,
  BedsNow,
  BranchAccess,
  CollectionSources,
  DefaultRange,
  Figure,
  FigureKey,
  FigureUnit,
  FilterOptions,
  HomeFigures,
  OpenDue,
  UserPreferences,
  BillPart,
  RevenueParts,
  WardFigures,
  WardsReport,
  InpatientAdvances,
  AgeingReport,
  AgeingRow,
  DiagnosticsPart,
  DiagnosticsReport,
  MonthTargets,
  PharmacyReport,
  ReferralsReport,
  FeedbackReport,
  TargetLine,
  TheatreReport,
} from '../types';

const FIGURES: readonly FigureKey[] = [
  'billed',
  'collected',
  'outstanding',
  'opd',
  'registrations',
  'admissions',
  'discharges',
  'er',
  'surgeries',
  'appointments',
  'walkins',
  'inpatients',
  'occupancy',
  'conversion',
  'averageStay',
  'bedDays',
];
const isFigure = (v: unknown): v is FigureKey => typeof v === 'string' && (FIGURES as readonly string[]).includes(v);

export interface MedvelSourcesDto {
  period: number;
  earlier_1_7: number;
  earlier_8_30: number;
  earlier_over_30: number;
  advance_received: number;
  refund_paid: number;
}

export interface MedvelMetricResultDto {
  metric: string;
  unit: 'paise' | 'count' | 'percent' | 'days';
  kind: Figure['kind'];
  from: string;
  to: string;
  periodTo: string;
  compareFrom: string | null;
  compareTo: string | null;
  upTo: { slot: number; time: string } | null;
  refreshedAt: string | null;
  total: number | null;
  compareTotal: number | null;
  unavailable: string | null;
  granularity: Figure['granularity'];
  series: { key: string; value: number | null }[];
  compareSeries: { key: string; value: number | null }[];
  breakdown: { key: string; value: number | null; compareValue: number | null }[];
  groups: { key: string; label: string; departmentId: string | null; departmentName: string | null; value: number | null; compareValue: number | null }[] | null;
  sources: MedvelSourcesDto | null;
  compareSources: MedvelSourcesDto | null;
  /** Newer servers only. */
  parts?: MedvelPartsDto | null;
  compareParts?: MedvelPartsDto | null;
  counters?: { key: string; label: string; value: number; compareValue: number | null }[] | null;
  shifts?: { key: string; value: number; compareValue: number | null }[] | null;
}

export interface MedvelPartsDto { gross: number; discounts: number; cancelled: number; refunds: number }

export interface MedvelWardRowDto { ward: string; bedDays: number; ipNetPaise: number | null; arpobPaise: number | null; discharges: number; averageStayDays: number | null }
export interface MedvelWardsDto { from: string; to: string; refreshedAt: string | null; totals: MedvelWardRowDto; wards: MedvelWardRowDto[] }

export interface MedvelInpatientAdvancesDto {
  asOf: string;
  totals: { inpatients: number; advanceHeldPaise: number; runningBillPaise: number; aboveAdvance: number; shortfallPaise: number };
  rows: { visitId: string; admissionNumber: string | null; uhid: string; departmentName: string | null; ward: string | null; admittedOn: string | null; advanceHeldPaise: number; runningBillPaise: number; shortfallPaise: number; billAboveAdvance: boolean }[];
}

export interface MedvelHomeDto {
  date: string;
  compareDate: string | null;
  upTo: { slot: number; time: string } | null;
  refreshedAt: string | null;
  tiles: {
    metric: string;
    unit: MedvelMetricResultDto['unit'];
    value: number | null;
    compareValue: number | null;
    unavailable: string | null;
    breakdown?: { key: string; value: number | null }[];
    sources?: MedvelSourcesDto | null;
  }[];
}

export interface MedvelBedsDto {
  date: string | null;
  refreshedAt: string | null;
  unavailable: string | null;
  totals: BedsNow['totals'];
  wards: BedsNow['wards'];
}

export interface MedvelOpenDueDto {
  invoiceId: string;
  billNumber: string;
  uhid: string;
  payerCategory: string;
  payer: string;
  billDate: string;
  ageDays: number;
  outstandingPaise: number;
  billOutstandingPaise: number;
}

export interface MedvelAlertDto {
  id: string;
  type: string;
  title: string;
  lockScreenText: string;
  amountPaise: number | null;
  details: Record<string, unknown> | null;
  businessDate: string;
  readAt: string | null;
  createdAt: string;
  urgent?: boolean;
  notifyAfter?: string | null;
}

export interface MedvelAlertDetailsDto {
  alertId: string;
  type: string;
  amountPaise: number | null;
  bill: {
    invoiceNumber: string; status: string; billDate: string; uhid: string | null; visitType: string | null;
    department: string | null; branch: string | null; doctor: string | null;
    grossPaise: number; discountPaise: number; netPaise: number; paidPaise: number; refundedPaise: number; duePaise: number;
    createdBy: string | null; discountAuthorizedBy: string | null;
    discountSchemes?: { name: string; discountPercent: number | null; approvedBy: string | null; approvedAt: string | null }[];
    discountLines?: { description: string; discountPaise: number }[];
    cancelledAt: string | null; cancelledBy: string | null; cancelReason: string | null;
  } | null;
  refund: { amountPaise: number; method: string; reason: string; refundedAt: string; refundedBy: string | null; invoiceNumber: string | null; uhid: string | null } | null;
}

type MedvelSummaryPair = { current?: unknown; previous?: unknown; occupiedBeds?: unknown; totalBeds?: unknown } | null | undefined;
export interface MedvelDailySummaryDto {
  businessDate: string;
  createdAt: string;
  summary: Record<string, MedvelSummaryPair> | null;
}

/** The six figures of the daily summary (DAILY-01). Money the user's level may not see is null. */
const DAILY_FIGURES: { key: string; figure: FigureKey; label: string; unit: 'money' | 'count' | 'percent' }[] = [
  { key: 'billedRevenuePaise', figure: 'billed', label: 'Billed', unit: 'money' },
  { key: 'collectionsPaise', figure: 'collected', label: 'Collected', unit: 'money' },
  { key: 'opdVisits', figure: 'opd', label: 'OPD visits', unit: 'count' },
  { key: 'admissions', figure: 'admissions', label: 'Admissions', unit: 'count' },
  { key: 'discharges', figure: 'discharges', label: 'Discharges', unit: 'count' },
  { key: 'bedOccupancyPercent', figure: 'occupancy', label: 'Bed occupancy', unit: 'percent' },
];

export function toDailySummary(d: MedvelDailySummaryDto): DailySummary {
  const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  const figures = DAILY_FIGURES.flatMap((f): DailySummaryFigure[] => {
    const p = d.summary?.[f.key];
    // A money figure hidden for this user's role is left out, not shown as zero.
    if (!p || typeof p !== 'object') return f.unit === 'money' ? [] : [{ figure: f.figure, label: f.label, unit: f.unit, value: null, compare: null }];
    const scale = (v: number | null) => (v == null ? null : f.unit === 'money' ? v / 100 : v);
    const occupied = n(p.occupiedBeds), total = n(p.totalBeds);
    return [{
      figure: f.figure,
      label: f.label,
      unit: f.unit,
      value: scale(n(p.current)),
      compare: scale(n(p.previous)),
      ...(f.unit === 'percent' ? { beds: occupied != null && total != null ? { occupied, total } : null } : {}),
    }];
  });
  return { businessDate: d.businessDate, createdAt: d.createdAt, figures };
}

export interface MedvelBranchCompareDto {
  from: string; to: string; periodTo: string; compareFrom: string | null; compareTo: string | null;
  compare: 'previous' | 'last_year'; refreshedAt: string | null; metrics: string[];
  branches: { branchId: string; branchName: string; values: Record<string, { value: number | null; compareValue: number | null; unavailable: string | null }> }[];
}

/** Money figures in the branch comparison (paise from the server). */
const COMPARE_MONEY = new Set(['billed', 'collected', 'outstanding', 'arpob']);
const isCompareKey = (k: string): k is BranchCompareKey => k === 'collectionRate' || k === 'arpob' || isFigure(k);

export function toBranchCompare(d: MedvelBranchCompareDto): BranchCompare {
  const metrics = d.metrics.filter(isCompareKey);
  return {
    from: d.from, to: d.to, periodTo: d.periodTo, compareFrom: d.compareFrom, compareTo: d.compareTo,
    compare: d.compare === 'last_year' ? 'last_year' : 'previous',
    refreshedAt: d.refreshedAt,
    metrics,
    branches: d.branches.map((b) => {
      const values: Partial<Record<BranchCompareKey, BranchCompareCell>> = {};
      for (const k of metrics) {
        const c = b.values[k];
        if (!c) continue;
        const scale = (v: number | null) => (v == null ? null : COMPARE_MONEY.has(k) ? v / 100 : v);
        values[k] = { value: scale(c.value), compare: scale(c.compareValue), unavailable: c.unavailable ?? null };
      }
      return { branchId: b.branchId, branchName: b.branchName, values };
    }),
  };
}

export function toAlertDetails(d: MedvelAlertDetailsDto): AlertDetails {
  const b = d.bill;
  const r = d.refund;
  return {
    alertId: d.alertId,
    type: d.type,
    amount: d.amountPaise != null ? rupees(d.amountPaise) : null,
    bill: b
      ? {
          invoiceNumber: b.invoiceNumber, status: b.status, billDate: b.billDate, uhid: b.uhid, visitType: b.visitType,
          department: b.department, branch: b.branch, doctor: b.doctor,
          gross: rupees(b.grossPaise), discount: rupees(b.discountPaise), net: rupees(b.netPaise), paid: rupees(b.paidPaise),
          refunded: rupees(b.refundedPaise), due: rupees(b.duePaise),
          createdBy: b.createdBy, discountAuthorizedBy: b.discountAuthorizedBy, discountSchemes: (b.discountSchemes ?? []).map((x) => ({ name: x.name, discountPercent: num(x.discountPercent), approvedBy: str(x.approvedBy), approvedAt: str(x.approvedAt) })),
          discountLines: (b.discountLines ?? []).map((l) => ({ description: l.description, discount: rupees(l.discountPaise) })),
          cancelledAt: b.cancelledAt, cancelledBy: b.cancelledBy, cancelReason: b.cancelReason,
        }
      : null,
    refund: r ? { amount: rupees(r.amountPaise), method: r.method, reason: r.reason, refundedAt: r.refundedAt, refundedBy: r.refundedBy, invoiceNumber: r.invoiceNumber, uhid: r.uhid } : null,
  };
}

/** Alerts about one bill or refund: tapping opens its details. */
export const DETAIL_ALERT_TYPES = new Set(['LARGE_DISCOUNT', 'LARGE_BILL_CANCELLATION', 'LARGE_BILL', 'LARGE_REFUND']);

export interface MedvelPreferencesDto {
  defaultBranchId: string | null;
  defaultDateRange: string;
  dailySummaryEnabled: boolean;
  dailySummaryTime: string;
  occupancyAbovePercent: number | null;
  largeTransactionAbovePaise: number | null;
  discountAbovePaise?: number | null;
  refundAbovePaise?: number | null;
  cancellationAbovePaise?: number | null;
  collectionsBelowDailyTargetPercent: number | null;
  targetReachedEnabled?: boolean;
  urgentAlerts?: string[];
  showAmountsOnLockScreen: boolean;
  quietHoursStart: string | null;
  quietHoursEnd: string | null;
  quietHoursAllowUrgent?: boolean;
}

export interface MedvelAlertRuleDto {
  id: string;
  kind: string;
  ward: string | null;
  threshold: number;
  enabled: boolean;
  urgent: boolean;
}

export interface MedvelTargetsDto {
  date: string;
  available: boolean;
  reason?: string;
  scopeLabel?: string;
  upTo?: { slot: number; time: string } | null;
  rows: { key: string; figure: 'billed' | 'collected'; period: 'day' | 'month'; actualPaise: number; targetPaise: number; expectedShare: number | null }[];
}

export interface MedvelBillsDto {
  metric: 'billed' | 'collected';
  part?: BillPart | null;
  from: string;
  to: string;
  upTo: { slot: number; time: string } | null;
  totalPaise: number;
  billsPaise: number;
  otherPaise: number;
  count: number;
  bills: { invoiceId: string; billNumber: string; uhid: string; cancelled: boolean; billDate: string; lastMovement: string; amountPaise: number }[];
}

const unitOf = (u: MedvelMetricResultDto['unit']): FigureUnit => (u === 'paise' ? 'money' : u);
/** Paise to rupees for money; other units unchanged. */
const scaler = (u: MedvelMetricResultDto['unit']) => (v: number | null) => (v == null ? null : u === 'paise' ? v / 100 : v);
const rupees = (v: number) => v / 100;

function toSources(s: MedvelSourcesDto | null | undefined): CollectionSources | null {
  if (!s) return null;
  return {
    period: rupees(s.period ?? 0),
    earlier_1_7: rupees(s.earlier_1_7 ?? 0),
    earlier_8_30: rupees(s.earlier_8_30 ?? 0),
    earlier_over_30: rupees(s.earlier_over_30 ?? 0),
    advance_received: rupees(s.advance_received ?? 0),
    refund_paid: rupees(s.refund_paid ?? 0),
  };
}

export function toFigure(d: MedvelMetricResultDto): Figure {
  if (!isFigure(d.metric)) throw new Error(`Unknown figure ${d.metric}`);
  const s = scaler(d.unit);
  return {
    figure: d.metric,
    unit: unitOf(d.unit),
    kind: d.kind,
    from: d.from,
    to: d.to,
    periodTo: d.periodTo,
    compareFrom: d.compareFrom,
    compareTo: d.compareTo,
    upTo: d.upTo?.time ?? null,
    refreshedAt: d.refreshedAt,
    total: s(d.total),
    compareTotal: s(d.compareTotal),
    unavailable: d.unavailable,
    granularity: d.granularity,
    series: d.series.map((p) => ({ key: p.key, value: s(p.value) })),
    compareSeries: d.compareSeries.map((p) => ({ key: p.key, value: s(p.value) })),
    breakdown: d.breakdown.map((b) => ({ key: b.key, value: s(b.value), compareValue: s(b.compareValue) })),
    groups: d.groups ? d.groups.map((g) => ({ ...g, value: s(g.value), compareValue: s(g.compareValue) })) : null,
    sources: toSources(d.sources),
    compareSources: toSources(d.compareSources),
    parts: toParts(d.parts),
    compareParts: toParts(d.compareParts),
    counters: d.counters ? d.counters.map((c) => ({ key: c.key, label: c.label, value: rupees(c.value), compareValue: c.compareValue == null ? null : rupees(c.compareValue) })) : null,
    shifts: d.shifts ? d.shifts.map((c) => ({ key: c.key, value: rupees(c.value), compareValue: c.compareValue == null ? null : rupees(c.compareValue) })) : null,
  };
}

function toParts(p: MedvelPartsDto | null | undefined): RevenueParts | null {
  if (!p) return null;
  return { gross: rupees(p.gross), discounts: rupees(p.discounts), cancelled: rupees(p.cancelled), refunds: rupees(p.refunds) };
}

const toWard = (w: MedvelWardRowDto): WardFigures => ({
  ward: w.ward,
  bedDays: w.bedDays,
  ipNet: w.ipNetPaise == null ? null : rupees(w.ipNetPaise),
  arpob: w.arpobPaise == null ? null : rupees(w.arpobPaise),
  discharges: w.discharges,
  averageStay: w.averageStayDays,
});

export const toWardsReport = (d: MedvelWardsDto): WardsReport => ({ from: d.from, to: d.to, refreshedAt: d.refreshedAt, totals: toWard(d.totals), wards: (d.wards ?? []).map(toWard) });

export const toInpatientAdvances = (d: MedvelInpatientAdvancesDto): InpatientAdvances => ({
  asOf: d.asOf,
  totals: {
    inpatients: d.totals.inpatients,
    advanceHeld: rupees(d.totals.advanceHeldPaise),
    runningBill: rupees(d.totals.runningBillPaise),
    aboveAdvance: d.totals.aboveAdvance,
    shortfall: rupees(d.totals.shortfallPaise),
  },
  rows: (d.rows ?? []).map((r) => ({
    id: r.visitId,
    admissionNumber: r.admissionNumber,
    uhid: r.uhid,
    departmentName: r.departmentName,
    ward: r.ward,
    admittedOn: r.admittedOn,
    advanceHeld: rupees(r.advanceHeldPaise),
    runningBill: rupees(r.runningBillPaise),
    shortfall: rupees(r.shortfallPaise),
    billAboveAdvance: r.billAboveAdvance,
  })),
});

export function toHomeFigures(d: MedvelHomeDto): HomeFigures {
  return {
    date: d.date,
    compareDate: d.compareDate,
    upTo: d.upTo?.time ?? null,
    refreshedAt: d.refreshedAt,
    tiles: d.tiles.filter((t) => isFigure(t.metric)).map((t) => {
      const s = scaler(t.unit);
      return {
        figure: t.metric as FigureKey,
        unit: unitOf(t.unit),
        value: s(t.value),
        compareValue: s(t.compareValue),
        unavailable: t.unavailable,
        breakdown: (t.breakdown ?? []).map((b) => ({ key: b.key, value: s(b.value) })),
        sources: toSources(t.sources),
      };
    }),
  };
}

export const toBedsNow = (d: MedvelBedsDto): BedsNow => ({ ...d, wards: d.wards ?? [] });

export const toOpenDue = (d: MedvelOpenDueDto): OpenDue => ({
  id: d.invoiceId,
  billNumber: d.billNumber,
  uhid: d.uhid,
  payerCategory: d.payerCategory,
  payer: d.payer,
  billDate: d.billDate,
  ageDays: d.ageDays,
  amount: rupees(d.outstandingPaise),
  billAmount: rupees(d.billOutstandingPaise),
});

export function toBranchAccess(d: { branches?: { id: string; name: string }[]; canViewAll?: boolean; timeZone?: unknown }): BranchAccess {
  return {
    branches: (d.branches ?? []).map((b) => ({ id: b.id, name: b.name })),
    canViewAll: d.canViewAll === true,
    timeZone: typeof d.timeZone === 'string' && d.timeZone.trim() ? d.timeZone.trim() : null,
  };
}

export const toFilterOptions = (d: Partial<FilterOptions>): FilterOptions => ({ departments: d.departments ?? [], doctors: d.doctors ?? [], doctorFinance: d.doctorFinance === true });

const money = (paise: number) => {
  const v = paise / 100;
  if (v >= 1e7) return `₹${(v / 1e7).toFixed(2)} Cr`;
  if (v >= 1e5) return `₹${(v / 1e5).toFixed(1)} L`;
  return `₹${Math.round(v).toLocaleString('en-IN')}`;
};
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const str = (v: unknown) => (typeof v === 'string' && v ? v : null);

/** Readable title and line for each Medvel alert type, from the alert's own details. */
export function toAppAlert(d: MedvelAlertDto): AppAlert {
  const x = d.details ?? {};
  const bill = str(x.invoiceNumber);
  const amount = d.amountPaise != null ? money(d.amountPaise) : null;
  const date = d.businessDate.slice(0, 10);
  let title = d.title;
  let body = d.lockScreenText;
  let figure: FigureKey = 'billed';
  switch (d.type) {
    case 'HIGH_BED_OCCUPANCY': {
      const pct = num(x.occupancyPercent);
      const limit = num(x.thresholdPercent);
      if (pct != null) title = `Bed occupancy at ${Math.round(pct)}%`;
      if (limit != null) body = `Above your ${limit}% limit`;
      figure = 'occupancy';
      break;
    }
    case 'LARGE_DISCOUNT':
      title = `Discount of ${amount ?? 'a large amount'}${bill ? ` on ${bill}` : ''}`;
      body = 'Above your alert limit';
      break;
    case 'LARGE_BILL_CANCELLATION':
      title = `Bill cancelled: ${amount ?? 'a large amount'}${bill ? ` on ${bill}` : ''}`;
      body = 'Above your alert limit';
      break;
    case 'LARGE_REFUND':
      title = `Refund of ${amount ?? 'a large amount'}`;
      body = 'Above your alert limit';
      figure = 'collected';
      break;
    case 'COLLECTIONS_BELOW_TARGET': {
      const got = num(x.collectionsPaise);
      const daily = num(x.dailyTargetPaise);
      if (got != null && daily) title = `Collections at ${Math.round((got * 100) / daily)}% of the day's target`;
      body = got != null && daily ? `${money(got)} of ${money(daily)}` : body;
      figure = 'collected';
      break;
    }
    case 'TARGET_REACHED': {
      const got = num(x.actualPaise);
      const target = num(x.targetPaise);
      title = x.figure === 'collected' ? "Collections reached today's target" : "Billing reached today's target";
      if (got != null && target) body = `${money(got)} against ${money(target)}`;
      figure = x.figure === 'collected' ? 'collected' : 'billed';
      break;
    }
    case 'WARD_OCCUPANCY_HIGH': {
      const pct = num(x.occupancyPercent);
      const limit = num(x.thresholdPercent);
      const ward = str(x.ward) ?? 'A ward';
      if (pct != null) title = `${ward} at ${Math.round(pct)}% occupancy`;
      if (limit != null) body = `Above your ${limit}% limit`;
      figure = 'occupancy';
      break;
    }
    case 'OUTSTANDING_HIGH': {
      const limit = num(x.thresholdPaise);
      title = `Outstanding dues at ${amount ?? 'above your limit'}`;
      if (limit != null) body = `Above your ${money(limit)} limit`;
      figure = 'outstanding';
      break;
    }
    case 'LARGE_BILL': {
      const limit = num(x.thresholdPaise);
      title = `Bill of ${amount ?? 'a large amount'}${bill ? ` (${bill})` : ''}`;
      body = limit != null ? `Above your ${money(limit)} limit` : 'Above your alert limit';
      break;
    }
    case 'OPD_BELOW_USUAL': {
      const visits = num(x.visits);
      const usual = num(x.usual);
      const at = str(x.upTo);
      if (visits != null && usual != null) body = `${visits} visits${at ? ` by ${at}` : ''}, usually about ${Math.round(usual)}`;
      figure = 'opd';
      break;
    }
    case 'ER_BUSY':
      body = `Your limit is ${num(x.thresholdCount) ?? '—'} an hour`;
      figure = 'er';
      break;
    case 'DAILY_SUMMARY':
      title = 'Daily summary';
      body = "Billing, collections, patients and beds for the day";
      break;
  }
  return {
    id: d.id,
    type: d.type,
    kind: d.type === 'DAILY_SUMMARY' ? 'summary' : d.type === 'TARGET_REACHED' || d.type === 'COLLECTIONS_BELOW_TARGET' ? 'target' : 'alert',
    urgent: d.urgent === true,
    // Held for quiet hours: let through more than a minute after it was raised.
    heldUntil: d.notifyAfter && Date.parse(d.notifyAfter) - Date.parse(d.createdAt) > 60_000 ? d.notifyAfter : null,
    title,
    body,
    createdAt: d.createdAt,
    businessDate: date,
    read: d.readAt != null,
    opens: { figure, date },
    hasDetails: DETAIL_ALERT_TYPES.has(d.type) && (str(x.invoiceId) != null || str(x.refundId) != null),
  };
}

const RANGE_IN: Record<string, DefaultRange> = {
  TODAY: 'today',
  YESTERDAY: 'yesterday',
  LAST_7_DAYS: 'last_7_days',
  LAST_30_DAYS: 'last_30_days',
  THIS_MONTH: 'this_month',
};

export function toPreferences(d: MedvelPreferencesDto): UserPreferences {
  return {
    defaultBranchId: d.defaultBranchId ?? null,
    defaultRange: RANGE_IN[d.defaultDateRange] ?? 'today',
    dailySummaryEnabled: d.dailySummaryEnabled,
    dailySummaryTime: d.dailySummaryTime,
    occupancyAbovePercent: d.occupancyAbovePercent,
    // Older servers have one limit for all three.
    discountAbove: maybeRupees(d.discountAbovePaise !== undefined ? d.discountAbovePaise : d.largeTransactionAbovePaise),
    refundAbove: maybeRupees(d.refundAbovePaise !== undefined ? d.refundAbovePaise : d.largeTransactionAbovePaise),
    cancellationAbove: maybeRupees(d.cancellationAbovePaise !== undefined ? d.cancellationAbovePaise : d.largeTransactionAbovePaise),
    collectionsBelowTargetPercent: d.collectionsBelowDailyTargetPercent,
    targetReachedEnabled: d.targetReachedEnabled === true,
    urgentAlerts: (d.urgentAlerts ?? []).filter((k): k is BuiltInAlert => (BUILT_IN as readonly string[]).includes(k)),
    showAmountsOnLockScreen: d.showAmountsOnLockScreen,
    quietHoursStart: d.quietHoursStart,
    quietHoursEnd: d.quietHoursEnd,
    quietHoursAllowUrgent: d.quietHoursAllowUrgent !== false,
  };
}

/** Only the fields being changed, in Medvel's names and units. */
export function fromPreferencesPatch(p: Partial<UserPreferences>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (p.defaultBranchId !== undefined) out.defaultBranchId = p.defaultBranchId;
  if (p.defaultRange !== undefined) out.defaultDateRange = p.defaultRange.toUpperCase();
  if (p.dailySummaryEnabled !== undefined) out.dailySummaryEnabled = p.dailySummaryEnabled;
  if (p.dailySummaryTime !== undefined) out.dailySummaryTime = p.dailySummaryTime;
  if (p.occupancyAbovePercent !== undefined) out.occupancyAbovePercent = p.occupancyAbovePercent;
  if (p.discountAbove !== undefined) out.discountAbovePaise = toPaise(p.discountAbove);
  if (p.refundAbove !== undefined) out.refundAbovePaise = toPaise(p.refundAbove);
  if (p.cancellationAbove !== undefined) out.cancellationAbovePaise = toPaise(p.cancellationAbove);
  if (p.collectionsBelowTargetPercent !== undefined) out.collectionsBelowDailyTargetPercent = p.collectionsBelowTargetPercent;
  if (p.targetReachedEnabled !== undefined) out.targetReachedEnabled = p.targetReachedEnabled;
  if (p.urgentAlerts !== undefined) out.urgentAlerts = p.urgentAlerts;
  if (p.quietHoursAllowUrgent !== undefined) out.quietHoursAllowUrgent = p.quietHoursAllowUrgent;
  if (p.showAmountsOnLockScreen !== undefined) out.showAmountsOnLockScreen = p.showAmountsOnLockScreen;
  if (p.quietHoursStart !== undefined) out.quietHoursStart = p.quietHoursStart;
  if (p.quietHoursEnd !== undefined) out.quietHoursEnd = p.quietHoursEnd;
  return out;
}

const BUILT_IN: readonly BuiltInAlert[] = ['occupancy', 'discount', 'refund', 'cancellation', 'collections', 'target'];
const maybeRupees = (v: number | null | undefined) => (v == null ? null : rupees(v));
const toPaise = (v: number | null) => (v == null ? null : Math.round(v * 100));

const RULE_KINDS: Record<string, AlertRuleKind> = {
  WARD_OCCUPANCY_ABOVE: 'ward_occupancy_above',
  OUTSTANDING_ABOVE: 'outstanding_above',
  BILL_ABOVE: 'bill_above',
  OPD_BELOW_USUAL: 'opd_below_usual',
  ER_CASES_PER_HOUR_ABOVE: 'er_cases_per_hour_above',
};

export function toAlertRule(d: MedvelAlertRuleDto): AlertRule | null {
  const kind = RULE_KINDS[d.kind];
  if (!kind) return null;
  return { id: d.id, kind, ward: d.ward ?? null, threshold: d.threshold, enabled: d.enabled, urgent: d.urgent };
}

export function toAlertRules(d: { rules?: MedvelAlertRuleDto[]; kinds?: string[]; wards?: string[] }): AlertRules {
  return {
    rules: (d.rules ?? []).map(toAlertRule).filter((r): r is AlertRule => r !== null),
    kinds: (d.kinds ?? []).map((k) => RULE_KINDS[k]).filter((k): k is AlertRuleKind => !!k),
    wards: d.wards ?? [],
  };
}

export const ruleKindOut = (k: AlertRuleKind) => k.toUpperCase();
/** Medvel keeps rule limits as whole numbers: percent, count, or rupees for money. */
export const ruleThresholdOut = (_k: AlertRuleKind, v: number) => Math.round(v);

export function toTargets(d: MedvelTargetsDto): Targets {
  return {
    date: d.date,
    available: d.available === true,
    reason: d.available ? null : (d.reason ?? 'No target is set.'),
    scopeLabel: d.scopeLabel ?? null,
    upTo: d.upTo?.time ?? null,
    rows: (d.rows ?? [])
      .filter((r): r is typeof r & { key: Targets['rows'][number]['key'] } => r.key === 'billed_today' || r.key === 'collected_today' || r.key === 'billed_month')
      .map((r) => ({ key: r.key, figure: r.figure, period: r.period, actual: rupees(r.actualPaise), target: rupees(r.targetPaise), expectedShare: r.expectedShare })),
  };
}

export function toBillsBehind(d: MedvelBillsDto): BillsBehind {
  return {
    figure: d.metric,
    part: d.part ?? null,
    from: d.from,
    to: d.to,
    upTo: d.upTo?.time ?? null,
    total: rupees(d.totalPaise),
    onBills: rupees(d.billsPaise),
    other: rupees(d.otherPaise),
    count: d.count,
    bills: d.bills.map((b) => ({ id: b.invoiceId, billNumber: b.billNumber, uhid: b.uhid, cancelled: b.cancelled, billDate: b.billDate, amount: rupees(b.amountPaise) })),
  };
}

type StaffDto = {
  updatedAt: string;
  total: number;
  doctors?: number;
  departments: { id: string | null; name: string; branchName: string | null; doctors?: number; staff: { id: string; code: string | null; name: string; designation: string | null; type: string | null; doctor?: boolean }[] }[];
};

/** Staff by department; older APIs without doctors still map (nobody marked as a doctor). */
export function toStaffDirectory(d: StaffDto): StaffDirectory {
  const departments = (d.departments ?? []).map((g) => {
    const staff = (g.staff ?? []).map((p) => ({ id: p.id, code: p.code ?? '', name: p.name, designation: p.designation ?? null, type: p.type ?? null, doctor: p.doctor === true }));
    return { id: g.id, name: g.name, branchName: g.branchName ?? null, doctors: staff.filter((p) => p.doctor).length, staff };
  });
  const listed = departments.reduce((n, g) => n + g.staff.length, 0);
  return { updatedAt: d.updatedAt, total: listed, doctors: departments.reduce((n, g) => n + g.doctors, 0), departments };
}

// ── Phase 2 screens (API: /management/insights/theatre, diagnostics, pharmacy,
// referrals, dues-ageing, targets/month). Money arrives in paise and leaves in
// rupees; a null stays null (no access, or nothing to compare with).

const paiseToRupees = (v: unknown) => { const n = num(v); return n == null ? null : n / 100; };
type Pair = { value?: unknown; compareValue?: unknown } | null | undefined;
const pair = (p: Pair, isMoney = false) => ({ value: isMoney ? paiseToRupees(p?.value) : num(p?.value), compare: isMoney ? paiseToRupees(p?.compareValue) : num(p?.compareValue) });

interface MedvelServicesHeaderDto {
  from: string; to: string; compareFrom?: string | null; compareTo?: string | null;
  upTo?: { time?: string } | null; refreshedAt?: string | null; money?: boolean; finance?: boolean;
}
const header = (d: MedvelServicesHeaderDto) => ({
  from: d.from, to: d.to, compareFrom: d.compareFrom ?? null, compareTo: d.compareTo ?? null,
  upTo: d.upTo?.time ?? null, refreshedAt: d.refreshedAt ?? null, money: d.money !== false,
  finance: d.money !== false && d.finance !== false,
});

export interface MedvelTheatreDto extends MedvelServicesHeaderDto {
  scheduled: Pair; done: Pair; cancelled: Pair;
  cancelReasons?: { reason: string; count: number }[];
  cancellations?: { bookingNumber: string; surgeryAt: string; theatre: string; reason: string | null }[];
  utilisation?: { theatre: string; bookedMinutes: number; availableMinutes: number; percent: number | null }[] | null;
  utilisationNote?: string | null;
  revenuePaise?: number | null; compareRevenuePaise?: number | null;
}
export const toTheatreReport = (d: MedvelTheatreDto): TheatreReport => ({
  ...header(d),
  scheduled: pair(d.scheduled), done: pair(d.done), cancelled: pair(d.cancelled),
  cancelReasons: d.cancelReasons ?? [],
  cancellations: (d.cancellations ?? []).map((c) => ({ bookingNumber: c.bookingNumber, surgeryAt: c.surgeryAt, theatre: c.theatre, reason: c.reason ?? null })),
  utilisation: d.utilisation ?? null,
  utilisationNote: d.utilisationNote ?? null,
  revenue: { value: paiseToRupees(d.revenuePaise), compare: paiseToRupees(d.compareRevenuePaise) },
});

interface MedvelDiagnosticsPartDto {
  tests: Pair; orders?: number; reported?: number; pending?: number;
  medianTurnaroundMinutes?: number | null; averageTurnaroundMinutes?: number | null; compareMedianTurnaroundMinutes?: number | null;
  withinStandardPercent?: number | null; ordersWithStandard?: number;
  revenuePaise?: number | null; compareRevenuePaise?: number | null;
}
export interface MedvelDiagnosticsDto extends MedvelServicesHeaderDto { lab: MedvelDiagnosticsPartDto; radiology: MedvelDiagnosticsPartDto }
const toDiagnosticsPart = (p: MedvelDiagnosticsPartDto): DiagnosticsPart => ({
  tests: pair(p.tests), orders: num(p.orders) ?? 0, reported: num(p.reported) ?? 0, pending: num(p.pending) ?? 0,
  medianMinutes: num(p.medianTurnaroundMinutes), averageMinutes: num(p.averageTurnaroundMinutes), compareMedianMinutes: num(p.compareMedianTurnaroundMinutes),
  withinStandardPercent: num(p.withinStandardPercent), ordersWithStandard: num(p.ordersWithStandard) ?? 0,
  revenue: { value: paiseToRupees(p.revenuePaise), compare: paiseToRupees(p.compareRevenuePaise) },
});
export const toDiagnosticsReport = (d: MedvelDiagnosticsDto): DiagnosticsReport => ({ ...header(d), lab: toDiagnosticsPart(d.lab), radiology: toDiagnosticsPart(d.radiology) });

export interface MedvelPharmacyDto extends MedvelServicesHeaderDto {
  sales: { opPaise: number | null; ipPaise: number | null; returnsPaise: number | null; netPaise: number | null; marginPaise: number | null; marginPercent: number | null; compareNetPaise: number | null; compareMarginPaise: number | null; bills: number; compareBills: number | null };
  purchasePaise: number | null; comparePurchasePaise: number | null;
  stock: { valuePaise: number | null; valueComplete: boolean; nearExpiryDays: number; nearExpiryBatches: number; expiredBatches: number; outOfStockItems: number; lowStockItems: number };
  nearExpiry?: { item: string; batch: string; expiry: string; quantity: number }[];
  outOfStock?: string[];
}
export const toPharmacyReport = (d: MedvelPharmacyDto): PharmacyReport => ({
  ...header(d),
  sales: {
    op: paiseToRupees(d.sales.opPaise), ip: paiseToRupees(d.sales.ipPaise), returns: paiseToRupees(d.sales.returnsPaise),
    net: { value: paiseToRupees(d.sales.netPaise), compare: paiseToRupees(d.sales.compareNetPaise) },
    margin: { value: paiseToRupees(d.sales.marginPaise), compare: paiseToRupees(d.sales.compareMarginPaise) },
    marginPercent: num(d.sales.marginPercent),
    bills: { value: num(d.sales.bills), compare: num(d.sales.compareBills) },
  },
  purchase: { value: paiseToRupees(d.purchasePaise), compare: paiseToRupees(d.comparePurchasePaise) },
  stock: { ...d.stock, value: paiseToRupees(d.stock.valuePaise) },
  nearExpiry: d.nearExpiry ?? [],
  outOfStock: d.outOfStock ?? [],
});

export interface MedvelReferralsDto extends MedvelServicesHeaderDto {
  visits: Pair;
  /** share: percent of the visits, e.g. 60.2. */
  sources?: { key: string; label: string; value: number; compareValue: number | null; share: number | null }[];
  referringDoctors?: { name: string; source: string; visits: number }[];
}
export const toReferralsReport = (d: MedvelReferralsDto): ReferralsReport => ({
  ...header(d),
  visits: pair(d.visits),
  // The API sends each share as a percent (60.2); the app works in fractions (0.602).
  sources: (d.sources ?? []).map((s) => { const pct = num(s.share); return { key: s.key, label: s.label, value: s.value, compare: num(s.compareValue), share: pct == null ? null : pct / 100 }; }),
  referringDoctors: d.referringDoctors ?? [],
});

interface MedvelFeedbackSummaryDto { responses?: number; average?: number | null; satisfiedPercent?: number | null; nps?: number | null }
export interface MedvelFeedbackDto extends MedvelServicesHeaderDto {
  responses: Pair; closedVisits?: number; responseRatePercent?: number | null;
  averageRating: Pair; satisfiedPercent: Pair;
  nps: Pair & { answered?: number; promoters?: number; passives?: number; detractors?: number };
  ratings?: { stars: number; count: number; share: number | null }[];
  aspects?: { key: string; label: string; average: number | null; responses: number }[];
  visitTypes?: (MedvelFeedbackSummaryDto & { key: 'OPD' | 'IPD'; label: string })[];
  departments?: (MedvelFeedbackSummaryDto & { id: string | null; name: string })[];
  doctors?: (MedvelFeedbackSummaryDto & { id: string; name: string; department?: string | null })[];
  comments?: { givenAt: string; rating: number; visitType: 'OPD' | 'IPD'; department?: string | null; comment: string }[];
}
const feedbackSummary = (s: MedvelFeedbackSummaryDto) => ({ responses: num(s.responses) ?? 0, average: num(s.average), satisfiedPercent: num(s.satisfiedPercent), nps: num(s.nps) });
export const toFeedbackReport = (d: MedvelFeedbackDto): FeedbackReport => ({
  ...header(d),
  responses: pair(d.responses),
  closedVisits: num(d.closedVisits) ?? 0,
  responseRatePercent: num(d.responseRatePercent),
  averageRating: pair(d.averageRating),
  satisfiedPercent: pair(d.satisfiedPercent),
  nps: { ...pair(d.nps), answered: num(d.nps?.answered) ?? 0, promoters: num(d.nps?.promoters) ?? 0, passives: num(d.nps?.passives) ?? 0, detractors: num(d.nps?.detractors) ?? 0 },
  ratings: d.ratings ?? [],
  aspects: d.aspects ?? [],
  visitTypes: (d.visitTypes ?? []).map((v) => ({ key: v.key, label: v.label, ...feedbackSummary(v) })),
  departments: (d.departments ?? []).map((v) => ({ id: v.id ?? null, name: v.name, ...feedbackSummary(v) })),
  doctors: (d.doctors ?? []).map((v) => ({ id: v.id, name: v.name, department: v.department ?? null, ...feedbackSummary(v) })),
  comments: (d.comments ?? []).map((c) => ({ givenAt: c.givenAt, rating: c.rating, visitType: c.visitType, department: c.department ?? null, comment: c.comment })),
});

interface MedvelAgeingRowDto { totalPaise: number; bills: number; buckets: { key: string; label: string; amountPaise: number; bills: number }[] }
export interface MedvelAgeingDto {
  date: string; refreshedAt?: string | null;
  buckets: { key: string; label: string; min: number; max: number | null }[];
  total: MedvelAgeingRowDto;
  categories?: (MedvelAgeingRowDto & { key: string; label: string })[];
  payers?: (MedvelAgeingRowDto & { category: string; categoryLabel: string; payer: string })[];
}
const ageingRow = (r: MedvelAgeingRowDto): AgeingRow => ({ total: r.totalPaise / 100, bills: r.bills, buckets: r.buckets.map((b) => ({ key: b.key, label: b.label, amount: b.amountPaise / 100, bills: b.bills })) });
export const toAgeingReport = (d: MedvelAgeingDto): AgeingReport => ({
  date: d.date, refreshedAt: d.refreshedAt ?? null, buckets: d.buckets, total: ageingRow(d.total),
  categories: (d.categories ?? []).map((c) => ({ key: c.key, label: c.label, ...ageingRow(c) })),
  payers: (d.payers ?? []).map((p) => ({ category: p.category, categoryLabel: p.categoryLabel, payer: p.payer, ...ageingRow(p) })),
});

interface MedvelTargetLineDto { label: string; targetPaise: number; actualPaise: number; share: number | null }
export interface MedvelMonthTargetsDto {
  month: string; from: string; to: string; current: boolean; daysInMonth: number; daysElapsed: number; expectedShare: number;
  upTo?: { time?: string } | null; refreshedAt?: string | null; available: boolean; reason?: string | null;
  overall: MedvelTargetLineDto | null; actualPaise: number; departments?: (MedvelTargetLineDto & { departmentId: string })[];
  branches?: (MedvelTargetLineDto & { branchId: string })[];
  volumes?: MedvelVolumeTargetsDto[];
}
interface MedvelCountLineDto { label: string; target: number; actual: number; share: number | null }
interface MedvelVolumeTargetsDto {
  metric: string; label: string; overall: MedvelCountLineDto | null;
  branches?: (MedvelCountLineDto & { branchId: string })[]; departments?: (MedvelCountLineDto & { departmentId: string })[];
}
const countLine = (t: MedvelCountLineDto): TargetLine => ({ label: t.label, target: t.target, actual: t.actual, share: num(t.share) });
const targetLine = (t: MedvelTargetLineDto): TargetLine => ({ label: t.label, target: t.targetPaise / 100, actual: t.actualPaise / 100, share: num(t.share) });
export const toMonthTargets = (d: MedvelMonthTargetsDto): MonthTargets => ({
  month: d.month, from: d.from, to: d.to, current: d.current, daysInMonth: d.daysInMonth, daysElapsed: d.daysElapsed, expectedShare: d.expectedShare,
  upTo: d.upTo?.time ?? null, refreshedAt: d.refreshedAt ?? null, available: d.available, reason: d.reason ?? null,
  overall: d.overall ? targetLine(d.overall) : null, actual: d.actualPaise / 100,
  branches: (d.branches ?? []).map((x) => ({ branchId: x.branchId, ...targetLine(x) })),
  departments: (d.departments ?? []).map((x) => ({ departmentId: x.departmentId, ...targetLine(x) })),
  // Volumes are counts: no paise conversion.
  volumes: (d.volumes ?? []).map((v) => ({
    metric: v.metric,
    label: v.label,
    overall: v.overall ? countLine(v.overall) : null,
    branches: (v.branches ?? []).map((x) => ({ branchId: x.branchId, ...countLine(x) })),
    departments: (v.departments ?? []).map((x) => ({ departmentId: x.departmentId, ...countLine(x) })),
  })),
});
