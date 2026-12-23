import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';

/**
 * Pluggable secret store for zero-CLI API keys and OAuth tokens.
 * - In Electron Desktop mode, `encrypt`/`decrypt` are backed by Electron `safeStorage` (OS Keychain).
 * - In headless Node / dev mode, falls back to a local 0600 AES-256-GCM key file in `dataDir`.
 * - In unit tests, supports pure in-memory storage.
 */
export class SecretStore {
  constructor({ dataDir = null, encrypt = null, decrypt = null, memoryOnly = false } = {}) {
    this.dataDir = dataDir;
    this.encryptFn = encrypt;
    this.decryptFn = decrypt;
    this.memoryOnly = memoryOnly || !dataDir;
    this.memory = new Map();
    this.localKey = null;
  }

  get filePath() {
    return this.dataDir ? path.join(this.dataDir, 'secrets.enc.json') : null;
  }

  get keyPath() {
    return this.dataDir ? path.join(this.dataDir, 'secrets.key') : null;
  }

  async ensureLocalKey() {
    if (this.localKey) return this.localKey;
    try {
      const hex = (await readFile(this.keyPath, 'utf8')).trim();
      if (/^[0-9a-f]{64}$/.test(hex)) {
        this.localKey = Buffer.from(hex, 'hex');
        return this.localKey;
      }
    } catch {}
    await mkdir(this.dataDir, { recursive: true, mode: 0o700 });
    this.localKey = randomBytes(32);
    await writeFile(this.keyPath, this.localKey.toString('hex') + '\n', { mode: 0o600 });
    return this.localKey;
  }

  async seal(plaintext) {
    if (this.encryptFn) {
      const sealed = await this.encryptFn(String(plaintext));
      return { scheme: 'keychain', data: sealed };
    }
    const key = await this.ensureLocalKey();
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    const ct = Buffer.concat([cipher.update(String(plaintext), 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return { scheme: 'aes-256-gcm', iv: iv.toString('base64'), tag: tag.toString('base64'), data: ct.toString('base64') };
  }

  async unseal(entry) {
    if (!entry) return null;
    if (entry.scheme === 'keychain') {
      if (!this.decryptFn) throw new Error('Keychain decryption is unavailable outside the Desktop app.');
      return this.decryptFn(entry.data);
    }
    const key = await this.ensureLocalKey();
    const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(entry.iv, 'base64'));
    decipher.setAuthTag(Buffer.from(entry.tag, 'base64'));
    const pt = Buffer.concat([decipher.update(Buffer.from(entry.data, 'base64')), decipher.final()]);
    return pt.toString('utf8');
  }

  async loadRaw() {
    if (this.memoryOnly) return Object.fromEntries(this.memory);
    try {
      return JSON.parse(await readFile(this.filePath, 'utf8'));
    } catch {
      return {};
    }
  }

  async saveRaw(obj) {
    if (this.memoryOnly) {
      this.memory = new Map(Object.entries(obj));
      return;
    }
    await mkdir(this.dataDir, { recursive: true, mode: 0o700 });
    const tmp = `${this.filePath}.${randomBytes(6).toString('hex')}.tmp`;
    await writeFile(tmp, JSON.stringify(obj, null, 2) + '\n', { mode: 0o600 });
    await rename(tmp, this.filePath);
  }

  async set(name, value) {
    const cleanName = String(name ?? '').trim();
    if (!cleanName) throw new Error('Secret name is required.');
    const raw = await this.loadRaw();
    if (value === null || value === undefined || value === '') {
      delete raw[cleanName];
    } else {
      raw[cleanName] = this.memoryOnly ? { scheme: 'memory', data: String(value) } : await this.seal(String(value));
    }
    await this.saveRaw(raw);
  }

  async get(name) {
    const raw = await this.loadRaw();
    const entry = raw[name];
    if (!entry) return null;
    if (entry.scheme === 'memory') return entry.data;
    return this.unseal(entry);
  }

  async delete(name) {
    await this.set(name, null);
  }

  async listKeys() {
    const raw = await this.loadRaw();
    return Object.keys(raw).sort();
  }

  async has(name) {
    const raw = await this.loadRaw();
    return Object.hasOwn(raw, name);
  }

  backendLabel() {
    if (this.encryptFn) return 'OS Keychain (safeStorage)';
    if (this.memoryOnly) return 'Memory (test)';
    return 'Encrypted local vault (AES-256-GCM)';
  }
}
