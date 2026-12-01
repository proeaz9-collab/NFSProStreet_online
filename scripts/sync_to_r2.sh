#!/usr/bin/env bash
# scripts/sync_to_r2.sh
# Uploads prostreet.wasm, data-manifest.json, artifacts/, and game/ to Cloudflare R2 bucket
set -euo pipefail

BUCKET="${R2_BUCKET_NAME:-prostreet-game-assets}"

if [[ -z "${R2_ACCESS_KEY:-}" || -z "${R2_SECRET_KEY:-}" || -z "${R2_ENDPOINT:-}" ]]; then
  echo "Error: Missing R2 credentials. Please set the following environment variables:"
  echo "  export R2_ACCESS_KEY=\"<your_access_key_id>\""
  echo "  export R2_SECRET_KEY=\"<your_secret_access_key>\""
  echo "  export R2_ENDPOINT=\"https://<your_account_id>.r2.cloudflarestorage.com\""
  echo "Optional: export R2_BUCKET_NAME=\"prostreet-game-assets\" (default)"
  exit 1
fi

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

echo "=== 1. Checking and generating data-manifest.json ==="
if [[ ! -d "game" && ! -L "game" ]]; then
  echo "Warning: 'game/' directory not found in $ROOT."
  echo "If your game files are in another folder, create a symlink first:"
  echo "  ln -s /path/to/NFS_ProStreet game"
fi
node web/tools/mkmanifest.mjs --out out/data-manifest.json

RCLONE_BASE_FLAGS=(
  --s3-provider Cloudflare
  --s3-access-key-id "$R2_ACCESS_KEY"
  --s3-secret-access-key "$R2_SECRET_KEY"
  --s3-endpoint "$R2_ENDPOINT"
  --s3-no-check-bucket
  --progress
)

echo "=== 2. Uploading prostreet.wasm to R2 ==="
if [[ -f "out/wasm/prostreet.wasm" ]]; then
  rclone copyto out/wasm/prostreet.wasm ":s3:${BUCKET}/prostreet.wasm" "${RCLONE_BASE_FLAGS[@]}"
else
  echo "Error: out/wasm/prostreet.wasm not found. Build it with scripts/build_wasm.sh first."
  exit 1
fi

echo "=== 3. Uploading data-manifest.json to R2 ==="
rclone copyto out/data-manifest.json ":s3:${BUCKET}/data-manifest.json" "${RCLONE_BASE_FLAGS[@]}"

echo "=== 4. Uploading artifacts/ to R2 ==="
if [[ -d "artifacts" ]]; then
  rclone copy artifacts/ ":s3:${BUCKET}/artifacts/" "${RCLONE_BASE_FLAGS[@]}" --copy-links
fi

echo "=== 5. Uploading game assets including all Career Movies & Cutscenes (~8.7 GB) ==="
if [[ -d "game" || -L "game" ]]; then
  rclone copy game/ ":s3:${BUCKET}/game/" \
    "${RCLONE_BASE_FLAGS[@]}" \
    --copy-links \
    --transfers 8 \
    --exclude "Support/**" \
    --exclude "Redist/**" \
    --exclude "PB/**" \
    --include "nfsps.exe" \
    --include "nfs.exe" \
    --exclude "*.exe" \
    --exclude "*.dll" \
    --exclude "*.jpg" \
    --exclude "*.ico" \
    --exclude "*.conf" \
    --exclude "*.manifest" \
    --exclude "unins*" \
    --exclude "*_fr.*" \
    --exclude "*_ge.*" \
    --exclude "*_it.*" \
    --exclude "*_sp.*" \
    --exclude "*_ru.*" \
    --exclude "*_pl.*" \
    --exclude "*_nl.*"
else
  echo "Skipping game/ (directory not found). Make sure to upload game assets once linked."
fi

echo "=== All assets successfully synced to Cloudflare R2! ==="
