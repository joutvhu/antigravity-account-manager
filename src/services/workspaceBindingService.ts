import * as vscode from 'vscode';
import { normalizeEmail } from './accountStore';

const WORKSPACE_BINDINGS_KEY = 'antigravityAccountManager.workspaceBindings.v1';

export interface WorkspaceFolderRef {
  path: string;
  name: string;
}

export function normalizeWorkspacePath(
  fsPath: string,
  caseInsensitive = process.platform === 'win32',
): string {
  const trimmed = fsPath.trim();
  return caseInsensitive ? trimmed.toLowerCase() : trimmed;
}

export function getActiveWorkspaceFolder(): WorkspaceFolderRef | null {
  const folders = vscode.workspace.workspaceFolders;
  if (!folders || folders.length === 0) {
    return null;
  }
  return {
    path: folders[0].uri.fsPath,
    name: folders[0].name,
  };
}

export function getAllWorkspaceBindings(
  context: vscode.ExtensionContext,
): Record<string, string> {
  const raw = context.globalState.get<Record<string, string>>(WORKSPACE_BINDINGS_KEY);
  if (!raw || typeof raw !== 'object') {
    return {};
  }
  return { ...raw };
}

export function getBoundEmailForWorkspace(
  bindings: Record<string, string>,
  workspacePath: string,
): string | undefined {
  const key = normalizeWorkspacePath(workspacePath);
  const bound = bindings[key];
  return bound ? normalizeEmail(bound) : undefined;
}

export async function setActiveWorkspaceBinding(
  context: vscode.ExtensionContext,
  email: string | undefined,
): Promise<{ workspacePath: string; workspaceName: string; boundEmail?: string } | null> {
  const folder = getActiveWorkspaceFolder();
  if (!folder) {
    return null;
  }
  const key = normalizeWorkspacePath(folder.path);
  const bindings = getAllWorkspaceBindings(context);
  if (!email || !email.trim()) {
    delete bindings[key];
  } else {
    bindings[key] = normalizeEmail(email);
  }
  await context.globalState.update(WORKSPACE_BINDINGS_KEY, bindings);
  return {
    workspacePath: folder.path,
    workspaceName: folder.name,
    boundEmail: bindings[key],
  };
}

export async function clearWorkspaceBindingsForEmail(
  context: vscode.ExtensionContext,
  email: string,
): Promise<void> {
  const target = normalizeEmail(email);
  const bindings = getAllWorkspaceBindings(context);
  let changed = false;
  for (const [wsPath, boundEmail] of Object.entries(bindings)) {
    if (normalizeEmail(boundEmail) === target) {
      delete bindings[wsPath];
      changed = true;
    }
  }
  if (changed) {
    await context.globalState.update(WORKSPACE_BINDINGS_KEY, bindings);
  }
}
