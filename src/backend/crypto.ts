import crypto from 'crypto';

// Runtime fallback secret if VAULT_SECRET is not provided in environment
const runtimeFallbackSecret = crypto.randomBytes(32).toString('hex');

function getVaultKey(): Buffer {
  const source = process.env.VAULT_SECRET && process.env.VAULT_SECRET.trim().length >= 16
    ? process.env.VAULT_SECRET.trim()
    : runtimeFallbackSecret;
  return crypto.scryptSync(source, 'nexus-connect-vault-v1', 32);
}

/**
 * Hash a password using scrypt with a unique 16-byte random salt.
 */
export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

/**
 * Verify a plaintext password against a stored scrypt hash using constant-time comparison.
 */
export function verifyPassword(password: string, storedHash: string): boolean {
  if (!storedHash || !storedHash.includes(':')) return false;
  const [salt, keyHex] = storedHash.split(':');
  if (!salt || !keyHex) return false;
  try {
    const keyBuf = Buffer.from(keyHex, 'hex');
    const derivedBuf = crypto.scryptSync(password, salt, 64);
    if (keyBuf.length !== derivedBuf.length) return false;
    return crypto.timingSafeEqual(keyBuf, derivedBuf);
  } catch {
    return false;
  }
}

/**
 * Encrypt sensitive credentials (SSH private keys, node passwords, tunnel passwords)
 * using AES-256-GCM before persisting to SQLite.
 */
export function encryptSecret(plaintext: string): string {
  if (!plaintext) return '';
  const key = getVaultKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('hex')}:${tag.toString('hex')}:${encrypted.toString('hex')}`;
}

/**
 * Decrypt a previously AES-256-GCM encrypted secret.
 */
export function decryptSecret(ciphertext: string | null | undefined): string {
  if (!ciphertext || !ciphertext.includes(':')) return '';
  const parts = ciphertext.split(':');
  if (parts.length !== 3) return '';
  try {
    const [ivHex, tagHex, dataHex] = parts;
    const key = getVaultKey();
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(ivHex, 'hex'));
    decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
    const decrypted = Buffer.concat([
      decipher.update(Buffer.from(dataHex, 'hex')),
      decipher.final(),
    ]);
    return decrypted.toString('utf8');
  } catch {
    return '';
  }
}

/**
 * Generate a cryptographically secure session or subscription token.
 */
export function generateSecureToken(bytes = 32): string {
  return crypto.randomBytes(bytes).toString('hex');
}

/**
 * Generate a strong ASCII-safe password compatible with Linux chpasswd & SSH clients.
 */
export function generateSafePassword(length = 12): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789@#%-_';
  const randomBytes = crypto.randomBytes(length);
  let out = '';
  for (let i = 0; i < length; i++) {
    out += alphabet[randomBytes[i] % alphabet.length];
  }
  return out;
}

/**
 * Compute SHA-256 hex digest (used for hashing one-time node enrollment tokens).
 */
export function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

/**
 * Generate a dedicated Ed25519 SSH keypair for control-plane-to-node authentication.
 * Produces a PKCS#8 PEM private key (natively supported by ssh2/node-ssh),
 * an RFC 8709 OpenSSH authorized_keys public key line, and its SHA256 fingerprint.
 */
export function generateEd25519SshKeyPair(comment = 'nexus-control-plane'): {
  privateKeyPem: string;
  publicKeyOpenSsh: string;
  fingerprint: string;
} {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const privateKeyPem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  const spkiDer = publicKey.export({ type: 'spki', format: 'der' }) as Buffer;
  // Last 32 bytes of Ed25519 SPKI DER are the raw public key bytes
  const rawPub = spkiDer.subarray(spkiDer.length - 32);

  const keyType = Buffer.from('ssh-ed25519', 'ascii');
  const lenType = Buffer.alloc(4);
  lenType.writeUInt32BE(keyType.length, 0);
  const lenKey = Buffer.alloc(4);
  lenKey.writeUInt32BE(rawPub.length, 0);

  const wireBlob = Buffer.concat([lenType, keyType, lenKey, rawPub]);
  const publicKeyOpenSsh = `ssh-ed25519 ${wireBlob.toString('base64')} ${comment}`;
  const fingerprint = `SHA256:${crypto
    .createHash('sha256')
    .update(wireBlob)
    .digest('base64')
    .replace(/=+$/, '')}`;

  return { privateKeyPem, publicKeyOpenSsh, fingerprint };
}

