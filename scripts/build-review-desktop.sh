#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"
REVIEW_OUT="$ROOT/tmp/ai/screenshot-review"
APP="$REVIEW_OUT/build/mac-arm64/Paseo Review.app"
INSTALLED="$HOME/Applications/Paseo Review.app"
SIGNER="$ROOT/scripts/sign-review-desktop.mjs"
REVIEW_REV="${PASEO_REVIEW_REV:-1}"
if ! [[ "$REVIEW_REV" =~ ^[1-9][0-9]*$ ]]; then
  echo "PASEO_REVIEW_REV must be a positive integer: $REVIEW_REV" >&2
  exit 2
fi
MODE="full"
SKIP_DEPS=0
while (($# > 0)); do
  case "$1" in
    --web-only) MODE="web-only" ;;
    --skip-deps) SKIP_DEPS=1 ;;
    *) echo "Usage: $0 [--web-only] [--skip-deps]" >&2; exit 2 ;;
  esac
  shift
done
if [[ "$MODE" == "full" && "$SKIP_DEPS" -eq 1 ]]; then
  echo "--skip-deps is only supported with --web-only" >&2
  exit 2
fi
case "$MODE" in
  full) node "$SIGNER" check ;;
  web-only) node "$SIGNER" verify "$INSTALLED" ;;
esac
if [[ -e "$APP" ]]; then
  echo "Resolve the existing staging bundle before building: $APP" >&2
  exit 1
fi
mkdir -p "$(dirname "$APP")"
if [[ "$MODE" == "web-only" ]]; then
  if [[ "$SKIP_DEPS" -eq 0 ]]; then
    npm run build:app-deps
  fi
else
  npm run build:app-deps:clean
fi
(cd packages/app && PASEO_WEB_PLATFORM=electron npm exec -- expo export --platform web)
node scripts/precompress-assets.mjs packages/app/dist
if [[ "$MODE" == "web-only" ]]; then
  cp -cR "$INSTALLED" "$APP"
  /usr/bin/rsync -a --delete --checksum packages/app/dist/ "$APP/Contents/Resources/app-dist/"
  node "$SIGNER" web "$APP"
  exit 0
fi
npm run build:server:clean
npm run build:main --workspace=@getpaseo/desktop
node --input-type=module - "$ROOT" "$REVIEW_REV" <<'JS'
import fs from "node:fs";
import path from "node:path";
const root = process.argv[2];
const reviewRev = process.argv[3];
const version = JSON.parse(fs.readFileSync(path.join(root, "package.json"))).version;
const config = {
  extends: path.join(root, "packages/desktop/electron-builder.yml"),
  appId: "sh.paseo.review",
  productName: "Paseo Review",
  executableName: "Paseo Review",
  protocols: [{ name: "Paseo Review agent link", schemes: ["paseo-review"] }],
  extraMetadata: { version: `${version}-review.${reviewRev}` },
  directories: { output: path.join(root, "tmp/ai/screenshot-review/build") },
  // The pinned local signer below handles nested binaries and checks the final app.
  mac: { identity: null, notarize: false, hardenedRuntime: false },
};
fs.writeFileSync(path.join(root, "tmp/ai/screenshot-review/electron-builder.json"), JSON.stringify(config, null, 2));
JS
(cd packages/desktop && CSC_IDENTITY_AUTO_DISCOVERY=false npm exec -- electron-builder --config "$REVIEW_OUT/electron-builder.json" --mac --arm64 --dir --publish never)
node "$SIGNER" full "$APP"
