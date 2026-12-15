import * as net from 'node:net';

const DEFAULT_LEASE_PORT = 43129;

/**
 * Acquires a transient TCP lease on localhost so only one open IDE window
 * performs background quota checks or displays auto-switch prompts at a time.
 */
export async function acquireCrossWindowLease(
  port = DEFAULT_LEASE_PORT,
): Promise<(() => void) | null> {
  const server = net.createServer((socket) => socket.destroy());
  const acquired = await new Promise<boolean>((resolve) => {
    server.once('error', () => resolve(false));
    server.listen(port, '127.0.0.1', () => resolve(true));
  });
  if (!acquired) {
    return null;
  }
  server.unref();
  let released = false;
  return () => {
    if (released) {
      return;
    }
    released = true;
    try {
      server.close();
    } catch {
      // Ignore close errors
    }
  };
}
