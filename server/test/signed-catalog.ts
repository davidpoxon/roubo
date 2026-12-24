// The signed catalog of Roubo and its key ring, as the release pipeline makes
// them, with keys that a test generates.
import { generateKeyPairSync, sign, type KeyObject } from "node:crypto";
import type {
  KeyRingEntry,
  MarketplaceCatalogEntry,
  SignedKeyRing,
  SignedMarketplaceCatalog,
} from "@roubo/shared";
import { canonicalize } from "../lib/canonical-json.js";
import { fingerprintKeyId } from "../services/marketplace-integrity.js";
import { spkiPem } from "./catalog.js";

export interface CatalogKeys {
  rootPub: KeyObject;
  rootPriv: KeyObject;
  opPub: KeyObject;
  opPriv: KeyObject;
  keyId: string;
}

/** A new root key, and a new operational key that signs catalogs. */
export function makeKeys(): CatalogKeys {
  const root = generateKeyPairSync("ed25519");
  const op = generateKeyPairSync("ed25519");
  return {
    rootPub: root.publicKey,
    rootPriv: root.privateKey,
    opPub: op.publicKey,
    opPriv: op.privateKey,
    keyId: fingerprintKeyId(op.publicKey),
  };
}

function signed<T>(payload: T, key: KeyObject): { payload: T; signature: string } {
  const signature = sign(null, Buffer.from(canonicalize(payload), "utf8"), key).toString("base64");
  return { payload, signature };
}

/** The key ring with the operational key, which the root key signs. */
export function buildKeyRing(
  keys: CatalogKeys,
  status: "active" | "revoked" = "active",
): SignedKeyRing {
  const entries: KeyRingEntry[] = [
    { keyId: keys.keyId, publicKeyPem: spkiPem(keys.opPub), status },
  ];
  return signed({ keys: entries, generatedAt: "2026-06-28T00:00:00.000Z" }, keys.rootPriv);
}

/** The catalog with these entries, which the operational key signs. */
export function buildCatalog(
  keys: CatalogKeys,
  entries: MarketplaceCatalogEntry[],
  keyId = keys.keyId,
): SignedMarketplaceCatalog {
  const payload = { schemaVersion: 1, generatedAt: "2026-06-28T00:00:00.000Z", keyId, entries };
  return signed(payload, keys.opPriv);
}
