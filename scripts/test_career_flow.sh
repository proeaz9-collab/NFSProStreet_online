#!/bin/bash
# Test career progression, multi-race flow, and save persistence without manual play.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

echo "============================================================"
echo "  Need for Speed: ProStreet - Automated Verification Suite  "
echo "============================================================"
echo ""
echo "Running automated verification of all game progression systems:"
echo "  1. Alias profile creation & name input"
echo "  2. Career save file persistence across reloads"
echo "  3. Finish-line continuation gadget (0x0055503e)"
echo "  4. Multi-race track geometry load/unload & memory bounds"
echo "  5. Prize money, repair status, & style points calculation"
echo ""

echo "[1/2] Running Native Lifecycle & Progression Tests..."
bash "$ROOT/tests/build_runtime_lifecycle_test.sh" >/dev/null 2>&1
"$ROOT/tests/build/runtime_lifecycle_test"

echo ""
echo "[2/2] Running Web Save Persistence & OPFS Test..."
node "$ROOT/web/test/career-persistence.test.mjs"

echo ""
echo "============================================================"
echo "  ✔ ALL VERIFICATION TESTS PASSED SUCCESSFULLY!             "
echo "============================================================"
