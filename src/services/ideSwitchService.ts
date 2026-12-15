import { spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as vscode from 'vscode';
import type { OAuthTokenInfo } from '../shared/types';
import { writeOsAntigravityCredential } from './osCredentialService';
import { ProtobufUtils } from './protobufUtils';

export interface IdeProductInfo {
  isIde: boolean;
  executablePath: string;
  processName: string;
  stateDbPath: string;
}

export function getIdeProductInfo(): IdeProductInfo {
  const homeDir = os.homedir();
  const appName = vscode.env.appName.toLowerCase();
  const execName = path.basename(process.execPath).toLowerCase();
  const isIde = appName.includes('antigravity') || execName.includes('antigravity');

  let dataPath = '';
  let processName = path.basename(process.execPath);
  const executablePath = process.execPath;

  if (process.platform === 'win32') {
    const appData = process.env.APPDATA || path.join(homeDir, 'AppData', 'Roaming');
    dataPath = path.join(appData, 'Antigravity IDE');
    if (!fs.existsSync(dataPath)) {
      const legacy = path.join(appData, 'Antigravity');
      if (fs.existsSync(legacy)) {
        dataPath = legacy;
      }
    }
  } else if (process.platform === 'darwin') {
    dataPath = path.join(homeDir, 'Library', 'Application Support', 'Antigravity IDE');
    if (!fs.existsSync(dataPath)) {
      dataPath = path.join(homeDir, 'Library', 'Application Support', 'Antigravity');
    }
  } else {
    const configHome = process.env.XDG_CONFIG_HOME || path.join(homeDir, '.config');
    dataPath = path.join(configHome, 'Antigravity IDE');
    if (!fs.existsSync(dataPath)) {
      dataPath = path.join(configHome, 'Antigravity');
    }
  }

  return {
    isIde,
    executablePath,
    processName,
    stateDbPath: path.join(dataPath, 'User', 'globalStorage', 'state.vscdb'),
  };
}

function getSqlAsmPath(context: vscode.ExtensionContext): string {
  const distPath = path.join(context.extensionPath, 'dist', 'sql-asm.js');
  if (fs.existsSync(distPath)) {
    return distPath;
  }
  const nodeModulesPath = path.join(
    context.extensionPath,
    'node_modules',
    'sql.js',
    'dist',
    'sql-asm.js',
  );
  if (fs.existsSync(nodeModulesPath)) {
    return nodeModulesPath;
  }
  return distPath;
}

function buildWorkerScript(): string {
  return `
const fs = require('fs');
const path = require('path');
const { execSync, spawn } = require('child_process');

const payloadPath = process.argv[2];
if (!payloadPath || !fs.existsSync(payloadPath)) {
  process.exit(1);
}

const payload = JSON.parse(fs.readFileSync(payloadPath, 'utf-8'));
const { dbPath, rows, executablePath, processName, sqlAsmPath } = payload;
const ownPid = process.pid;

function getOtherIdePids() {
  try {
    const safeName = String(processName || '').replace(/"/g, '');
    if (!safeName) return [];
    if (process.platform === 'win32') {
      const out = execSync('tasklist /FI "IMAGENAME eq ' + safeName + '" /FO CSV /NH', {
        encoding: 'utf-8',
        stdio: ['ignore', 'pipe', 'ignore'],
      });
      const pids = [];
      for (const line of out.split('\\n')) {
        const match = line.match(/^"([^"]+)","(\\d+)"/);
        if (match && match[1].toLowerCase() === safeName.toLowerCase()) {
          const pid = parseInt(match[2], 10);
          if (pid !== ownPid) pids.push(pid);
        }
      }
      return pids;
    }
    const out = execSync('pgrep -x "' + safeName + '" || true', {
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    return out.trim().split('\\n').map(p => parseInt(p, 10)).filter(p => !isNaN(p) && p !== ownPid);
  } catch {
    return [];
  }
}

async function waitForIdeExit(timeoutMs) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (getOtherIdePids().length === 0) return true;
    await new Promise(r => setTimeout(r, 400));
  }
  return false;
}

function closeRemaining(force) {
  for (const pid of getOtherIdePids()) {
    try {
      if (process.platform === 'win32') {
        execSync('taskkill /PID ' + pid + (force ? ' /F' : ''), { stdio: 'ignore', windowsHide: true });
      } else {
        process.kill(pid, force ? 'SIGKILL' : 'SIGTERM');
      }
    } catch {}
  }
}

async function waitForWalCheckpoint(targetDbPath, timeoutMs) {
  const walPath = targetDbPath + '-wal';
  const shmPath = targetDbPath + '-shm';
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (!fs.existsSync(walPath) && !fs.existsSync(shmPath)) return true;
    await new Promise(r => setTimeout(r, 250));
  }
  return false;
}

async function run() {
  let exited = await waitForIdeExit(10000);
  if (!exited) {
    closeRemaining(false);
    exited = await waitForIdeExit(6000);
  }
  if (!exited) {
    closeRemaining(true);
    await waitForIdeExit(3000);
  }

  await new Promise(r => setTimeout(r, 1000));
  await waitForWalCheckpoint(dbPath, 3000);

  const headerBuf = Buffer.alloc(16);
  const fd = fs.openSync(dbPath, 'r');
  try {
    fs.readSync(fd, headerBuf, 0, 16, 0);
  } finally {
    fs.closeSync(fd);
  }
  if (headerBuf.toString('utf8') !== 'SQLite format 3\\0') {
    throw new Error('Target state.vscdb failed SQLite header validation.');
  }

  const initSqlJs = require(sqlAsmPath);
  const SQL = await initSqlJs();
  const buffer = fs.readFileSync(dbPath);
  const db = new SQL.Database(buffer);

  try {
    try { fs.copyFileSync(dbPath, dbPath + '.bak'); } catch {}
    for (const { key, value } of rows) {
      if (value === null) {
        db.run('DELETE FROM ItemTable WHERE key = ?', [key]);
      } else {
        db.run('INSERT OR REPLACE INTO ItemTable (key, value) VALUES (?, ?)', [key, value]);
      }
    }
    const out = db.export();
    const tmpPath = dbPath + '.tmp';
    fs.writeFileSync(tmpPath, Buffer.from(out));
    try { if (fs.existsSync(dbPath + '-wal')) fs.unlinkSync(dbPath + '-wal'); } catch {}
    try { if (fs.existsSync(dbPath + '-shm')) fs.unlinkSync(dbPath + '-shm'); } catch {}
    fs.renameSync(tmpPath, dbPath);
  } finally {
    db.close();
  }

  try { fs.unlinkSync(payloadPath); } catch {}

  if (executablePath && fs.existsSync(executablePath)) {
    if (process.platform === 'win32') {
      const batPath = path.join(path.dirname(payloadPath), '.relaunch-antigravity.bat');
      const batLines = [
        '@echo off',
        'set ELECTRON_RUN_AS_NODE=',
        'start "" "' + executablePath + '"',
        'del "%~f0"',
      ];
      fs.writeFileSync(batPath, batLines.join('\\r\\n') + '\\r\\n', 'utf-8');
      const child = spawn('cmd.exe', ['/c', batPath], {
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
      });
      child.unref();
    } else {
      const envCopy = { ...process.env };
      delete envCopy.ELECTRON_RUN_AS_NODE;
      const child = spawn(executablePath, [], {
        detached: true,
        stdio: 'ignore',
        env: envCopy,
      });
      child.unref();
    }
  }

  await new Promise(r => setTimeout(r, 1500));
}

run().catch(() => process.exit(1));
`;
}

export async function performIdeAccountSwitchAndRelaunch(
  context: vscode.ExtensionContext,
  target: {
    email: string;
    name?: string;
    picture?: string;
    tokenInfo: OAuthTokenInfo;
  },
): Promise<void> {
  const product = getIdeProductInfo();
  if (!fs.existsSync(product.stateDbPath)) {
    throw new Error(`Antigravity state database not found at ${product.stateDbPath}`);
  }

  const sqlAsmPath = getSqlAsmPath(context);
  if (!fs.existsSync(sqlAsmPath)) {
    throw new Error(`Missing sql-asm.js at ${sqlAsmPath}. Please rebuild the extension.`);
  }

  try {
    await vscode.workspace.saveAll(false);
  } catch {
    // Best effort save before closing
  }

  // Update OS Credential Store (`gemini:antigravity`) used by `agy.exe --hub`
  const osCredOk = await writeOsAntigravityCredential(target.email, target.tokenInfo);
  if (!osCredOk) {
    throw new Error('Failed to update OS credential store (gemini:antigravity).');
  }

  const oauthTokenValue = ProtobufUtils.createUnifiedOAuthToken(
    target.tokenInfo.accessToken,
    target.tokenInfo.refreshToken,
    target.tokenInfo.expiryDateSeconds,
    target.tokenInfo.isGcpTos,
    target.email,
  );
  const userStatusValue = ProtobufUtils.createUnifiedUserStatus(target.email, target.name);

  const rows: Array<{ key: string; value: string | null }> = [
    { key: 'antigravityUnifiedStateSync.oauthToken', value: oauthTokenValue },
    { key: 'antigravityUnifiedStateSync.userStatus', value: userStatusValue },
    { key: 'antigravityOnboarding', value: 'true' },
    { key: 'jetski.onboarding.lastLoginUsername', value: target.email },
    {
      key: 'jetski.onboarding.lastLoginIsGcpTos',
      value: String(Boolean(target.tokenInfo.isGcpTos)),
    },
  ];

  if (target.picture) {
    rows.push({ key: 'antigravity.profileUrl', value: target.picture });
  }

  const storageDir = context.globalStorageUri.fsPath;
  fs.mkdirSync(storageDir, { recursive: true });

  const payloadPath = path.join(storageDir, '.switch-payload.json');
  const workerPath = path.join(storageDir, '.switch-worker.js');

  fs.writeFileSync(
    payloadPath,
    JSON.stringify(
      {
        dbPath: product.stateDbPath,
        rows,
        executablePath: product.executablePath,
        processName: product.processName,
        sqlAsmPath,
      },
      null,
      2,
    ),
    'utf-8',
  );
  fs.writeFileSync(workerPath, buildWorkerScript(), 'utf-8');

  const workerEnv = { ...process.env, ELECTRON_RUN_AS_NODE: '1' };
  const child = spawn(process.execPath, [workerPath, payloadPath], {
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
    cwd: storageDir,
    env: workerEnv,
  });
  child.unref();

  const commands = await vscode.commands.getCommands(true);
  if (commands.includes('workbench.action.quit')) {
    await vscode.commands.executeCommand('workbench.action.quit');
  } else {
    await vscode.commands.executeCommand('workbench.action.closeWindow');
  }
}
