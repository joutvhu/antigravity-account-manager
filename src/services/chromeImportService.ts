import { spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

export interface ChromeProfileInfo {
  directory: string;
  name: string;
  email: string;
}

export interface DiscoveredChromeAccount {
  directory: string;
  profileName: string;
  email: string;
}

export interface ChromeDiscoveryResult {
  executable: string | undefined;
  profiles: ChromeProfileInfo[];
  accounts: DiscoveredChromeAccount[];
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function getChromeCandidatePaths(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
  homeDir = os.homedir(),
): { executables: string[]; localStatePath?: string } {
  if (platform === 'win32') {
    const executables = [
      env.PROGRAMFILES && path.join(env.PROGRAMFILES, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      env['PROGRAMFILES(X86)'] &&
        path.join(env['PROGRAMFILES(X86)'], 'Google', 'Chrome', 'Application', 'chrome.exe'),
      env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    ].filter((p): p is string => Boolean(p));
    const localStatePath = env.LOCALAPPDATA
      ? path.join(env.LOCALAPPDATA, 'Google', 'Chrome', 'User Data', 'Local State')
      : undefined;
    return { executables, localStatePath };
  }

  if (platform === 'darwin') {
    return {
      executables: ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'],
      localStatePath: path.join(homeDir, 'Library', 'Application Support', 'Google', 'Chrome', 'Local State'),
    };
  }

  const configHome = env.XDG_CONFIG_HOME || path.join(homeDir, '.config');
  return {
    executables: ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium'],
    localStatePath: path.join(configHome, 'google-chrome', 'Local State'),
  };
}

export function profilesFromLocalState(state: {
  profile?: { info_cache?: Record<string, { name?: string; user_name?: string }> };
}): ChromeProfileInfo[] {
  return Object.entries(state.profile?.info_cache || {})
    .map(([directory, profile]) => ({
      directory,
      name: profile.name || directory,
      email: profile.user_name || '',
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

export function extractProfileAccounts(
  userDataDir: string,
  profile: ChromeProfileInfo,
  readFile: (filePath: string, encoding: BufferEncoding) => string = fs.readFileSync,
): DiscoveredChromeAccount[] {
  const userData = path.resolve(userDataDir);
  const profilePath = path.resolve(userData, profile.directory);
  if (path.dirname(profilePath) !== userData) {
    return [];
  }

  let stored: unknown[] = [];
  try {
    const preferences = JSON.parse(readFile(path.join(profilePath, 'Preferences'), 'utf8')) as {
      account_info?: Array<{ email?: string }>;
    };
    stored = Array.isArray(preferences.account_info)
      ? preferences.account_info.map((account) => account?.email)
      : [];
  } catch {
    // Missing or unreadable Preferences still allows primary email hint
  }

  const emails = Array.from(
    new Set(
      [...stored, profile.email]
        .filter((e): e is string => typeof e === 'string' && EMAIL_RE.test(e.trim()))
        .map((e) => e.trim().toLowerCase()),
    ),
  );

  return emails.map((email) => ({
    directory: profile.directory,
    profileName: profile.name,
    email,
  }));
}

export function deduplicateChromeAccounts(
  accounts: DiscoveredChromeAccount[],
): DiscoveredChromeAccount[] {
  const seen = new Set<string>();
  return accounts.filter((account) => {
    const key = account.email.toLowerCase();
    if (seen.has(key)) {
      return false;
    }
    seen.add(key);
    return true;
  });
}

export function discoverChromeProfiles(): ChromeDiscoveryResult {
  const { executables, localStatePath } = getChromeCandidatePaths();
  const executable = executables.find((candidate) => fs.existsSync(candidate));
  if (!executable || !localStatePath || !fs.existsSync(localStatePath)) {
    return { executable, profiles: [], accounts: [] };
  }

  try {
    const rawState = JSON.parse(fs.readFileSync(localStatePath, 'utf8')) as {
      profile?: { info_cache?: Record<string, { name?: string; user_name?: string }> };
    };
    const profiles = profilesFromLocalState(rawState);
    const userDataDir = path.dirname(localStatePath);
    const accounts = deduplicateChromeAccounts(
      profiles.flatMap((profile) => extractProfileAccounts(userDataDir, profile)),
    );
    return { executable, profiles, accounts };
  } catch {
    return { executable, profiles: [], accounts: [] };
  }
}

export function launchChromeProfileApp(
  executable: string,
  profileDirectory: string,
  url: string,
): boolean {
  try {
    const child = spawn(executable, [`--profile-directory=${profileDirectory}`, `--app=${url}`], {
      detached: true,
      stdio: 'ignore',
      windowsHide: false,
    });
    child.unref();
    return true;
  } catch {
    return false;
  }
}

export async function closeChromeOAuthWindow(windowTitle: string): Promise<boolean> {
  if (process.platform !== 'win32') {
    return false;
  }
  if (!/^Antigravity OAuth [a-f0-9]{16}$/.test(windowTitle)) {
    return false;
  }

  const escaped = windowTitle.replaceAll("'", "''");
  const script = `$code=@'
using System;
using System.Text;
using System.Runtime.InteropServices;
public static class AgmWindowCloser {
  public delegate bool Callback(IntPtr handle, IntPtr data);
  [DllImport("user32.dll")] static extern bool EnumWindows(Callback callback, IntPtr data);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetWindowText(IntPtr handle, StringBuilder text, int count);
  [DllImport("user32.dll")] static extern bool PostMessage(IntPtr handle, uint message, IntPtr wParam, IntPtr lParam);
  public static bool Close(string title) {
    bool found = false;
    EnumWindows((handle, data) => {
      var text = new StringBuilder(256);
      GetWindowText(handle, text, text.Capacity);
      if (text.ToString().Contains(title)) {
        PostMessage(handle, 0x0010, IntPtr.Zero, IntPtr.Zero);
        found = true;
      }
      return true;
    }, IntPtr.Zero);
    return found;
  }
}
'@; Add-Type -TypeDefinition $code; for($i=0;$i -lt 30;$i++){ if([AgmWindowCloser]::Close('${escaped}')){ exit 0 }; Start-Sleep -Milliseconds 100 }; exit 1`;

  const { resolvePowerShellPath } = await import('./osCredentialService');
  const psPath = resolvePowerShellPath();

  return new Promise<boolean>((resolve) => {
    const child = spawn(
      psPath,
      ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', script],
      { detached: false, stdio: 'ignore', windowsHide: true },
    );
    child.once('error', () => resolve(false));
    child.once('exit', (code) => resolve(code === 0));
  });
}
