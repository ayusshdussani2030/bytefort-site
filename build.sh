#!/bin/sh
# Builds rack3d.js (the 3D hero) from src/rack3d.js. Pinned versions in package.json.
set -eu
cd "$(dirname "$0")"
[ -d node_modules/three ] || npm ci --no-audit --no-fund
npx esbuild src/rack3d.js --bundle --format=esm --minify --target=es2020 --legal-comments=none \
  --banner:js="/* bytefort.xyz rack hero. Source: src/rack3d.js. Includes three.js (MIT, mrdoob and contributors). */" \
  --outfile=rack3d.js
