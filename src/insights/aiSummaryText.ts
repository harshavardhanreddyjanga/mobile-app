/**
 * Turns the AI summary into lines the screen can show. The model is asked for
 * plain text but sometimes answers in markdown (`**Heading**`, `# Heading`,
 * `- point`), which would otherwise appear as stray symbols.
 */
export type SummaryLine = { kind: 'heading' | 'text' | 'bullet'; text: string };

const HEADINGS = ['period overview', 'financial performance', 'patient activity', 'inpatient and beds', 'hospital operations', 'comparison', 'key takeaways'];

function plain(text: string) {
  return text.replace(/\*\*|__|`/g, '').replace(/^#{1,6}\s+/, '').trim();
}

export function summaryLines(summary: string): SummaryLine[] {
  const lines: SummaryLine[] = [];
  for (const raw of summary.split(/\r?\n/)) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const bullet = /^[-*•](\s+|$)/.test(trimmed);
    const text = plain(bullet ? trimmed.replace(/^[-*•](\s+|$)/, '') : trimmed);
    if (!text) continue;
    const name = text.replace(/:$/, '').trim();
    if (!bullet && (HEADINGS.includes(name.toLowerCase()) || /^#{1,6}\s/.test(trimmed))) {
      lines.push({ kind: 'heading', text: name });
    } else if (!bullet && HEADINGS.some((h) => name.toLowerCase().startsWith(`${h}:`))) {
      // "Comparison: All figures rose…" on one line.
      const at = text.indexOf(':');
      lines.push({ kind: 'heading', text: text.slice(0, at).trim() });
      const rest = text.slice(at + 1).trim();
      if (rest) lines.push({ kind: 'text', text: rest });
    } else {
      lines.push({ kind: bullet ? 'bullet' : 'text', text });
    }
  }
  return lines;
}
