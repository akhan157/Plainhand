#!/usr/bin/env bash
set -euo pipefail
rm -rf _site
mkdir -p _site/css
cp plainhand/web/landing.html _site/index.html
sed -i 's/<html lang="en">/<html lang="en" data-landing-view="website" data-static-site="true">/' _site/index.html
sed -i 's|href="/apple-touch-icon.png"|href="apple-touch-icon.png"|g' _site/index.html
sed -i '/<link rel="manifest" href="\/manifest\.webmanifest">/d' _site/index.html
cp plainhand/web/landing.js _site/landing.js
cp plainhand/web/css/landing.css _site/css/landing.css
cp plainhand/web/favicon.svg _site/favicon.svg
cp plainhand/web/apple-touch-icon.png _site/apple-touch-icon.png
cp docs/images/home-light.png _site/og-preview.png
cp -r plainhand/web/fonts _site/fonts
touch _site/.nojekyll
