/**
 * How each figure is worked out (§5). These follow the server's summary tables;
 * bump the version and add to "What changed" whenever a definition changes.
 */
export const DEFINITIONS = {
  version: 2,
  date: '14 Dec 2026',
  items: [
    ['Business day.', "A day runs from midnight to midnight in the hospital's time zone. Figures are kept up to date through the day, automatically."],
    ['Financial year.', 'Quarters and years run April to March (Q1 is April to June).'],
    ['Gross billed', 'is the total of bill lines before any discount, on bills raised in the period.'],
    ['Net revenue (Billed)', 'is gross billed less line and bill discounts, less bills cancelled in the period. Refunds reduce Collected, not Billed.'],
    ['Collected', 'is bill payments and advances received, less refunds paid and bounced cheques, counted on the date the money was received.'],
    ['Outstanding', 'is what is still due on bills at the end of the day, split by payer: patient, insurance / TPA and corporate. Advances not yet used are not counted.'],
    ['OPD visits', 'are outpatient visits that took place. Cancelled appointments and no-shows are not visits. A visit is New when it is the patient\'s first visit to that department; later visits are Follow-up.'],
    ['Bed occupancy', 'is occupied and assigned beds out of beds in service. Blocked beds (under maintenance) are left out. "Now" uses each bed\'s current status; a period adds up the last reading of each day. Beds belong to wards, so a department\'s occupancy is its share of the beds in service: its patients in a bed at midnight (by the admitting doctor\'s department) divided by the beds in service. The departments add up to the whole.'],
    ['IPD patients and bed-days', "count patients in a bed at midnight. Bed-days add up those counts over the period; by department they follow the admitting doctor's department."],
    ['Average length of stay (ALOS)', 'is the days in hospital of patients discharged in the period, divided by those discharges, to one decimal place.'],
    ['ARPOB', 'is revenue per occupied bed: net in-patient billing divided by occupied bed-days, per ward and for the hospital overall.'],
    ['Patients', 'appear only by bill number and UHID, never by name.'],
    ['Read-only.', 'Nothing in this app can change hospital records.'],
  ] as [string, string][],
  changes: [
    'v2 (14 Dec 2026): department occupancy is the department\'s share of the beds in service (scorecards, and Home for a Head of Department).',
    'v1 (13 Dec 2026): first published definitions. Department scorecards add occupied bed-days.',
  ],
};
