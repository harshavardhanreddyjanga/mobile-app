import assert from 'node:assert/strict';
import { test } from 'node:test';
import { summaryLines } from '../src/insights/aiSummaryText';

test('markdown from the model shows as headings, text and bullets, with no stray symbols', () => {
  // Shape of a real Groq (gpt-oss-120b) answer.
  const md = '**PERIOD OVERVIEW**  \nNovember 1 2026 to November 30 2026  \n\n**Financial performance**  \nBilled: 3000 INR (↑11.1% vs Oct 2026)  \n\n## Key takeaways\n- Patient volume rose.\n* Billing **grew**.\n';
  assert.deepEqual(summaryLines(md), [
    { kind: 'heading', text: 'PERIOD OVERVIEW' },
    { kind: 'text', text: 'November 1 2026 to November 30 2026' },
    { kind: 'heading', text: 'Financial performance' },
    { kind: 'text', text: 'Billed: 3000 INR (↑11.1% vs Oct 2026)' },
    { kind: 'heading', text: 'Key takeaways' },
    { kind: 'bullet', text: 'Patient volume rose.' },
    { kind: 'bullet', text: 'Billing grew.' },
  ]);
});

test('plain text answers work too, including "Heading: text" on one line', () => {
  const plain = 'PERIOD OVERVIEW\n1–7 Dec 2026\nComparison: Not available in the supplied data.\nFinancial performance:\nNot available for this role.';
  assert.deepEqual(summaryLines(plain), [
    { kind: 'heading', text: 'PERIOD OVERVIEW' },
    { kind: 'text', text: '1–7 Dec 2026' },
    { kind: 'heading', text: 'Comparison' },
    { kind: 'text', text: 'Not available in the supplied data.' },
    { kind: 'heading', text: 'Financial performance' },
    { kind: 'text', text: 'Not available for this role.' },
  ]);
});

test('figure lines with a colon are not mistaken for headings; empty input gives nothing', () => {
  assert.deepEqual(summaryLines('Occupancy: 82 %\r\n\r\n   '), [{ kind: 'text', text: 'Occupancy: 82 %' }]);
  assert.deepEqual(summaryLines(''), []);
  assert.deepEqual(summaryLines('**\n- \n'), []);
});
