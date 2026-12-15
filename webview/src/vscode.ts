import type { WebviewToExtensionMessage } from '../../src/shared/types';

interface VsCodeWebviewApi {
  postMessage(message: WebviewToExtensionMessage): void;
  getState<T>(): T | undefined;
  setState<T>(state: T): void;
}

declare function acquireVsCodeApi(): VsCodeWebviewApi;

let cachedApi: VsCodeWebviewApi | undefined;

export function getVsCodeApi(): VsCodeWebviewApi {
  if (!cachedApi) {
    cachedApi = acquireVsCodeApi();
  }
  return cachedApi;
}

export function postMessage(message: WebviewToExtensionMessage): void {
  getVsCodeApi().postMessage(message);
}
