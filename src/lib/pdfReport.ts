/**
 * MA-SH-01: the HTML for a screen shared as PDF. Pure, so it can be tested:
 * every value is escaped, and the header always says what the figures cover
 * (hospital, branch, period) and when they were taken, so a forwarded PDF
 * cannot be mistaken for something it is not.
 */

export type PdfSection =
  | { heading: string; rows: [string, string][]; note?: string }
  | { heading: string; table: { head: string[]; rows: string[][] }; note?: string };

export interface PdfReport {
  title: string;
  hospital: string;
  branch: string;
  period: string;
  /** e.g. "12 Dec 2026, 10:45" */
  asOf: string;
  sharedBy: string;
  sections: PdfSection[];
}

export function escapeHtml(v: unknown): string {
  return String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function section(sec: PdfSection): string {
  const note = sec.note ? `<p class="note">${escapeHtml(sec.note)}</p>` : '';
  if ('rows' in sec) {
    if (!sec.rows.length) return '';
    const body = sec.rows.map(([k, v]) => `<tr><td>${escapeHtml(k)}</td><td class="num">${escapeHtml(v)}</td></tr>`).join('');
    return `<h2>${escapeHtml(sec.heading)}</h2><table>${body}</table>${note}`;
  }
  if (!sec.table.rows.length) return '';
  const head = sec.table.head.map((h, i) => `<th${i ? ' class="num"' : ''}>${escapeHtml(h)}</th>`).join('');
  const body = sec.table.rows.map((r) => `<tr>${r.map((c, i) => `<td${i ? ' class="num"' : ''}>${escapeHtml(c)}</td>`).join('')}</tr>`).join('');
  return `<h2>${escapeHtml(sec.heading)}</h2><table><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table>${note}`;
}

export function buildPdfHtml(r: PdfReport): string {
  return `<!DOCTYPE html><html><head><meta charset="utf-8"/>
<style>
body{font-family:-apple-system,Roboto,Helvetica,Arial,sans-serif;color:#0f172a;margin:28px;font-size:12px}
h1{font-size:20px;margin:0 0 4px}
h2{font-size:14px;margin:18px 0 6px;color:#0f766e}
.meta{color:#475569;line-height:1.5}
table{width:100%;border-collapse:collapse}
td,th{padding:5px 6px;border-bottom:1px solid #e2e8f0;text-align:left;vertical-align:top}
th{font-size:11px;color:#475569}
.num{text-align:right}
.note{color:#64748b;font-size:11px;margin:4px 0 0}
.foot{margin-top:24px;color:#64748b;font-size:10px;border-top:1px solid #e2e8f0;padding-top:8px}
</style></head><body>
<h1>${escapeHtml(r.title)}</h1>
<div class="meta">${escapeHtml(r.hospital)} · ${escapeHtml(r.branch)}<br/>${escapeHtml(r.period)}<br/>Figures as of ${escapeHtml(r.asOf)}</div>
${r.sections.map(section).join('\n')}
<div class="foot">Confidential management report. Shared by ${escapeHtml(r.sharedBy)} from the Medvel management app on ${escapeHtml(r.asOf)}. The share was recorded.</div>
</body></html>`;
}
