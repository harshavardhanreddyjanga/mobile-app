import type Ionicons from '@expo/vector-icons/Ionicons';

type IconName = React.ComponentProps<typeof Ionicons>['name'];

const ALERT_ICON: Record<string, IconName> = {
  HIGH_BED_OCCUPANCY: 'bed-outline',
  LARGE_DISCOUNT: 'pricetag-outline',
  LARGE_REFUND: 'arrow-undo-outline',
  LARGE_BILL_CANCELLATION: 'close-circle-outline',
  COLLECTIONS_BELOW_TARGET: 'trending-down-outline',
  DAILY_SUMMARY: 'document-text-outline',
  TARGET_REACHED: 'flag-outline',
  WARD_OCCUPANCY_HIGH: 'bed-outline',
  OUTSTANDING_HIGH: 'time-outline',
  LARGE_BILL: 'receipt-outline',
  OPD_BELOW_USUAL: 'medkit-outline',
  ER_BUSY: 'pulse-outline',
};

export const alertIcon = (type: string): IconName => ALERT_ICON[type] ?? 'alert-circle-outline';
