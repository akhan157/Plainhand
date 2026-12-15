const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { version } = require('../package.json');
const folder = path.join(__dirname, '../dist');
const url = `Plainhand-${version}-mac-universal.zip`;
const bytes = fs.readFileSync(path.join(folder, url));
const sha512 = createHash('sha512').update(bytes).digest('base64');
fs.writeFileSync(path.join(folder, 'latest-mac.yml'), JSON.stringify({
  version, files: [{ url, sha512, size: bytes.length }], path: url, sha512, releaseDate: new Date().toISOString(),
}, null, 2));
