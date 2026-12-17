import { describe, it, expect } from 'vitest';
import { KITE_RELEASES, getReleases } from './changelogData';

function parseSemver(version: string): [number, number, number] {
  const [major = 0, minor = 0, patch = 0] = version.split('.').map(Number);
  return [major, minor, patch];
}

function compareSemverDesc(a: string, b: string): number {
  const [aMaj, aMin, aPat] = parseSemver(a);
  const [bMaj, bMin, bPat] = parseSemver(b);
  if (aMaj !== bMaj) return bMaj - aMaj;
  if (aMin !== bMin) return bMin - aMin;
  return bPat - aPat;
}

describe('changelogData', () => {
  it('maintains unique, strictly descending releases across all archive submodules', () => {
    const versions = KITE_RELEASES.map((rel) => rel.version);
    const unique = new Set(versions);
    expect(unique.size).toBe(versions.length);

    for (let i = 1; i < versions.length; i += 1) {
      expect(compareSemverDesc(versions[i - 1], versions[i])).toBeLessThan(0);
    }

    // Verify boundary anchors across inline + archived chunks stay intact
    for (const anchor of [
      '0.1.139',
      '0.1.125',
      '0.1.124',
      '0.1.100',
      '0.1.99',
      '0.1.76',
      '0.1.75',
      '0.1.53',
      '0.1.52',
      '0.1.28',
      '0.1.26',
      '0.1.0',
    ]) {
      expect(unique.has(anchor)).toBe(true);
    }

    for (const rel of KITE_RELEASES) {
      expect(rel.tag).toBe(`v${rel.version}`);
      expect(rel.items.length).toBeGreaterThan(0);
    }
  });

  it('normalizes release items and marks the current version in getReleases', () => {
    const current = KITE_RELEASES[0].version;
    const releases = getReleases(current);
    expect(releases.length).toBe(KITE_RELEASES.length);
    expect(releases[0].isCurrent).toBe(true);
    expect(releases.slice(1).every((r) => !r.isCurrent)).toBe(true);
    expect(releases[0].items[0].category).toBe(releases[0].items[0].kind);
    expect(releases[0].items[0].text).toBe(releases[0].items[0].description);
  });
});
