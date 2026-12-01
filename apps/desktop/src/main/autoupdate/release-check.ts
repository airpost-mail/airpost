import { dialog, nativeImage, Notification, shell } from 'electron';
import path from 'path';
import fs from 'fs';
import { localized } from '../../intl/localize';

// Feedless update check: asks GitHub for the newest desktop release and points the user at it.
// Used while the Squirrel feed is off (unnotarized macOS build), see UPDATE_FEED_BASE_URL.

export const RELEASES_URL =
  'https://api.github.com/repos/airpost-mail/airpost/releases?per_page=30';
const TAG_PREFIX = 'desktop-v';
const BACKGROUND_INTERVAL_MS = 24 * 60 * 60 * 1000;
const STATE_FILE = 'release-check.json';
const HOMEBREW_CASKROOMS = ['/opt/homebrew/Caskroom/airpost', '/usr/local/Caskroom/airpost'];

export interface GitHubAsset {
  name: string;
  browser_download_url: string;
}

export interface GitHubRelease {
  tag_name: string;
  html_url: string;
  body?: string | null;
  draft?: boolean;
  prerelease?: boolean;
  assets?: GitHubAsset[];
}

type Semver = [number, number, number, string];

function parseVersion(v: string): Semver | null {
  const m = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?/.exec(v.trim());
  if (!m) return null;
  return [Number(m[1]), Number(m[2]), Number(m[3]), m[4] || ''];
}

// Returns >0 if a is newer than b, <0 if older, 0 if equal or unparseable. A prerelease sorts
// before its release; build suffixes like "-abc" on the running version count as prerelease.
export function compareVersions(a: string, b: string): number {
  const pa = parseVersion(a);
  const pb = parseVersion(b);
  if (!pa || !pb) return 0;
  for (let i = 0; i < 3; i++) {
    if (pa[i] !== pb[i]) return (pa[i] as number) - (pb[i] as number);
  }
  if (pa[3] === pb[3]) return 0;
  if (!pa[3]) return 1;
  if (!pb[3]) return -1;
  return pa[3] < pb[3] ? -1 : 1;
}

// main.js passes `${pkg.version}-${pkg.commitHash}`; the hash is a build tag, not a prerelease.
export function stripCommitHash(version: string): string {
  return version.replace(/-[0-9a-f]{7,40}$/i, '');
}

export function releaseVersion(release: GitHubRelease): string {
  return release.tag_name.slice(TAG_PREFIX.length);
}

// The highest published, non-prerelease desktop-v* release. GitHub's "latest" can't be used
// because desktop releases are never marked latest (the CLI's v* tags are).
export function pickLatestRelease(releases: GitHubRelease[]): GitHubRelease | null {
  let best: GitHubRelease | null = null;
  for (const r of releases) {
    if (r.draft || r.prerelease || !r.tag_name?.startsWith(TAG_PREFIX)) continue;
    const v = parseVersion(releaseVersion(r));
    if (!v || v[3]) continue;
    if (!best || compareVersions(releaseVersion(r), releaseVersion(best)) > 0) best = r;
  }
  return best;
}

export function pickAsset(
  release: GitHubRelease,
  platform: string,
  arch: string,
  linuxFlavor: 'deb' | 'rpm' | null = null
): GitHubAsset | null {
  const assets = release.assets || [];
  const find = (fn: (n: string) => boolean) => assets.find((a) => fn(a.name)) || null;
  if (platform === 'darwin') {
    return arch === 'arm64'
      ? find((n) => n === 'Airpost-AppleSilicon.zip')
      : find((n) => n === 'Airpost.zip');
  }
  if (platform === 'linux' && linuxFlavor === 'deb') {
    const a = arch === 'arm64' ? 'arm64' : 'amd64';
    return find((n) => n.endsWith(`-${a}.deb`));
  }
  if (platform === 'linux' && linuxFlavor === 'rpm') {
    const a = arch === 'arm64' ? 'aarch64' : 'x86_64';
    return find((n) => n.endsWith(`.${a}.rpm`));
  }
  return null;
}

export function notesExcerpt(body: string | null | undefined, max = 600): string {
  const text = (body || '').replace(/\r\n/g, '\n').trim();
  if (text.length <= max) return text;
  return text.slice(0, max).replace(/\s+\S*$/, '') + '…';
}

function linuxFlavor(): 'deb' | 'rpm' | null {
  if (process.platform !== 'linux') return null;
  if (fs.existsSync('/etc/debian_version')) return 'deb';
  if (fs.existsSync('/etc/redhat-release') || fs.existsSync('/etc/fedora-release')) return 'rpm';
  return null;
}

function installedViaHomebrew() {
  return process.platform === 'darwin' && HOMEBREW_CASKROOMS.some((p) => fs.existsSync(p));
}

export default class ReleaseChecker {
  version: string;
  configDirPath: string;
  resourcePath: string;
  checking = false;

  constructor(version: string, configDirPath: string, resourcePath: string) {
    this.version = stripCommitHash(version);
    this.configDirPath = configDirPath;
    this.resourcePath = resourcePath;
  }

  async fetchLatest(): Promise<GitHubRelease | null> {
    const resp = await fetch(RELEASES_URL, {
      headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'Airpost' },
      signal: AbortSignal.timeout(15000),
    });
    if (resp.status === 403 || resp.status === 429) {
      throw new Error(localized('GitHub is rate limiting update checks. Try again later.'));
    }
    if (!resp.ok) throw new Error(`GitHub returned ${resp.status}`);
    return pickLatestRelease((await resp.json()) as GitHubRelease[]);
  }

  // Manual check from the menu: always answers with a dialog.
  async checkManually() {
    if (this.checking) return;
    this.checking = true;
    try {
      const latest = await this.fetchLatest();
      if (latest && compareVersions(releaseVersion(latest), this.version) > 0) {
        await this.showAvailable(latest);
      } else {
        await dialog.showMessageBox({
          type: 'info',
          buttons: [localized('OK')],
          icon: this.dialogIcon(),
          message: localized('No update available.'),
          detail: localized(`You're running the latest version of Airpost (%@).`, this.version),
        });
      }
    } catch (err) {
      await dialog.showMessageBox({
        type: 'warning',
        buttons: [localized('OK')],
        icon: this.dialogIcon(),
        message: localized('There was an error checking for updates.'),
        detail: err instanceof Error ? err.message : String(err),
      });
    } finally {
      this.checking = false;
    }
  }

  // Startup check, at most once a day. Silent unless a newer release exists.
  async checkInBackground() {
    const statePath = path.join(this.configDirPath, STATE_FILE);
    let state: { lastCheck?: number; notified?: string } = {};
    try {
      state = JSON.parse(fs.readFileSync(statePath, 'utf8'));
    } catch {
      // first run
    }
    if (state.lastCheck && Date.now() - state.lastCheck < BACKGROUND_INTERVAL_MS) return;

    let latest: GitHubRelease | null = null;
    try {
      latest = await this.fetchLatest();
    } catch {
      return; // offline or rate limited; try again next launch
    }
    state.lastCheck = Date.now();
    const newer = latest && compareVersions(releaseVersion(latest), this.version) > 0;
    // One notification per version, so a skipped release doesn't nag daily.
    if (latest && newer && state.notified !== latest.tag_name && Notification.isSupported()) {
      state.notified = latest.tag_name;
      const n = new Notification({
        title: localized('Airpost %@ is available', releaseVersion(latest)),
        body: localized('Click to see what changed and download it.'),
        silent: true,
      });
      const release = latest;
      n.on('click', () => this.showAvailable(release));
      n.show();
    }
    try {
      fs.writeFileSync(statePath, JSON.stringify(state));
    } catch {
      // not worth surfacing
    }
  }

  async showAvailable(release: GitHubRelease) {
    const version = releaseVersion(release);
    const brew = installedViaHomebrew();
    const notes = notesExcerpt(release.body);
    const detail = [
      localized('You have %@.', this.version),
      brew ? localized('Installed with Homebrew: run `brew upgrade --cask airpost`.') : '',
      notes,
    ]
      .filter(Boolean)
      .join('\n\n');

    const { response } = await dialog.showMessageBox({
      type: 'info',
      buttons: [brew ? localized('View Release') : localized('Download'), localized('Later')],
      defaultId: 0,
      cancelId: 1,
      icon: this.dialogIcon(),
      message: localized('Airpost %@ is available', version),
      detail,
    });
    if (response !== 0) return;
    const asset = brew ? null : pickAsset(release, process.platform, process.arch, linuxFlavor());
    shell.openExternal(asset ? asset.browser_download_url : release.html_url);
  }

  dialogIcon() {
    const iconPath = path.join(this.resourcePath, 'static', 'images', 'airpost.png');
    if (!fs.existsSync(iconPath)) return undefined;
    return nativeImage.createFromPath(iconPath);
  }
}
