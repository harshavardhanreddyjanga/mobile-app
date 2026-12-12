/**
 * The contract between the app and a hospital-system backend.
 *
 * Screens and providers only use these types. Each hospital system (Medvel
 * first) supplies an adapter in src/backend/<name>/ that maps its own API onto
 * them, so the app can be pointed at another vendor's API by adding an
 * adapter rather than changing screens. The backend is always the authority
 * on sign-in and permissions; the app only reflects what it says.
 */

export type MobilePlatform = 'android' | 'ios';

/** Who this installation is, sent at sign-in and refresh. */
export interface DeviceIdentity {
  /** Random, stable per installation; not secret, never a hardware ID. */
  deviceId: string;
  deviceName: string;
  platform: MobilePlatform;
  /** x.y.z */
  appVersion: string;
}

export interface Credentials {
  /** Hospital / tenant code. */
  organization: string;
  login: string;
  password: string;
}

export interface AppUser {
  id: string;
  name: string;
  /** Backend role id, e.g. MANAGEMENT_LEVEL_1. */
  role: string;
  roleLabel: string;
  branchName: string | null;
  departmentName: string | null;
}

export interface Organization {
  id: string;
  name: string;
  code: string;
}

/** Result of a successful sign-in or refresh. */
export interface SessionGrant {
  accessToken: string;
  /** Epoch ms. */
  accessExpiresAt: number;
  refreshToken: string;
  user: AppUser;
  organization: Organization;
}

export interface DeviceSession {
  id: string;
  deviceId: string;
  name: string | null;
  platform: string | null;
  appVersion: string | null;
  signedInAt: string;
  lastActiveAt: string;
  expiresAt: string;
}

export interface DirectoryUser {
  id: string;
  name: string;
  roleLabel: string;
  login: string | null;
}

/** One-time authenticator setup material. Shown once; never stored or logged. */
export interface AuthenticatorEnrollment {
  secret: string;
  otpauthUri: string;
  /** Adapter-private state needed to confirm the setup (kept in memory only). */
  handle: unknown;
}

// ---------- Management figures (MA-HOME, MA-REV, MA-DUE, MA-VOL, MA-BED) ----------
// Money is in the currency's main unit (rupees); adapters convert from their own units.

export type FigureKey =
  | 'billed'
  | 'collected'
  | 'outstanding'
  | 'opd'
  | 'registrations'
  | 'admissions'
  | 'discharges'
  | 'er'
  | 'surgeries'
  | 'appointments'
  | 'walkins'
  | 'inpatients'
  | 'occupancy'
  | 'conversion'
  | 'averageStay';
export type FigureUnit = 'money' | 'count' | 'percent' | 'days';
export type PeriodType = 'day' | 'week' | 'month' | 'quarter' | 'year';
/** previous = the period before; last_week = the same weekdays a week earlier. */
export type CompareMode = 'previous' | 'last_week' | 'last_year';
export type Granularity = 'hour' | 'day' | 'week' | 'month';

export interface FigureScope {
  /** null/undefined = the backend's default for this user (all branches they may see). */
  branchId?: string | null;
  departmentId?: string | null;
  doctorId?: string | null;
}

export interface FigureQuery extends FigureScope {
  figure: FigureKey;
  /** A whole period (with offset: 0 = current, -1 = the one before) … */
  period?: PeriodType;
  offset?: number;
  /** … or custom dates (YYYY-MM-DD, inclusive). */
  from?: string;
  to?: string;
  compare: CompareMode;
  groupBy?: 'department' | 'doctor';
  /** Chart buckets; default chosen by the backend from the period. */
  granularity?: Granularity;
}

export interface KeyedValue {
  key: string;
  value: number | null;
  compareValue: number | null;
}

export interface GroupValue extends KeyedValue {
  label: string;
  departmentId: string | null;
  departmentName: string | null;
}

/** Where collected money came from: period + earlier dues + advances − refunds = collected. */
export interface CollectionSources {
  period: number;
  earlier_1_7: number;
  earlier_8_30: number;
  earlier_over_30: number;
  advance_received: number;
  refund_paid: number;
}

export interface Figure {
  figure: FigureKey;
  unit: FigureUnit;
  kind: 'flow' | 'ratio' | 'average' | 'end' | 'occupancy';
  from: string;
  /** Last day that has happened (capped at today). */
  to: string;
  /** Whole period end (may be in the future). */
  periodTo: string;
  compareFrom: string | null;
  compareTo: string | null;
  /** When the period includes today: figures (and the comparison's last day) run up to this time, "HH:MM". */
  upTo: string | null;
  refreshedAt: string | null;
  total: number | null;
  compareTotal: number | null;
  /** Why this figure is not available for the filter, if it is not. */
  unavailable: string | null;
  granularity: Granularity;
  series: { key: string; value: number | null }[];
  compareSeries: { key: string; value: number | null }[];
  breakdown: KeyedValue[];
  groups: GroupValue[] | null;
  sources: CollectionSources | null;
  compareSources: CollectionSources | null;
  /** Billed only (detail screen): gross − discounts − cancelled = billed. Refunds are shown apart: they reduce Collected. */
  parts: RevenueParts | null;
  compareParts: RevenueParts | null;
  /** Collected only (detail screen): by who took the money, and by shift. Each adds up to Collected. */
  counters: (KeyedValue & { label: string })[] | null;
  shifts: KeyedValue[] | null;
}

export interface RevenueParts {
  gross: number;
  discounts: number;
  cancelled: number;
  refunds: number;
}

export type BillPart = keyof RevenueParts;

/** One ward over a period (MA-BED-02/03). Money in rupees. */
export interface WardFigures {
  ward: string;
  bedDays: number;
  /** null when the user may not see revenue (Management Level 2). */
  ipNet: number | null;
  /** Average revenue per occupied bed-day; null with no bed-days. */
  arpob: number | null;
  discharges: number;
  averageStay: number | null;
}

export interface WardsReport {
  from: string;
  to: string;
  refreshedAt: string | null;
  totals: WardFigures;
  wards: WardFigures[];
}

/** A patient admitted now: advance held against the bill so far (MA-DUE-03). UHID only. */
export interface InpatientAdvance {
  id: string;
  admissionNumber: string | null;
  uhid: string;
  departmentName: string | null;
  ward: string | null;
  admittedOn: string | null;
  advanceHeld: number;
  runningBill: number;
  shortfall: number;
  billAboveAdvance: boolean;
}

export interface InpatientAdvances {
  asOf: string;
  totals: { inpatients: number; advanceHeld: number; runningBill: number; aboveAdvance: number; shortfall: number };
  rows: InpatientAdvance[];
}

export interface ManagementOverviewSummary {
  summary: string;
  generatedAt: string;
  from: string;
  to: string;
  periodTo: string;
  compareFrom: string | null;
  compareTo: string | null;
}

/** One person on the Staff screen. No phone, ID, bank or pay details. */
export interface StaffMember {
  id: string;
  code: string;
  name: string;
  designation: string | null;
  type: string | null;
  /** A doctor (User Master role, or an employee whose type or designation says so). */
  doctor: boolean;
}

export interface StaffDepartment {
  /** null for employees with no department. */
  id: string | null;
  name: string;
  branchName: string | null;
  /** How many of `staff` are doctors. */
  doctors: number;
  staff: StaffMember[];
}

export interface StaffDirectory {
  updatedAt: string;
  /** Everyone listed, doctors included. */
  total: number;
  doctors: number;
  departments: StaffDepartment[];
}

export interface HomeTile {
  figure: FigureKey;
  unit: FigureUnit;
  value: number | null;
  compareValue: number | null;
  unavailable: string | null;
  breakdown: { key: string; value: number | null }[];
  sources: CollectionSources | null;
}

/** Today so far, each figure against the same weekday last week up to the same time. */
export interface HomeFigures {
  date: string;
  compareDate: string | null;
  upTo: string | null;
  refreshedAt: string | null;
  tiles: HomeTile[];
}

export interface BedCounts {
  inService: number;
  occupied: number;
  vacant: number;
  cleaning: number;
  blocked: number;
  occupancy: number | null;
}

export interface BedsNow {
  date: string | null;
  refreshedAt: string | null;
  unavailable: string | null;
  totals: BedCounts | null;
  wards: (BedCounts & { ward: string })[];
}

/** One outstanding bill: bill number and UHID only, never a patient name (NFR-06). */
export interface OpenDue {
  id: string;
  billNumber: string;
  uhid: string;
  payerCategory: string;
  payer: string;
  billDate: string;
  ageDays: number;
  /** The part due for the chosen department or doctor (the whole bill when unfiltered). */
  amount: number;
  billAmount: number;
}

export interface FilterOptions {
  departments: { id: string; name: string; branchId: string | null }[];
  doctors: { id: string; name: string; departmentId: string | null }[];
  /** May see money for one doctor (doctor-wise finance access). The API enforces it. */
  doctorFinance: boolean;
}

export interface BranchAccess {
  branches: { id: string; name: string }[];
  /** The user may see all branches combined. */
  canViewAll: boolean;
}

export interface AppAlert {
  id: string;
  type: string;
  kind: 'alert' | 'summary' | 'target';
  /** Marked Urgent by the user: may come through quiet hours. */
  urgent: boolean;
  /** When delivery was held for quiet hours, the time it was let through (ISO); else null. */
  heldUntil: string | null;
  title: string;
  body: string;
  createdAt: string;
  businessDate: string;
  read: boolean;
  /** The figure behind it, opened on tap. */
  opens: { figure: FigureKey; date: string };
}

export type DefaultRange = 'today' | 'yesterday' | 'last_7_days' | 'last_30_days' | 'this_month';

/** Per-user settings kept by the backend (MA-SET-01, MA-ALR-01..05). null threshold = alert off. */
export interface UserPreferences {
  defaultBranchId: string | null;
  defaultRange: DefaultRange;
  dailySummaryEnabled: boolean;
  /** "HH:MM" in the hospital's time zone. */
  dailySummaryTime: string;
  occupancyAbovePercent: number | null;
  /** Rupees. */
  discountAbove: number | null;
  refundAbove: number | null;
  cancellationAbove: number | null;
  collectionsBelowTargetPercent: number | null;
  /** Tell me when billing or collections reach the day's target. */
  targetReachedEnabled: boolean;
  /** Built-in alerts marked Urgent. */
  urgentAlerts: BuiltInAlert[];
  showAmountsOnLockScreen: boolean;
  quietHoursStart: string | null;
  quietHoursEnd: string | null;
  /** Urgent alerts come through quiet hours. */
  quietHoursAllowUrgent: boolean;
}

export type BuiltInAlert = 'occupancy' | 'discount' | 'refund' | 'cancellation' | 'collections' | 'target';

/** Alerts a user can add ("Add an alert"). */
export type AlertRuleKind = 'ward_occupancy_above' | 'outstanding_above' | 'bill_above' | 'opd_below_usual' | 'er_cases_per_hour_above';

export interface AlertRule {
  id: string;
  kind: AlertRuleKind;
  /** For ward occupancy. */
  ward: string | null;
  /** Percent, rupees or a count, by kind. */
  threshold: number;
  enabled: boolean;
  urgent: boolean;
}

export interface AlertRules {
  rules: AlertRule[];
  /** Kinds this user may add. */
  kinds: AlertRuleKind[];
  /** Wards to choose from for ward alerts. */
  wards: string[];
}

export interface TargetRow {
  key: 'billed_today' | 'collected_today' | 'billed_month';
  figure: 'billed' | 'collected';
  period: 'day' | 'month';
  actual: number;
  target: number;
  /** Where a usual day (or month) is by now, 0–1; null when there is no history. */
  expectedShare: number | null;
}

/** Billing and collections against the revenue target. */
export interface Targets {
  date: string;
  available: boolean;
  /** Why there is nothing to show, when not available. */
  reason: string | null;
  scopeLabel: string | null;
  upTo: string | null;
  rows: TargetRow[];
}

/** One bill behind a figure: bill number and UHID only (NFR-06). */
export interface BillLine {
  id: string;
  billNumber: string;
  uhid: string;
  cancelled: boolean;
  billDate: string;
  /** Its part of the figure, in rupees. */
  amount: number;
}

export interface BillsBehind {
  figure: 'billed' | 'collected';
  part: BillPart | null;
  from: string;
  to: string;
  upTo: string | null;
  total: number;
  /** What all bills add up to, and the rest (advances and refunds not on a bill). */
  onBills: number;
  other: number;
  count: number;
  bills: BillLine[];
}

export interface BillsQuery extends FigureScope {
  figure: 'billed' | 'collected';
  period?: PeriodType;
  offset?: number;
  from?: string;
  to?: string;
  sort: 'amount' | 'date';
  limit: number;
  /** Billed only: the bills behind one line of the revenue breakdown. */
  part?: BillPart;
}

/** Settings the hospital controls. null = the backend has no such setting. */
export interface SecurityPolicy {
  blockScreenshots: boolean | null;
}

/** Normalised reasons a sign-in or session step fails, whatever the backend. */
export type AuthErrorCode =
  | 'invalid_credentials'
  | 'account_inactive'
  | 'mfa_required'
  | 'mfa_invalid'
  | 'mfa_setup_required'
  | 'mfa_setup_expired'
  | 'mfa_already_enabled'
  | 'no_app_access'
  | 'session_ended'
  | 'unsupported_app_version';

export class AuthError extends Error {
  constructor(
    public readonly code: AuthErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'AuthError';
  }
}

export interface BackendCapabilities {
  /** Authenticated users can list and sign out their own devices. */
  deviceList: boolean;
  /** Some users can list and sign out other users' devices. */
  adminDeviceManagement: boolean;
  /** Those users can also reset another user's authenticator (lost phone recovery). */
  adminAuthenticatorReset: boolean;
  /** The app can set up an authenticator for a user who has none. */
  authenticatorEnrollment: boolean;
  /** The backend has a per-hospital screenshot setting. */
  screenshotPolicy: boolean;
  /** Alerts inbox and per-user alert settings. */
  alerts: boolean;
  /** The backend sends alerts to this phone's lock screen (it registers a push token). */
  pushAlerts: boolean;
}

export interface Backend {
  id: string;
  /** Product name shown in messages, e.g. "Medvel". */
  displayName: string;
  capabilities: BackendCapabilities;
  /** How the organization code is labelled on the sign-in form. */
  organizationLabel: string;

  signIn(credentials: Credentials, device: DeviceIdentity, oneTimeCode?: string): Promise<SessionGrant>;
  refresh(refreshToken: string, device: DeviceIdentity): Promise<SessionGrant>;
  /** Revokes the session server-side. Must work even if the access token has expired. */
  signOut(refreshToken: string): Promise<void>;

  /**
   * Starts authenticator setup for a user who has none. `assertAccess` runs
   * as soon as the user is known, before anything is created on the server.
   */
  beginAuthenticatorEnrollment(
    credentials: Credentials,
    assertAccess: (user: AppUser) => void,
  ): Promise<AuthenticatorEnrollment>;
  confirmAuthenticatorEnrollment(enrollment: AuthenticatorEnrollment, code: string): Promise<void>;

  /** Whether this user may use the management app at all (UX gate; the API still authorizes every call). */
  hasAppAccess(user: AppUser): boolean;
  /** Whether to offer other users' devices (the API still authorizes every call). */
  canManageOtherUsersDevices(user: AppUser): boolean;
  /**
   * Figures this user must not see (e.g. money for department-level users).
   * The app drops them before showing or caching anything. This is a display
   * rule: when the API itself withholds a figure, it simply leaves it out.
   */
  hiddenFigures(user: AppUser): FigureKey[];

  listMyDevices(): Promise<DeviceSession[]>;
  revokeMyDevice(sessionId: string): Promise<void>;
  listUsers(): Promise<DirectoryUser[]>;
  listUserDevices(userId: string): Promise<DeviceSession[]>;
  revokeUserDevice(userId: string, sessionId: string): Promise<void>;
  /**
   * Removes a user's authenticator so they can set up a new one at their next
   * sign-in. Backends may also sign out all of that user's phones (Medvel does).
   */
  resetUserAuthenticator(userId: string): Promise<void>;

  getSecurityPolicy(): Promise<SecurityPolicy>;

  getBranchAccess(): Promise<BranchAccess>;
  getHomeFigures(branchId: string | null): Promise<HomeFigures>;
  getFigure(query: FigureQuery): Promise<Figure>;
  getManagementOverviewSummary(query: { period: PeriodType; offset: number; branchId: string | null }): Promise<ManagementOverviewSummary>;
  getBedsNow(branchId: string | null): Promise<BedsNow>;
  /** Active staff by department, within the user's access (Level 2: own department). */
  getStaff(branchId: string | null): Promise<StaffDirectory>;
  getOpenDues(query: FigureScope & { sort: 'amount' | 'age'; limit: number }): Promise<OpenDue[]>;
  getFilterOptions(branchId: string | null): Promise<FilterOptions>;

  getTargets(branchId: string | null): Promise<Targets>;
  /** Pull-to-refresh: ask the server to bring today's figures up to date now. Older servers: a no-op. */
  refreshNow(): Promise<void>;
  getBills(query: BillsQuery): Promise<BillsBehind>;
  /** Bed-days, IP revenue, ARPOB and average stay by ward. */
  getWards(query: FigureScope & ({ period: PeriodType; offset: number } | { from: string; to: string })): Promise<WardsReport>;
  /** Patients admitted now: advances held against their bills so far. */
  getInpatientAdvances(query: { branchId?: string | null; departmentId?: string | null; limit: number }): Promise<InpatientAdvances>;
  listAlerts(): Promise<AppAlert[]>;
  /** Tells the backend where to push this user's alerts. Only for the phone's own signed-in session. */
  registerPushDevice(input: { deviceId: string; platform: 'android' | 'ios'; token: string }): Promise<void>;
  listAlertRules(): Promise<AlertRules>;
  createAlertRule(rule: { kind: AlertRuleKind; ward: string | null; threshold: number; urgent: boolean }): Promise<AlertRule>;
  updateAlertRule(rule: Pick<AlertRule, 'id' | 'kind'>, patch: { threshold?: number; enabled?: boolean; urgent?: boolean }): Promise<AlertRule>;
  deleteAlertRule(id: string): Promise<void>;
  markAlertRead(id: string): Promise<void>;
  getPreferences(): Promise<UserPreferences>;
  updatePreferences(patch: Partial<UserPreferences>): Promise<UserPreferences>;
}
