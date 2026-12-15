#!/usr/bin/env bash
# Run from desktop/ on a disposable Mac. Only release mode creates upload assets.
set -euo pipefail
cd "$(dirname "$0")/.."
case "${1:-}" in
  test) options=(-c.mac.identity=null -c.mac.hardenedRuntime=false -c.mac.notarize=false) ;;
  release)
    : "${CSC_LINK:?}" "${CSC_KEY_PASSWORD:?}" "${APPLE_ID:?}" "${APPLE_TEAM_ID:?}" "${APPLE_APP_SPECIFIC_PASSWORD:?}"
    node scripts/check-version.cjs
    options=(-c.forceCodeSigning=true -c.mac.notarize=true -c.mac.hardenedRuntime=true)
    ;;
  *) echo 'Expected test or release' >&2; exit 2 ;;
esac
version=$(node -p "require('./package.json').version")
name="Plainhand-$version-mac-universal"
app=dist/mac-universal/Plainhand.app
node_modules/.bin/electron-builder --mac zip --universal --publish never -c.mac.icon=assets/icon.png "${options[@]}"
test -s "$app/Contents/Resources/app-update.yml"
test -s "dist/$name.zip"
# Electron Builder skips signing on pull requests. Sign only the local
# smoke-test bundle, without a certificate or access to release credentials.
if [[ $1 == test ]]; then
  codesign --force --deep --sign - --timestamp=none "$app"
  info=$(codesign -dv --verbose=4 "$app" 2>&1)
  grep -Fxq 'Signature=adhoc' <<<"$info"
fi
codesign --verify --deep --strict "$app"
lipo -verify_arch arm64 x86_64 "$app/Contents/MacOS/Plainhand"
if [[ $1 == release ]]; then
  info=$(codesign -dv --verbose=4 "$app" 2>&1)
  grep -q '^Authority=Developer ID Application:' <<<"$info"
  grep -Fxq "TeamIdentifier=$APPLE_TEAM_ID" <<<"$info"
  xcrun stapler validate "$app"
  spctl --assess --type execute "$app"
fi
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
mkdir "$work/image"
ditto "$app" "$work/image/Plainhand.app"
ln -s /Applications "$work/image/Applications"
dmg="dist/$name.dmg"
hdiutil create -volname Plainhand -srcfolder "$work/image" -format UDZO "$dmg"
hdiutil verify "$dmg"
if [[ $1 == release ]]; then
  xcrun notarytool submit "$dmg" --apple-id "$APPLE_ID" --team-id "$APPLE_TEAM_ID" --password "$APPLE_APP_SPECIFIC_PASSWORD" --wait
  xcrun stapler staple "$dmg"
  xcrun stapler validate "$dmg"
  unzip -tq "dist/$name.zip"
  node scripts/mac-metadata.cjs
fi
