const { safeStorage } = require('electron');

/**
 * OS Keychain encryption bridge backed by Electron's safeStorage
 * (macOS Keychain, Windows DPAPI, Linux Secret Service / kwallet).
 */
function createKeychainBridge() {
  const available = typeof safeStorage?.isEncryptionAvailable === 'function' && safeStorage.isEncryptionAvailable();
  if (!available) return null;
  return {
    encrypt(plaintext) {
      return safeStorage.encryptString(String(plaintext)).toString('base64');
    },
    decrypt(ciphertextBase64) {
      return safeStorage.decryptString(Buffer.from(String(ciphertextBase64), 'base64'));
    },
  };
}

module.exports = { createKeychainBridge };
