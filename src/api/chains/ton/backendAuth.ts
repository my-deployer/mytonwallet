import nacl from 'tweetnacl';

import { hexToBytes } from '../../common/utils';

// `MyTonWallet` is here for backward compatibility reasons
export const BACKEND_AUTH_SIGN_MESSAGE = new TextEncoder().encode('MyTonWallet_AuthToken_n6i0k4w8pb');

/**
 * Builds the backend auth token: the wallet key's Ed25519 signature over a constant message.
 * The signature is deterministic, so eager and lazy generation produce the same token.
 */
export function buildBackendAuthToken(secretKey: Uint8Array) {
  return Buffer.from(nacl.sign.detached(BACKEND_AUTH_SIGN_MESSAGE, secretKey)).toString('base64');
}

export function isBackendAuthTokenValid(authToken: string, publicKey: string) {
  try {
    const signature = new Uint8Array(Buffer.from(authToken, 'base64'));

    if (signature.length !== nacl.sign.signatureLength || Buffer.from(signature).toString('base64') !== authToken) {
      return false;
    }

    return nacl.sign.detached.verify(BACKEND_AUTH_SIGN_MESSAGE, signature, hexToBytes(publicKey));
  } catch {
    return false;
  }
}
