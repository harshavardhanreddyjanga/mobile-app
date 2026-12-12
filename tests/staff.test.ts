import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { StaffDirectory } from '../src/backend/types';
import { departmentKey, filterStaff, staffCount } from '../src/insights/staff';

const dir: StaffDirectory = {
  updatedAt: '2026-12-12T05:00:00.000Z',
  total: 4,
  doctors: 1,
  departments: [
    { id: 'd1', name: 'Cardiology', branchName: 'Main', doctors: 1, staff: [
      { id: 'e1', code: 'EMP001', name: 'Dr. Meera Iyer', designation: 'Consultant', type: 'Permanent', doctor: true },
      { id: 'e2', code: 'EMP002', name: 'Arjun Das', designation: 'Staff Nurse', type: 'Contract', doctor: false },
    ] },
    { id: 'd2', name: 'Nursing Office', branchName: 'Main', doctors: 0, staff: [{ id: 'e3', code: 'EMP003', name: 'Kavya Rao', designation: null, type: null, doctor: false }] },
    { id: null, name: 'No department', branchName: null, doctors: 0, staff: [{ id: 'e4', code: 'EMP004', name: 'Lata Menon', designation: 'Housekeeping', type: 'Contract', doctor: false }] },
  ],
};
const names = (q: string, department: string | null = null) => filterStaff(dir, { department, query: q }).flatMap((d) => d.staff.map((p) => p.name));

test('no filter: everyone, in the order given', () => {
  assert.deepEqual(names(''), ['Dr. Meera Iyer', 'Arjun Das', 'Kavya Rao', 'Lata Menon']);
  assert.equal(staffCount(filterStaff(dir, { department: null, query: '   ' })), 4);
  assert.deepEqual(filterStaff(null, { department: null, query: '' }), []);
});

test('search: any case, extra spaces, on name, code, designation, type; missing fields are fine', () => {
  assert.deepEqual(names('  MEERA   iyer '), ['Dr. Meera Iyer']);
  assert.deepEqual(names('emp003'), ['Kavya Rao']);
  assert.deepEqual(names('consultant'), ['Dr. Meera Iyer']);
  assert.deepEqual(names('contract'), ['Arjun Das', 'Lata Menon']);
  assert.deepEqual(names('nobody'), []);
});

test('search on a department name shows the whole department; people elsewhere still match on their own', () => {
  // "nurs" matches the Nursing Office department (all of it) and Arjun's designation in Cardiology.
  assert.deepEqual(names('nurs'), ['Arjun Das', 'Kavya Rao']);
});

test('department filter, including "no department", and combined with search', () => {
  assert.deepEqual(names('', 'd1'), ['Dr. Meera Iyer', 'Arjun Das']);
  assert.deepEqual(names('', 'none'), ['Lata Menon']);
  assert.deepEqual(names('lata', 'd1'), []);
  assert.deepEqual(names('arjun', 'd1'), ['Arjun Das']);
  assert.equal(departmentKey({ id: null }), 'none');
  assert.equal(departmentKey({ id: 'd9' }), 'd9');
});

test('departments left empty are dropped, and the input is not changed', () => {
  const out = filterStaff(dir, { department: null, query: 'lata' });
  assert.deepEqual(out.map((d) => d.name), ['No department']);
  assert.equal(dir.departments[0].staff.length, 2);
});
