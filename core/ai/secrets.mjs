// Sign-ins and API keys. Values are sealed by the operating system's keychain (Electron
// safeStorage in the desktop app) before they touch the disk. When no keychain is
// available, a value is kept in memory until Plainhand closes and the screen says so;
// it is never written in a form someone could read.
const NAME = /^[a-z][a-z0-9-]{1,40}$/;

// crypt: { available() -> bool, encrypt(text) -> base64, decrypt(base64) -> text }
export function createSecretStore({ storage, crypt }) {
  const memory = new Map();
  const file = name => { if (!NAME.test(name)) throw new Error('Bad secret name.'); return `secrets/${name}.json`; };
  const usable = async () => { try { return Boolean(crypt && await crypt.available()); } catch { return false; } };
  return {
    async set(name, value) {
      const target = file(name);
      if (!await usable()) { memory.set(name, value); return { saved: false }; }
      await storage.write(target, JSON.stringify({ version: 1, sealed: await crypt.encrypt(JSON.stringify(value)) }));
      memory.delete(name);
      return { saved: true };
    },
    async get(name) {
      if (memory.has(name)) return structuredClone(memory.get(name));
      const bytes = await storage.read(file(name));
      if (!bytes) return null;
      try { return JSON.parse(await crypt.decrypt(JSON.parse(bytes.toString('utf8')).sealed)); }
      // Sealed by another account or computer: unusable here, and never shown.
      catch { return null; }
    },
    async remove(name) { memory.delete(name); await storage.remove(file(name)); },
    async has(name) { return await this.get(name) !== null; },
    persistent: usable,
  };
}
