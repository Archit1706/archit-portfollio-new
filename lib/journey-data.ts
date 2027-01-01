/**
 * The career journey drawn on the hero globe.
 *
 * Deliberately city-level: no client, mentor or collaborator names.
 * To add a hop, add its place to PLACES (if new) and append a step to JOURNEY.
 */

export interface Place {
  name: string;
  country: string;
  lon: number;
  lat: number;
}

export const PLACES = {
  mumbai: { name: 'Mumbai', country: 'India', lon: 72.88, lat: 19.08 },
  newYork: { name: 'New York', country: 'USA', lon: -74.01, lat: 40.71 },
  boston: { name: 'Boston', country: 'USA', lon: -71.06, lat: 42.36 },
  chicago: { name: 'Chicago', country: 'USA', lon: -87.63, lat: 41.88 },
  california: { name: 'California', country: 'USA', lon: -122.08, lat: 37.39 },
  seoul: { name: 'Seoul', country: 'South Korea', lon: 126.98, lat: 37.57 },
  germany: { name: 'Germany', country: 'Germany', lon: 10.45, lat: 51.16 },
  seattle: { name: 'Seattle', country: 'USA', lon: -122.33, lat: 47.61 },
} satisfies Record<string, Place>;

export type PlaceId = keyof typeof PLACES;

export interface JourneyStep {
  /** Where I was living at the time; arcs leave from here. */
  from: PlaceId;
  /** Places reached in this step. Empty for the starting point. */
  to: PlaceId[];
  /** 'moved' draws a solid arc, 'remote' a dashed one. */
  kind: 'start' | 'moved' | 'remote';
  when: string;
  title: string;
  detail: string;
  /** Camera centre [lon, lat], chosen so the arcs bow across the visible face. */
  focus: [number, number];
}

export const JOURNEY: JourneyStep[] = [
  {
    from: 'mumbai', to: [], kind: 'start', when: 'the start',
    title: 'Mumbai',
    detail: 'Engineering school, and the first people who trusted me to build for them.',
    focus: [66, 14],
  },
  {
    from: 'mumbai', to: ['newYork'], kind: 'remote', when: 'mar 2023',
    title: 'Mumbai → New York',
    detail: 'Research engineering for a startup, nine and a half hours behind my clock.',
    focus: [2, 32],
  },
  {
    from: 'mumbai', to: ['boston'], kind: 'remote', when: 'dec 2023',
    title: 'Mumbai → Boston',
    detail: 'AI engineering with a university research lab.',
    focus: [4, 32],
  },
  {
    from: 'mumbai', to: ['chicago'], kind: 'moved', when: 'aug 2024',
    title: 'Mumbai → Chicago',
    detail: 'Moved for a master’s, then research with professors across the university.',
    focus: [-5, 36],
  },
  {
    from: 'chicago', to: ['boston'], kind: 'remote', when: '2025',
    title: 'Chicago → Boston',
    detail: 'An AI assistant for real estate, built with a Boston studio.',
    focus: [-78, 22],
  },
  {
    from: 'chicago', to: ['california', 'seoul', 'germany'], kind: 'remote', when: 'summer 2025',
    title: 'Chicago → California, Seoul, Germany',
    detail: 'Google Summer of Code: a Californian program with mentors on two other continents.',
    focus: [-110, 60],
  },
  {
    from: 'chicago', to: ['seattle'], kind: 'moved', when: 'oct 2026 — now',
    title: 'Chicago → Seattle',
    detail: 'Software development engineer at Amazon. Where I live and work today.',
    focus: [-103, 24],
  },
];

const visited = new Set<PlaceId>(JOURNEY.flatMap((s) => [s.from, ...s.to]));
export const JOURNEY_PLACES = [...visited];
export const COUNTRY_COUNT = new Set(JOURNEY_PLACES.map((id) => PLACES[id].country)).size;
