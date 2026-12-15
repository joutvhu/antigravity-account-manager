import { execFile } from 'node:child_process';
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { promisify } from 'node:util';
import type { OAuthTokenInfo } from '../shared/types';

const execFileAsync = promisify(execFile);
const TARGET_CREDENTIAL_NAME = 'gemini:antigravity';

interface StoredKeyringPayload {
  token?: {
    access_token?: string;
    token_type?: string;
    refresh_token?: string;
    expiry?: string;
  };
  auth_method?: string;
  id_token_email?: string;
  writer_id?: string;
}

const WIN_CRED_CS = `
using System;
using System.Runtime.InteropServices;

public class AgyWinCredInterop {
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    public struct CREDENTIAL {
        public int Flags;
        public int Type;
        public string TargetName;
        public string Comment;
        public long LastWritten;
        public int CredentialBlobSize;
        public IntPtr CredentialBlob;
        public int Persist;
        public int AttributeCount;
        public IntPtr Attributes;
        public string TargetAlias;
        public string UserName;
    }

    [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    public static extern bool CredRead(string target, int type, int flags, out IntPtr credentialPtr);

    [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    public static extern bool CredWrite([In] ref CREDENTIAL userCredential, [In] uint flags);

    [DllImport("advapi32.dll", SetLastError = true)]
    public static extern bool CredFree([In] IntPtr cred);
}
`;

export function resolvePowerShellPath(): string {
  const systemRoot = process.env.SystemRoot || process.env.SYSTEMROOT || 'C:\\Windows';
  const fullPath = path.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  if (fs.existsSync(fullPath)) {
    return fullPath;
  }
  return 'powershell.exe';
}

async function runPowerShell(script: string): Promise<string> {
  const { stdout } = await execFileAsync(
    resolvePowerShellPath(),
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
    { windowsHide: true, maxBuffer: 4 * 1024 * 1024, timeout: 10_000 },
  );
  return stdout.trim();
}

function getStandaloneTokenFilePath(): string {
  return path.join(os.homedir(), '.gemini', 'antigravity', 'oauth_token.json');
}

function decodeCredentialPayload(rawText: string): StoredKeyringPayload | null {
  const trimmed = rawText.trim();
  if (!trimmed) {
    return null;
  }
  try {
    const jsonStr = trimmed.startsWith('go-keyring-base64:')
      ? Buffer.from(trimmed.slice('go-keyring-base64:'.length).trim(), 'base64').toString('utf-8')
      : trimmed;
    return JSON.parse(jsonStr) as StoredKeyringPayload;
  } catch {
    return null;
  }
}

export async function readOsAntigravityCredential(): Promise<{
  email?: string;
  tokenInfo?: OAuthTokenInfo;
} | null> {
  let rawText = '';

  if (process.platform === 'win32') {
    const script = `
$def = @'
${WIN_CRED_CS}
'@
if (-not ([System.Management.Automation.PSTypeName]'AgyWinCredInterop').Type) {
    Add-Type -TypeDefinition $def
}
$ptr = [IntPtr]::Zero
if ([AgyWinCredInterop]::CredRead('${TARGET_CREDENTIAL_NAME}', 1, 0, [ref]$ptr) -and $ptr -ne [IntPtr]::Zero) {
    $c = [System.Runtime.InteropServices.Marshal]::PtrToStructure($ptr, [type][AgyWinCredInterop+CREDENTIAL])
    $bytes = New-Object byte[] $c.CredentialBlobSize
    [System.Runtime.InteropServices.Marshal]::Copy($c.CredentialBlob, $bytes, 0, $c.CredentialBlobSize)
    [AgyWinCredInterop]::CredFree($ptr)
    [Convert]::ToBase64String($bytes)
}
`;
    try {
      const b64 = await runPowerShell(script);
      if (b64) {
        rawText = Buffer.from(b64, 'base64').toString('utf-8');
      }
    } catch {
      return null;
    }
  } else if (process.platform === 'darwin') {
    try {
      const { stdout } = await execFileAsync('security', [
        'find-generic-password',
        '-s',
        TARGET_CREDENTIAL_NAME,
        '-w',
      ]);
      rawText = stdout;
    } catch {
      const tokenPath = getStandaloneTokenFilePath();
      if (fs.existsSync(tokenPath)) {
        rawText = fs.readFileSync(tokenPath, 'utf-8');
      }
    }
  } else {
    try {
      const { stdout } = await execFileAsync('secret-tool', [
        'lookup',
        'service',
        TARGET_CREDENTIAL_NAME,
      ]);
      rawText = stdout;
    } catch {
      const tokenPath = getStandaloneTokenFilePath();
      if (fs.existsSync(tokenPath)) {
        rawText = fs.readFileSync(tokenPath, 'utf-8');
      }
    }
  }

  const parsed = decodeCredentialPayload(rawText);
  if (!parsed) {
    return null;
  }

  const email = parsed.id_token_email?.trim().toLowerCase();
  const tok = parsed.token;
  if (!tok?.refresh_token && !tok?.access_token) {
    return email ? { email } : null;
  }

  const expiryMs = tok.expiry ? Date.parse(tok.expiry) : NaN;
  const expiryDateSeconds = Number.isFinite(expiryMs)
    ? Math.floor(expiryMs / 1000)
    : Math.floor(Date.now() / 1000) + 1800;

  return {
    email,
    tokenInfo: {
      accessToken: tok.access_token || '',
      refreshToken: tok.refresh_token || '',
      expiryDateSeconds,
      tokenType: tok.token_type || 'Bearer',
      isGcpTos: parsed.auth_method === 'gcp' || parsed.auth_method === 'enterprise',
    },
  };
}

export async function writeOsAntigravityCredential(
  email: string,
  tokenInfo: OAuthTokenInfo,
): Promise<boolean> {
  const payload: StoredKeyringPayload = {
    token: {
      access_token: tokenInfo.accessToken,
      token_type: tokenInfo.tokenType || 'Bearer',
      refresh_token: tokenInfo.refreshToken,
      expiry: new Date(tokenInfo.expiryDateSeconds * 1000).toISOString(),
    },
    auth_method: tokenInfo.isGcpTos ? 'gcp' : 'consumer',
    id_token_email: email.trim().toLowerCase(),
    writer_id: crypto.randomUUID(),
  };

  const jsonStr = JSON.stringify(payload);

  if (process.platform === 'win32') {
    const b64 = Buffer.from(jsonStr, 'utf-8').toString('base64');
    const script = `
$def = @'
${WIN_CRED_CS}
'@
if (-not ([System.Management.Automation.PSTypeName]'AgyWinCredInterop').Type) {
    Add-Type -TypeDefinition $def
}
$bytes = [Convert]::FromBase64String('${b64}')
$blobPtr = [System.Runtime.InteropServices.Marshal]::AllocHGlobal($bytes.Length)
[System.Runtime.InteropServices.Marshal]::Copy($bytes, 0, $blobPtr, $bytes.Length)
$c = New-Object AgyWinCredInterop+CREDENTIAL
$c.Type = 1
$c.TargetName = '${TARGET_CREDENTIAL_NAME}'
$c.UserName = 'antigravity'
$c.CredentialBlobSize = $bytes.Length
$c.CredentialBlob = $blobPtr
$c.Persist = 2
$ok = [AgyWinCredInterop]::CredWrite([ref]$c, 0)
[System.Runtime.InteropServices.Marshal]::FreeHGlobal($blobPtr)
if ($ok) { Write-Output 'OK' } else { Write-Output 'FAIL' }
`;
    try {
      const out = await runPowerShell(script);
      return out.includes('OK');
    } catch {
      return false;
    }
  }

  if (process.platform === 'darwin') {
    try {
      await execFileAsync('security', [
        'add-generic-password',
        '-U',
        '-s',
        TARGET_CREDENTIAL_NAME,
        '-a',
        'antigravity',
        '-w',
        jsonStr,
      ]);
      return true;
    } catch {
      return false;
    }
  }

  try {
    const { spawn } = await import('node:child_process');
    const ok = await new Promise<boolean>((resolve) => {
      const child = spawn(
        'secret-tool',
        [
          'store',
          `--label=${TARGET_CREDENTIAL_NAME}`,
          'service',
          TARGET_CREDENTIAL_NAME,
          'username',
          'antigravity',
        ],
        { stdio: ['pipe', 'ignore', 'ignore'] },
      );
      child.on('error', () => resolve(false));
      child.on('close', (code) => resolve(code === 0));
      child.stdin.write(jsonStr, 'utf-8');
      child.stdin.end();
    });
    if (ok) {
      return true;
    }
  } catch {
    // Fallback below
  }

  try {
    const tokenPath = getStandaloneTokenFilePath();
    fs.mkdirSync(path.dirname(tokenPath), { recursive: true, mode: 0o700 });
    fs.writeFileSync(tokenPath, jsonStr, { encoding: 'utf-8', mode: 0o600 });
    return true;
  } catch {
    return false;
  }
}
