import type { MonthTargets, TargetLine } from '@/backend/types';
import { formatCount, formatInr } from '@/lib/format';

export type TargetUnit = 'money' | 'count';

/** How an amount of this kind reads: ₹1.2 L, or 1,250. */
export const formatTarget = (value: number, unit: TargetUnit = 'money') => (unit === 'money' ? formatInr(value) : formatCount(Math.round(value)));

/** Words for how a target line is doing against an even pace through the month (MA-REV-06). */
export function paceWords(line: TargetLine, d: Pick<MonthTargets, 'current' | 'expectedShare'>, unit: TargetUnit = 'money'): string {
  const fmt = (n: number) => formatTarget(n, unit);
  if (line.share == null) return 'No target';
  if (line.share >= 1) return 'Target reached';
  if (!d.current) return `Missed by ${fmt(line.target - line.actual)}`;
  const expected = unit === 'count' ? Math.round(line.target * d.expectedShare) : line.target * d.expectedShare;
  if (unit === 'count' && line.actual === expected) return 'On pace';
  return line.actual >= expected ? `Ahead of pace by ${fmt(line.actual - expected)}` : `Behind pace by ${fmt(expected - line.actual)}`;
}

/** On track: reached, or at least where an even pace would be. */
export const onPace = (line: TargetLine, d: Pick<MonthTargets, 'expectedShare'>) => line.share != null && (line.share >= 1 || line.share >= d.expectedShare);
