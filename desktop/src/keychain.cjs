// The system keychain, through Electron safeStorage. On Linux without a keyring Electron
// falls back to a fixed password; that is not protection, so it counts as unavailable.
function createKeychain({ safeStorage, platform = process.platform }) {
  const available = async () => {
    if (platform === 'linux' && ['basic_text', 'unknown'].includes(safeStorage.getSelectedStorageBackend())) return false;
    return safeStorage.isAsyncEncryptionAvailable ? safeStorage.isAsyncEncryptionAvailable() : safeStorage.isEncryptionAvailable();
  };
  return {
    available,
    async encrypt(text) {
      if (typeof text !== 'string' || !await available()) throw new Error('The system keychain is not available.');
      return Buffer.from(await safeStorage.encryptStringAsync(text)).toString('base64');
    },
    async decrypt(sealed) {
      if (typeof sealed !== 'string' || !await available()) throw new Error('The system keychain is not available.');
      const opened = await safeStorage.decryptStringAsync(Buffer.from(sealed, 'base64'));
      return typeof opened === 'string' ? opened : opened.result;
    },
  };
}
module.exports = { createKeychain };
