import * as crypto from 'crypto';

/**
 * Generates the CSP nonce for the terminal webview's inline script tag.
 *
 * The webview HTML allows scripts by nonce only, so every load needs a fresh
 * unguessable value.
 */
export function generateNonce(): string {
  return crypto.randomBytes(16).toString('hex');
}
