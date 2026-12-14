/**
 * MA-HOME-03: each user can reorder and hide Home's sections and tiles. Kept
 * on this phone only ("device only"), per account. It holds no figures, only
 * which tiles show and in what order; the backend still decides access, so a
 * tile the user may not see never shows whatever the layout says.
 */
export type HomeSection = 'revenue' | 'targets' | 'patients' | 'beds' | 'services';
export type HomeTileKey =
  | 'billed'
  | 'targets'
  | 'collected'
  | 'outstanding'
  | 'opd'
  | 'inpatients'
  | 'registrations'
  | 'admissions'
  | 'discharges'
  | 'er'
  | 'surgeries'
  | 'conversion'
  | 'beds'
  | 'theatre'
  | 'diagnostics'
  | 'pharmacy'
  | 'feedback';

export interface HomeLayout {
  sections: HomeSection[];
  tiles: Record<HomeSection, HomeTileKey[]>;
  hidden: (HomeSection | HomeTileKey)[];
}

export const SECTION_LABELS: Record<HomeSection, string> = {
  revenue: 'Revenue today',
  targets: 'Targets this month',
  patients: 'Patients',
  beds: 'Beds',
  services: 'Hospital services',
};

export const TILE_LABELS: Record<HomeTileKey, string> = {
  billed: 'Billed revenue',
  targets: 'Targets vs actual',
  collected: 'Collections',
  outstanding: 'Outstanding dues',
  opd: 'OPD visits',
  inpatients: 'In-patients',
  registrations: 'New registrations',
  admissions: 'Admissions',
  discharges: 'Discharges',
  er: 'ER cases',
  surgeries: 'Surgeries done',
  conversion: 'OPD to IP conversion',
  beds: 'Beds right now',
  theatre: 'Operation theatre',
  diagnostics: 'Lab & radiology',
  pharmacy: 'Pharmacy',
  feedback: 'Patient feedback',
};

export const DEFAULT_LAYOUT: HomeLayout = {
  sections: ['revenue', 'targets', 'patients', 'beds', 'services'],
  tiles: {
    revenue: ['billed', 'collected', 'outstanding'],
    targets: ['targets'],
    patients: ['opd', 'inpatients', 'registrations', 'admissions', 'discharges', 'er', 'surgeries', 'conversion'],
    beds: ['beds'],
    services: ['theatre', 'diagnostics', 'pharmacy', 'feedback'],
  },
  hidden: [],
};

const clone = (l: HomeLayout): HomeLayout => ({
  sections: [...l.sections],
  tiles: Object.fromEntries(DEFAULT_LAYOUT.sections.map((sec) => [sec, [...l.tiles[sec]]])) as HomeLayout['tiles'],
  hidden: [...l.hidden],
});

/**
 * A saved layout made safe: unknown keys dropped, duplicates removed, tiles
 * kept in their own section, and anything new since it was saved added at
 * the end, so an app update never loses a tile.
 */
export function normalizeLayout(raw: unknown): HomeLayout {
  const out = clone(DEFAULT_LAYOUT);
  if (!raw || typeof raw !== 'object') return out;
  const r = raw as Partial<Record<keyof HomeLayout, unknown>>;
  const all = DEFAULT_LAYOUT.sections;
  if (Array.isArray(r.sections)) {
    const seen = r.sections.filter((s, i, a): s is HomeSection => all.includes(s as HomeSection) && a.indexOf(s) === i);
    // A section added in an app update goes where it sits in the standard layout (after the
    // section before it there), not at the bottom.
    const next = [...seen];
    all.forEach((sec, i) => {
      if (next.includes(sec)) return;
      const before = i > 0 ? next.indexOf(all[i - 1]) : -1;
      next.splice(before + 1, 0, sec);
    });
    out.sections = next;
  }
  if (r.tiles && typeof r.tiles === 'object') {
    for (const sec of all) {
      const mine = DEFAULT_LAYOUT.tiles[sec];
      const saved = (r.tiles as Record<string, unknown>)[sec];
      if (!Array.isArray(saved)) continue;
      const seen = saved.filter((t, i, a): t is HomeTileKey => mine.includes(t as HomeTileKey) && a.indexOf(t) === i);
      out.tiles[sec] = [...seen, ...mine.filter((t) => !seen.includes(t))];
    }
  }
  if (Array.isArray(r.hidden)) {
    const known = new Set<string>([...all, ...all.flatMap((s) => DEFAULT_LAYOUT.tiles[s])]);
    out.hidden = r.hidden.filter((h, i, a): h is HomeSection | HomeTileKey => typeof h === 'string' && known.has(h) && a.indexOf(h) === i);
  }
  return out;
}

const swap = <T,>(list: T[], i: number, j: number) => {
  if (i < 0 || j < 0 || i >= list.length || j >= list.length) return list;
  const next = [...list];
  [next[i], next[j]] = [next[j], next[i]];
  return next;
};

export function moveSection(l: HomeLayout, sec: HomeSection, dir: -1 | 1): HomeLayout {
  const i = l.sections.indexOf(sec);
  return { ...clone(l), sections: swap(l.sections, i, i + dir) };
}

export function moveTile(l: HomeLayout, sec: HomeSection, tile: HomeTileKey, dir: -1 | 1): HomeLayout {
  const next = clone(l);
  const i = next.tiles[sec].indexOf(tile);
  next.tiles[sec] = swap(next.tiles[sec], i, i + dir);
  return next;
}

export function toggleHidden(l: HomeLayout, key: HomeSection | HomeTileKey): HomeLayout {
  const next = clone(l);
  next.hidden = next.hidden.includes(key) ? next.hidden.filter((h) => h !== key) : [...next.hidden, key];
  return next;
}

export const isShown = (l: HomeLayout, key: HomeSection | HomeTileKey) => !l.hidden.includes(key);

export const isDefault = (l: HomeLayout) => JSON.stringify(l) === JSON.stringify(DEFAULT_LAYOUT);

const moveTo = <T,>(list: T[], item: T, index: number) => {
  const from = list.indexOf(item);
  if (from < 0) return list;
  const to = Math.max(0, Math.min(list.length - 1, index));
  const next = list.filter((x) => x !== item);
  next.splice(to, 0, item);
  return next;
};

/** Drag and drop: put a section at a new place in the list. */
export function moveSectionTo(l: HomeLayout, sec: HomeSection, index: number): HomeLayout {
  return { ...clone(l), sections: moveTo(l.sections, sec, index) };
}

/** Drag and drop: put a tile at a new place within its own section. */
export function moveTileTo(l: HomeLayout, sec: HomeSection, tile: HomeTileKey, index: number): HomeLayout {
  const next = clone(l);
  next.tiles[sec] = moveTo(next.tiles[sec], tile, index);
  return next;
}

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * Where a dragged item lands: the place of the item whose centre is nearest
 * to the dragged item's centre after moving it by (dx, dy). Works for a list
 * (sections, one column) and a grid (tiles). Returns `from` when nothing is
 * measured yet.
 */
export function dropIndex(rects: (Rect | undefined)[], from: number, dx: number, dy: number): number {
  const me = rects[from];
  if (!me) return from;
  const cx = me.x + me.width / 2 + dx;
  const cy = me.y + me.height / 2 + dy;
  let best = from;
  let bestDist = Infinity;
  rects.forEach((r, i) => {
    if (!r) return;
    const d = (r.x + r.width / 2 - cx) ** 2 + (r.y + r.height / 2 - cy) ** 2;
    if (d < bestDist) {
      bestDist = d;
      best = i;
    }
  });
  return best;
}
