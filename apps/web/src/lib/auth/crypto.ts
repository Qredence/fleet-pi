import {
  createCipheriv,
  createDecipheriv,
  createHmac,
  randomBytes,
  scryptSync,
} from "node:crypto"

const ALGORITHM = "aes-256-gcm"
const V1_IV_LENGTH = 16
const V2_IV_LENGTH = 12
const TAG_LENGTH = 16
const SALT_LENGTH = 16
const KEY_LENGTH = 32
const MAX_DERIVED_KEYS = 256
const MAX_MASTER_KEYS = 32

const V2_PREFIX = "v2"
const V2_AAD = Buffer.from(V2_PREFIX, "utf8")
const V2_MASTER_SALT = Buffer.from("fleet-pi:crypto:v2:master-salt", "utf8")
const V2_MASTER_INFO = Buffer.from("fleet-pi:crypto:v2:master-key\x01", "utf8")
const V2_RECORD_INFO = Buffer.from("fleet-pi:crypto:v2:record-key\x01", "utf8")
const HEX_PATTERN = /^[0-9a-f]+$/i

const derivedKeyCache = new Map<string, Buffer>()
const v2MasterKeyCache = new Map<string, Buffer>()
let cacheMacKey: Buffer | undefined

function getCacheMacKey(): Buffer {
  // Cache identifiers must not contain a reusable, unkeyed hash of the
  // encryption secret. This key is local to the isolate and never persisted.
  cacheMacKey ??= randomBytes(KEY_LENGTH)
  return cacheMacKey
}

/** RFC 5869 HKDF-SHA256 for 32-byte keys (L = HashLen, single expand block). */
function hkdfSha256(
  ikm: Buffer | string,
  salt: Buffer,
  infoWithCounter: Buffer
): Buffer {
  const prk = createHmac("sha256", salt).update(ikm).digest()
  return createHmac("sha256", prk).update(infoWithCounter).digest()
}

function getV2MasterKey(secret: string): Buffer {
  const cacheKey = createHmac("sha256", getCacheMacKey())
    .update(secret)
    .digest("hex")
  const cached = v2MasterKeyCache.get(cacheKey)
  if (cached) {
    v2MasterKeyCache.delete(cacheKey)
    v2MasterKeyCache.set(cacheKey, cached)
    return cached
  }
  const masterKey = hkdfSha256(secret, V2_MASTER_SALT, V2_MASTER_INFO)
  if (v2MasterKeyCache.size >= MAX_MASTER_KEYS) {
    const oldest = v2MasterKeyCache.keys().next().value
    if (oldest !== undefined) v2MasterKeyCache.delete(oldest)
  }
  v2MasterKeyCache.set(cacheKey, masterKey)
  return masterKey
}

function deriveV2RecordKey(secret: string, salt: Buffer): Buffer {
  const masterKey = getV2MasterKey(secret)
  return hkdfSha256(masterKey, salt, V2_RECORD_INFO)
}

function getV1DerivedKey(password: string, salt: Buffer): Buffer {
  const cacheKey = createHmac("sha256", getCacheMacKey())
    .update(salt)
    .update(password)
    .digest("hex")
  const cached = derivedKeyCache.get(cacheKey)
  if (cached) {
    derivedKeyCache.delete(cacheKey)
    derivedKeyCache.set(cacheKey, cached)
    return cached
  }
  const derived = scryptSync(password, salt, KEY_LENGTH)
  if (derivedKeyCache.size >= MAX_DERIVED_KEYS) {
    const oldest = derivedKeyCache.keys().next().value
    if (oldest !== undefined) derivedKeyCache.delete(oldest)
  }
  derivedKeyCache.set(cacheKey, derived)
  return derived
}

function parseHexBuffer(
  hex: string,
  expectedLength?: number
): Buffer | undefined {
  if (!hex || hex.length % 2 !== 0 || !HEX_PATTERN.test(hex)) {
    return undefined
  }
  const buf = Buffer.from(hex, "hex")
  if (expectedLength !== undefined && buf.length !== expectedLength) {
    return undefined
  }
  return buf
}

export function encryptString(text: string, secret: string): string {
  if (!text) return text

  const iv = randomBytes(V2_IV_LENGTH)
  const salt = randomBytes(SALT_LENGTH)
  const key = deriveV2RecordKey(secret, salt)

  const cipher = createCipheriv(ALGORITHM, key, iv)
  cipher.setAAD(V2_AAD)

  let encrypted = cipher.update(text, "utf8", "hex")
  encrypted += cipher.final("hex")

  const tag = cipher.getAuthTag()

  // Format: v2:salt:iv:tag:encryptedData
  return `${V2_PREFIX}:${salt.toString("hex")}:${iv.toString("hex")}:${tag.toString("hex")}:${encrypted}`
}

export function decryptString(
  encryptedText: string,
  secret: string
): string | null {
  if (!encryptedText) return null

  try {
    const parts = encryptedText.split(":")
    if (parts[0] === V2_PREFIX) {
      if (parts.length !== 5) return null
      const [, saltHex, ivHex, tagHex, dataHex] = parts
      const salt = parseHexBuffer(saltHex, SALT_LENGTH)
      const iv = parseHexBuffer(ivHex, V2_IV_LENGTH)
      const tag = parseHexBuffer(tagHex, TAG_LENGTH)
      if (!salt || !iv || !tag || !parseHexBuffer(dataHex)) return null

      const key = deriveV2RecordKey(secret, salt)
      const decipher = createDecipheriv(ALGORITHM, key, iv)
      decipher.setAAD(V2_AAD)
      decipher.setAuthTag(tag)

      let decrypted = decipher.update(dataHex, "hex", "utf8")
      decrypted += decipher.final("utf8")
      return decrypted
    }

    // Legacy v1 format: salt:iv:tag:encryptedData (scryptSync per salt)
    if (parts.length !== 4) return null

    const [saltHex, ivHex, tagHex, dataHex] = parts
    const salt = parseHexBuffer(saltHex, SALT_LENGTH)
    const iv = parseHexBuffer(ivHex, V1_IV_LENGTH)
    const tag = parseHexBuffer(tagHex, TAG_LENGTH)
    if (!salt || !iv || !tag || !parseHexBuffer(dataHex)) return null

    const key = getV1DerivedKey(secret, salt)

    const decipher = createDecipheriv(ALGORITHM, key, iv)
    decipher.setAuthTag(tag)

    let decrypted = decipher.update(dataHex, "hex", "utf8")
    decrypted += decipher.final("utf8")

    return decrypted
  } catch {
    // Return null if decryption fails (e.g., wrong secret or corrupted data)
    return null
  }
}
