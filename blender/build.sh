#!/bin/sh
# Builds the add-on's zip (blender/sploot-<version>.zip), to install in Blender with
# Edit > Preferences > Get Extensions > Install from Disk.
#
#   blender/build.sh            package what is in blender/sploot
#   blender/build.sh --refresh  first rewrite the presets and brush scans from the viewer's sources
#
# BLENDER names the Blender to use (default: the one on the PATH, or the macOS app).
set -e
here="$(cd "$(dirname "$0")" && pwd)"
blender="${BLENDER:-$(command -v blender || true)}"
[ -n "$blender" ] || blender="/Applications/Blender.app/Contents/MacOS/Blender"
if [ "$1" = "--refresh" ]; then
  (cd "$here/.." && node blender/tools/export-presets.mjs)
  "$blender" -b --factory-startup --python "$here/tools/bake_assets.py"
fi
"$blender" --command extension build --source-dir "$here/sploot" --output-dir "$here"
