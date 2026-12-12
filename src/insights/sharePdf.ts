import { File } from 'expo-file-system';
import * as Print from 'expo-print';
import * as Sharing from 'expo-sharing';
import { useState, useSyncExternalStore } from 'react';
import { Alert } from 'react-native';

import type { Backend, ShareRecord } from '@/backend/types';
import { buildPdfHtml, type PdfReport } from '@/lib/pdfReport';
import { useInsights } from '@/insights/InsightsProvider';
import { useSession } from '@/session/SessionProvider';
import { screenshotState } from '@/security/screenshotPolicy';

/**
 * MA-SH-01: share a screen as PDF. In order: refused when the hospital blocks
 * screenshots (a PDF would be a way around that); the share is recorded on the
 * server first (no record, no PDF); the file is made, handed to the share
 * sheet, and deleted from the phone afterwards.
 */
export class ShareRefused extends Error {}

export async function sharePdf(opts: {
  backend: Pick<Backend, 'recordShare'>;
  hospitalBlocks: boolean | null;
  record: ShareRecord;
  report: PdfReport;
}): Promise<void> {
  if (opts.hospitalBlocks === true) throw new ShareRefused('Your hospital does not allow screens to be captured or shared from this app.');
  if (!(await Sharing.isAvailableAsync())) throw new ShareRefused('Sharing is not available on this phone.');
  await opts.backend.recordShare(opts.record);
  const { uri } = await Print.printToFileAsync({ html: buildPdfHtml(opts.report) });
  try {
    await Sharing.shareAsync(uri, { mimeType: 'application/pdf', UTI: 'com.adobe.pdf', dialogTitle: opts.report.title });
  } finally {
    try {
      new File(uri).delete();
    } catch {
      // Already gone; the cache directory is cleared by the system anyway.
    }
  }
}

/** Time for the PDF header, in the phone's time zone: "12 Dec 2026, 10:45". */
export function asOfLabel(d: Date): string {
  const mon = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][d.getMonth()];
  return `${d.getDate()} ${mon} ${d.getFullYear()}, ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

/** What a screen needs to offer "Share as PDF". */
export function useSharePdf() {
  const { backend, user, organization } = useSession();
  const { branchId, branchName } = useInsights();
  const shots = useSyncExternalStore(screenshotState.subscribe, screenshotState.get);
  const [busy, setBusy] = useState(false);
  const blocked = shots.hospital === true;

  const share = async (screen: string, title: string, period: string, from: string, to: string, sections: PdfReport['sections']) => {
    if (busy) return;
    setBusy(true);
    const now = new Date();
    try {
      await sharePdf({
        backend,
        hospitalBlocks: shots.hospital,
        record: { screen, from, to, branchId, asOf: now.toISOString() },
        report: { title, hospital: organization?.name ?? backend.displayName, branch: branchName, period, asOf: asOfLabel(now), sharedBy: user?.name ?? 'a user', sections },
      });
    } catch (e) {
      Alert.alert('Could not share', e instanceof Error ? e.message : 'Try again.');
    } finally {
      setBusy(false);
    }
  };
  return { share, busy, blocked };
}
