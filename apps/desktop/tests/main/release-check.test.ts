import {
  compareVersions,
  stripCommitHash,
  pickLatestRelease,
  pickAsset,
  notesExcerpt,
  GitHubRelease,
} from '../../src/main/autoupdate/release-check';

const rel = (tag: string, extra: Partial<GitHubRelease> = {}): GitHubRelease => ({
  tag_name: tag,
  html_url: `https://github.com/airpost-mail/airpost/releases/tag/${tag}`,
  ...extra,
});

describe('release-check', function () {
  describe('compareVersions', () => {
    it('orders by major, minor, patch numerically', () => {
      expect(compareVersions('0.1.10', '0.1.9')).toBeGreaterThan(0);
      expect(compareVersions('1.0.0', '0.9.9')).toBeGreaterThan(0);
      expect(compareVersions('0.2.0', '0.10.0')).toBeLessThan(0);
      expect(compareVersions('v0.1.2', '0.1.2')).toBe(0);
    });

    it('sorts a prerelease or build suffix before the release', () => {
      expect(compareVersions('0.1.2', '0.1.2-abc')).toBeGreaterThan(0);
      expect(compareVersions('0.1.2-beta.1', '0.1.2')).toBeLessThan(0);
      expect(compareVersions('0.1.3', '0.1.2-abc')).toBeGreaterThan(0);
    });

    it('does not offer the running version, whose commit hash is a build tag', () => {
      const running = stripCommitHash('0.1.3-1f696a1d6');
      expect(running).toBe('0.1.3');
      expect(compareVersions('0.1.3', running)).toBe(0);
      expect(stripCommitHash('0.2.0-beta.1')).toBe('0.2.0-beta.1');
    });

    it('treats unparseable versions as equal', () => {
      expect(compareVersions('dev', '0.1.2')).toBe(0);
    });
  });

  describe('pickLatestRelease', () => {
    it('picks the highest desktop-v release, skipping drafts, prereleases and other tags', () => {
      const latest = pickLatestRelease([
        rel('v0.9.0'),
        rel('desktop-v0.1.9'),
        rel('desktop-v0.1.10'),
        rel('desktop-v0.3.0', { draft: true }),
        rel('desktop-v0.2.0', { prerelease: true }),
        rel('desktop-v0.2.1-rc.1'),
        rel('desktop-vbogus'),
      ]);
      expect(latest && latest.tag_name).toBe('desktop-v0.1.10');
    });

    it('returns null with no desktop releases', () => {
      expect(pickLatestRelease([rel('v0.1.0')])).toBe(null);
      expect(pickLatestRelease([])).toBe(null);
    });
  });

  describe('pickAsset', () => {
    const r = rel('desktop-v0.1.1', {
      assets: [
        'airpost-0.1.1-0.1.aarch64.rpm',
        'airpost-0.1.1-0.1.x86_64.rpm',
        'airpost-0.1.1-amd64.deb',
        'airpost-0.1.1-arm64.deb',
        'Airpost-AppleSilicon.zip',
        'Airpost.zip',
      ].map((name) => ({ name, browser_download_url: `https://x/${name}` })),
    });
    const name = (...args: Parameters<typeof pickAsset> extends [any, ...infer R] ? R : never) => {
      const a = pickAsset(r, ...args);
      return a && a.name;
    };

    it('maps platform and arch to the release asset', () => {
      expect(name('darwin', 'arm64')).toBe('Airpost-AppleSilicon.zip');
      expect(name('darwin', 'x64')).toBe('Airpost.zip');
      expect(name('linux', 'x64', 'deb')).toBe('airpost-0.1.1-amd64.deb');
      expect(name('linux', 'arm64', 'deb')).toBe('airpost-0.1.1-arm64.deb');
      expect(name('linux', 'x64', 'rpm')).toBe('airpost-0.1.1-0.1.x86_64.rpm');
      expect(name('linux', 'arm64', 'rpm')).toBe('airpost-0.1.1-0.1.aarch64.rpm');
    });

    it('falls back to null (the release page) when nothing fits', () => {
      expect(name('linux', 'x64', null)).toBe(null);
      expect(name('win32', 'x64')).toBe(null);
    });
  });

  it('trims long release notes at a word boundary', () => {
    expect(notesExcerpt('short')).toBe('short');
    const out = notesExcerpt('word '.repeat(300), 20);
    expect(out.length).toBeLessThan(22);
    expect(out.endsWith('…')).toBe(true);
  });
});
