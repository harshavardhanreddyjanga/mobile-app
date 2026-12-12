import type { FigureKey, FigureUnit } from '@/backend/types';

/**
 * How each figure is presented: titles, filters and breakdown labels. The
 * numbers always come from the backend; this file only names them.
 */
export interface FigureInfo {
  key: FigureKey;
  title: string;
  homeLabel: string;
  /** Short line under the value on home tiles. */
  homeSub: string;
  unit: FigureUnit;
  /** How the period total is formed, shown above it. */
  totalLabel: string;
  /** Which filters the backend supports for this figure. */
  department: boolean;
  doctor: boolean;
  /** "Doctor" or e.g. "Surgeon". */
  doctorLabel: string;
  breakdownTitle: string | null;
  /** Higher is better (false for dues): decides the tone of the change marker. */
  upIsGood: boolean;
  /** Money: hidden from users without finance access. */
  money: boolean;
  icon: string;
  tint: string;
  tintBg: string;
}

const f = (x: Omit<FigureInfo, 'doctorLabel' | 'upIsGood' | 'money'> & Partial<Pick<FigureInfo, 'doctorLabel' | 'upIsGood' | 'money'>>): FigureInfo => ({
  doctorLabel: 'Doctor',
  upIsGood: true,
  money: false,
  ...x,
});

export const FIGURES: Record<FigureKey, FigureInfo> = {
  billed: f({ key: 'billed', title: 'Billed revenue', homeLabel: 'Billed today', homeSub: '', unit: 'money', totalLabel: 'Total for the period', department: true, doctor: true, breakdownTitle: 'By service line', money: true, icon: 'cash-outline', tint: '#0f766e', tintBg: '#ccfbf1' }),
  collected: f({ key: 'collected', title: 'Collections', homeLabel: 'Collected', homeSub: '', unit: 'money', totalLabel: 'Total for the period', department: true, doctor: true, breakdownTitle: 'By pay mode', money: true, icon: 'checkmark-done-outline', tint: '#1d4ed8', tintBg: '#dbeafe' }),
  outstanding: f({ key: 'outstanding', title: 'Outstanding dues', homeLabel: 'Outstanding', homeSub: 'Change in a week', unit: 'money', totalLabel: 'At the end of the period', department: true, doctor: true, breakdownTitle: 'By payer', upIsGood: false, money: true, icon: 'time-outline', tint: '#b45309', tintBg: '#fef3c7' }),
  opd: f({ key: 'opd', title: 'OPD visits', homeLabel: 'OPD visits', homeSub: '', unit: 'count', totalLabel: 'Total for the period', department: true, doctor: true, breakdownTitle: 'New and follow-up', icon: 'medkit-outline', tint: '#0f766e', tintBg: '#ccfbf1' }),
  registrations: f({ key: 'registrations', title: 'New registrations', homeLabel: 'New registrations', homeSub: 'New patients registered', unit: 'count', totalLabel: 'Total for the period', department: true, doctor: false, breakdownTitle: null, icon: 'person-add-outline', tint: '#1d4ed8', tintBg: '#dbeafe' }),
  admissions: f({ key: 'admissions', title: 'Admissions', homeLabel: 'Admissions', homeSub: 'Patients admitted', unit: 'count', totalLabel: 'Total for the period', department: true, doctor: true, breakdownTitle: 'By ward', icon: 'log-in-outline', tint: '#6d28d9', tintBg: '#ede9fe' }),
  discharges: f({ key: 'discharges', title: 'Discharges', homeLabel: 'Discharges', homeSub: 'Patients sent home', unit: 'count', totalLabel: 'Total for the period', department: true, doctor: true, breakdownTitle: 'By ward', icon: 'log-out-outline', tint: '#0369a1', tintBg: '#e0f2fe' }),
  er: f({ key: 'er', title: 'ER cases', homeLabel: 'ER cases', homeSub: 'Emergency cases', unit: 'count', totalLabel: 'Total for the period', department: true, doctor: true, breakdownTitle: 'ER outcomes', icon: 'pulse-outline', tint: '#be123c', tintBg: '#ffe4e6' }),
  surgeries: f({ key: 'surgeries', title: 'Surgeries done', homeLabel: 'Surgeries', homeSub: 'Operations completed', unit: 'count', totalLabel: 'Total for the period', department: true, doctor: true, doctorLabel: 'Surgeon', breakdownTitle: null, icon: 'cut-outline', tint: '#b45309', tintBg: '#fef3c7' }),
  appointments: f({ key: 'appointments', title: 'Appointments', homeLabel: 'Appointments', homeSub: '', unit: 'count', totalLabel: 'Total for the period', department: true, doctor: true, breakdownTitle: 'By status', icon: 'calendar-outline', tint: '#0f766e', tintBg: '#ccfbf1' }),
  walkins: f({ key: 'walkins', title: 'Walk-ins', homeLabel: 'Walk-ins', homeSub: 'OPD visits without an appointment', unit: 'count', totalLabel: 'Total for the period', department: true, doctor: true, breakdownTitle: null, icon: 'walk-outline', tint: '#0f766e', tintBg: '#ccfbf1' }),
  inpatients: f({ key: 'inpatients', title: 'IPD patients', homeLabel: 'IPD patients', homeSub: '', unit: 'count', totalLabel: 'Average for the period', department: true, doctor: true, breakdownTitle: 'By ward', icon: 'bed-outline', tint: '#6d28d9', tintBg: '#ede9fe' }),
  occupancy: f({ key: 'occupancy', title: 'Bed occupancy', homeLabel: 'Bed occupancy', homeSub: '', unit: 'percent', totalLabel: 'Average for the period', department: false, doctor: false, breakdownTitle: 'Occupancy by ward', icon: 'bed-outline', tint: '#0f766e', tintBg: '#ccfbf1' }),
  conversion: f({ key: 'conversion', title: 'OPD to IP conversion', homeLabel: 'OPD → IP', homeSub: 'OPD patients admitted', unit: 'percent', totalLabel: 'For the period', department: true, doctor: false, breakdownTitle: null, icon: 'arrow-forward-outline', tint: '#be185d', tintBg: '#fce7f3' }),
  averageStay: f({ key: 'averageStay', title: 'Average length of stay', homeLabel: 'Average stay', homeSub: '', unit: 'days', totalLabel: 'For the period', department: true, doctor: true, breakdownTitle: null, icon: 'hourglass-outline', tint: '#0369a1', tintBg: '#e0f2fe' }),
};

/** Names for breakdown keys sent by the backend; unknown keys are tidied up. */
const KEY_LABELS: Record<string, string> = {
  // service lines
  IP: 'In-patient',
  OPD_CONSULTATION: 'OPD consultation',
  ER: 'ER',
  OT: 'OT',
  LAB: 'Lab',
  RADIOLOGY: 'Radiology',
  PHARMACY: 'Pharmacy',
  PACKAGES: 'Packages',
  // pay modes
  CASH: 'Cash',
  CARD: 'Card',
  UPI: 'UPI',
  INSURANCE: 'Insurance / TPA',
  CHEQUE: 'Cheque',
  OTHER: 'Other',
  // payers
  PATIENT: 'Patient',
  INSURANCE_TPA: 'Insurance / TPA',
  CORPORATE: 'Corporate',
  // OPD visit kind
  NEW: 'New',
  FOLLOW_UP: 'Follow-up',
  // ER outcomes
  WAITING: 'Waiting',
  IN_TREATMENT: 'In treatment',
  ADMITTED: 'Admitted',
  DISCHARGED: 'Discharged from ER',
  LEFT_WITHOUT_TREATMENT: 'Left without treatment',
  // appointments
  SCHEDULED: 'Booked, not yet seen',
  CHECKED_IN: 'Checked in',
  COMPLETED: 'Attended',
  CANCELLED: 'Cancelled',
  NO_SHOW: 'No-shows',
};

export function keyLabel(key: string): string {
  if (!key) return 'Not recorded';
  if (KEY_LABELS[key]) return KEY_LABELS[key];
  const words = key.replace(/_/g, ' ').trim();
  return /^[A-Z0-9 ]+$/.test(words) ? words.charAt(0) + words.slice(1).toLowerCase() : words;
}

/** Figures on the Patients section of home, after the OPD and IPD pair. */
export const SMALL_TILES: FigureKey[] = ['registrations', 'admissions', 'discharges', 'er', 'surgeries', 'conversion'];

/** Figures a user may open, given the ones hidden from them. */
export const visible = (key: FigureKey, hidden: readonly FigureKey[]) => !hidden.includes(key);

export function isFigureKey(v: unknown): v is FigureKey {
  return typeof v === 'string' && v in FIGURES;
}

/** A collection shift (Medvel MORNING/EVENING/NIGHT); "" when the payment had no shift. */
export function shiftLabel(key: string): string {
  const k = key.toUpperCase();
  if (k === 'MORNING') return 'Morning shift';
  if (k === 'EVENING') return 'Evening shift';
  if (k === 'NIGHT') return 'Night shift';
  if (!k) return 'Shift not recorded';
  return key.charAt(0).toUpperCase() + key.slice(1).toLowerCase() + ' shift';
}
