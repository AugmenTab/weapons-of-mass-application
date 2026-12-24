import type { SectionItems } from '../../src/owner-profile';
import { profile } from './post';

/** The fictional owner with a base minimum of USD 150,000 a year, living in `home`. */
export const withFloor = (home = 'OH'): SectionItems =>
  profile({
    preferences: [
      ...profile().preferences.map((p) => (p.kind === 'location' ? { ...p, home } : p)),
      {
        state: 'stated',
        confidence: 'documented',
        sources: [],
        id: 'min',
        kind: 'compensation',
        channel: 'any',
        arrangement: 'any',
        employer: null,
        minimum: { amount: '150000', currency: 'USD' },
        basis: 'base',
        period: 'year',
      },
    ],
  });
