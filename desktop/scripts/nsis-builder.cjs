// Use a file argument so PowerShell cannot split a dotted -c option into a path.
const { build } = require('../package.json');
module.exports = {
  ...build,
  win: {
    ...build.win,
    signtoolOptions: {
      ...build.win.signtoolOptions,
      sign: './scripts/nsis-sign.cjs',
      signingHashAlgorithms: ['sha256'],
    },
  },
};
