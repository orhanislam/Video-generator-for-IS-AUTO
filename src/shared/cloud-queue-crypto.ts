/**
 * IS AUTO Varna — Zero-Token E2EE Cloud Queue Cryptography (ECDH P-256 + AES-256-GCM)
 *
 * Uses standard WebCrypto (`globalThis.crypto.subtle`) available natively in both iOS Safari 15+
 * and Node.js 20/22+ so iPhones can submit 60 FPS cloud render jobs (and encrypted media slices)
 * with ZERO GitHub tokens or API keys stored on the client device!
 */

export interface EncryptedCloudQueueMessage {
  k: "p256";
  id: string;
  ts: number;
  epk: string; // Ephemeral P-256 uncompressed public key (65 bytes, base64)
  iv: string; // 12-byte AES-GCM IV (base64)
  ct: string; // AES-256-GCM ciphertext + 16-byte auth tag (base64)
  sig?: string; // Optional HMAC-SHA256 sender authentication tag (base64)
}

function bytesToBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== "undefined") {
    return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("base64");
  }
  let bin = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
}

function base64ToBytes(b64: string): Uint8Array {
  if (typeof Buffer !== "undefined") {
    const buf = Buffer.from(b64, "base64");
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  }
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

function toExactArrayBuffer(u8: Uint8Array): ArrayBuffer {
  return u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength) as ArrayBuffer;
}

function buildSignatureSigningInput(
  msg: Pick<EncryptedCloudQueueMessage, "k" | "id" | "ts" | "epk" | "iv" | "ct">,
): Uint8Array {
  return new TextEncoder().encode(
    `${msg.k}|${msg.id}|${msg.ts}|${msg.epk}|${msg.iv}|${msg.ct}`,
  );
}

export async function computeCloudQueueEnvelopeSignature(
  msg: Pick<EncryptedCloudQueueMessage, "k" | "id" | "ts" | "epk" | "iv" | "ct">,
  authSecret: string,
): Promise<string> {
  const subtle = globalThis.crypto.subtle;
  const keyBytes = new TextEncoder().encode(authSecret);
  const hmacKey = await subtle.importKey(
    "raw",
    toExactArrayBuffer(keyBytes),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sigAb = await subtle.sign("HMAC", hmacKey, toExactArrayBuffer(buildSignatureSigningInput(msg)));
  return bytesToBase64(new Uint8Array(sigAb));
}

export async function verifyCloudQueueEnvelopeSignature(
  msg: EncryptedCloudQueueMessage,
  authSecret: string,
): Promise<boolean> {
  if (!authSecret || typeof msg.sig !== "string" || !msg.sig) return false;
  try {
    const expected = base64ToBytes(await computeCloudQueueEnvelopeSignature(msg, authSecret));
    const provided = base64ToBytes(msg.sig);
    if (expected.byteLength !== provided.byteLength || expected.byteLength === 0) return false;
    let diff = 0;
    for (let i = 0; i < expected.byteLength; i++) {
      diff |= expected[i] ^ provided[i];
    }
    return diff === 0;
  } catch {
    return false;
  }
}

async function deriveAes256GcmKey(
  sharedBits: ArrayBuffer,
  epkRaw: Uint8Array,
  usage: KeyUsage[],
): Promise<CryptoKey> {
  const sharedU8 = new Uint8Array(sharedBits);
  const material = new Uint8Array(sharedU8.byteLength + epkRaw.byteLength);
  material.set(sharedU8, 0);
  material.set(epkRaw, sharedU8.byteLength);
  const digest = await globalThis.crypto.subtle.digest("SHA-256", toExactArrayBuffer(material));
  return globalThis.crypto.subtle.importKey("raw", digest, { name: "AES-GCM" }, false, usage);
}

export async function encryptEnvelopeForCloudQueue<T extends { jobId: string }>(
  payload: T,
  serverPublicKeyB64: string,
  authSecret?: string,
): Promise<EncryptedCloudQueueMessage> {
  const subtle = globalThis.crypto.subtle;
  const serverPubRaw = base64ToBytes(serverPublicKeyB64);
  const serverPubKey = await subtle.importKey(
    "raw",
    toExactArrayBuffer(serverPubRaw),
    { name: "ECDH", namedCurve: "P-256" },
    false,
    [],
  );

  const ephKeyPair = await subtle.generateKey(
    { name: "ECDH", namedCurve: "P-256" },
    true,
    ["deriveBits"],
  );
  const epkRaw = new Uint8Array(await subtle.exportKey("raw", ephKeyPair.publicKey));
  const sharedBits = await subtle.deriveBits(
    { name: "ECDH", public: serverPubKey },
    ephKeyPair.privateKey,
    256,
  );

  const aesKey = await deriveAes256GcmKey(sharedBits, epkRaw, ["encrypt"]);
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const plainBytes = new TextEncoder().encode(JSON.stringify(payload));
  const cipherAb = await subtle.encrypt(
    { name: "AES-GCM", iv: toExactArrayBuffer(iv) },
    aesKey,
    toExactArrayBuffer(plainBytes),
  );

  const envelope: EncryptedCloudQueueMessage = {
    k: "p256",
    id: payload.jobId,
    ts: Date.now(),
    epk: bytesToBase64(epkRaw),
    iv: bytesToBase64(iv),
    ct: bytesToBase64(new Uint8Array(cipherAb)),
  };
  const cleanSecret = String(authSecret || "").trim();
  if (cleanSecret) {
    envelope.sig = await computeCloudQueueEnvelopeSignature(envelope, cleanSecret);
  }
  return envelope;
}

export async function decryptEnvelopeFromCloudQueue<T>(
  msg: EncryptedCloudQueueMessage,
  serverPrivateKeyJwkJson: string,
  opts?: { authSecret?: string; maxAgeMs?: number; maxFutureSkewMs?: number },
): Promise<T> {
  if (opts?.maxAgeMs && opts.maxAgeMs > 0) {
    const ts = Number(msg.ts || 0);
    const now = Date.now();
    const maxSkew = opts.maxFutureSkewMs ?? 10 * 60 * 1000;
    if (!Number.isFinite(ts) || ts <= 0 || now - ts > opts.maxAgeMs || ts - now > maxSkew) {
      throw new Error("Изтекъл или невалиден timestamp на E2EE облачната задача.");
    }
  }
  const cleanSecret = String(opts?.authSecret || "").trim();
  if (cleanSecret) {
    const validSig = await verifyCloudQueueEnvelopeSignature(msg, cleanSecret);
    if (!validSig) {
      throw new Error("Неаутентикирана E2EE облачна задача (невалиден HMAC подпис).");
    }
  }

  const subtle = globalThis.crypto.subtle;
  const privJwk = JSON.parse(serverPrivateKeyJwkJson) as JsonWebKey;
  const serverPrivKey = await subtle.importKey(
    "jwk",
    privJwk,
    { name: "ECDH", namedCurve: "P-256" },
    false,
    ["deriveBits"],
  );

  const epkRaw = base64ToBytes(msg.epk);
  const ephPubKey = await subtle.importKey(
    "raw",
    toExactArrayBuffer(epkRaw),
    { name: "ECDH", namedCurve: "P-256" },
    false,
    [],
  );

  const sharedBits = await subtle.deriveBits(
    { name: "ECDH", public: ephPubKey },
    serverPrivKey,
    256,
  );
  const aesKey = await deriveAes256GcmKey(sharedBits, epkRaw, ["decrypt"]);
  const iv = base64ToBytes(msg.iv);
  const ct = base64ToBytes(msg.ct);
  const plainAb = await subtle.decrypt(
    { name: "AES-GCM", iv: toExactArrayBuffer(iv) },
    aesKey,
    toExactArrayBuffer(ct),
  );

  return JSON.parse(new TextDecoder().decode(plainAb)) as T;
}

export function generateRandomMediaKeyB64(): string {
  const raw = globalThis.crypto.getRandomValues(new Uint8Array(32));
  return bytesToBase64(raw);
}

export async function encryptBinaryChunkAesGcm(
  plainBytes: Uint8Array,
  mediaKeyB64: string,
): Promise<Uint8Array> {
  const keyBytes = base64ToBytes(mediaKeyB64);
  if (keyBytes.byteLength !== 32) {
    throw new Error("Невалиден AES-256 медиен ключ (изискват се точно 32 байта).");
  }
  const key = await globalThis.crypto.subtle.importKey(
    "raw",
    toExactArrayBuffer(keyBytes),
    { name: "AES-GCM" },
    false,
    ["encrypt"],
  );
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const cipherAb = await globalThis.crypto.subtle.encrypt(
    { name: "AES-GCM", iv: toExactArrayBuffer(iv) },
    key,
    toExactArrayBuffer(plainBytes),
  );
  const cipherU8 = new Uint8Array(cipherAb);
  const packed = new Uint8Array(12 + cipherU8.byteLength);
  packed.set(iv, 0);
  packed.set(cipherU8, 12);
  return packed;
}

export async function decryptBinaryChunkAesGcm(
  packedBytes: Uint8Array,
  mediaKeyB64: string,
): Promise<Uint8Array> {
  if (packedBytes.byteLength < 28) {
    throw new Error("Повреден криптиран медиен пакет.");
  }
  const keyBytes = base64ToBytes(mediaKeyB64);
  if (keyBytes.byteLength !== 32) {
    throw new Error("Невалиден AES-256 медиен ключ (изискват се точно 32 байта).");
  }
  const key = await globalThis.crypto.subtle.importKey(
    "raw",
    toExactArrayBuffer(keyBytes),
    { name: "AES-GCM" },
    false,
    ["decrypt"],
  );
  const iv = packedBytes.subarray(0, 12);
  const ct = packedBytes.subarray(12);
  const plainAb = await globalThis.crypto.subtle.decrypt(
    { name: "AES-GCM", iv: toExactArrayBuffer(iv) },
    key,
    toExactArrayBuffer(ct),
  );
  return new Uint8Array(plainAb);
}
