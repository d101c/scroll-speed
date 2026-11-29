#!/usr/bin/env bash
# Try the helper right away from this checkout, without installing anything:
# asks for the one-time authorization if it is missing or older than this
# version, then rescales the mouse wheel, the touchpad and the pointing stick
# until Ctrl+C.
#
#   ./try-now.sh 0.5     half speed (the default)
#   ./try-now.sh 2       twice as fast
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")"
export PYTHONPATH="$PWD/helper/src"

factor="${1:-0.5}"
if ! python3 -m scroll_speed_helper probe | grep -q '"rule": "current"'; then
    echo "Asking for the one-time authorization (a udev rule)…"
    python3 -m scroll_speed_helper authorize
    sleep 1
fi
echo "Scroll speed ×$factor. Ctrl+C stops and gives the normal speed back."
exec python3 -m scroll_speed_helper run \
    --vertical "$factor" --touchpad "$factor" --pointingstick "$factor"
