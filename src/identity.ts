/**
 * Identity via the real Anoma App SDK (@anomaorg/anoma-app-sdk@2.0.1).
 *
 * Keyring generation and Pay Address encode/decode/validation run fully
 * locally in the browser — no backend, no credentials needed. This is the
 * same code path AnomaPay itself uses; a Pay Address created here is a real
 * AnomaPay address.
 */
import {
  createUserKeyring,
  getPayAddressFromKeyring,
  isValidPayAddress,
  decodePayAddress,
  encodePayAddress,
  type UserKeyring,
} from "@anomaorg/anoma-app-sdk";

export interface LocalIdentity {
  name: string;
  payAddress: string;
  /** Kept in memory only for the demo session; never persisted or sent. */
  keyring: UserKeyring;
}

export function createIdentity(name: string): LocalIdentity {
  const keyring = createUserKeyring();
  return { name, payAddress: getPayAddressFromKeyring(keyring), keyring };
}

export function validatePayAddress(address: string): boolean {
  if (!isValidPayAddress(address)) return false;
  // Round-trip check: decode -> encode must reproduce the address exactly.
  try {
    return encodePayAddress(decodePayAddress(address)) === address;
  } catch {
    return false;
  }
}
