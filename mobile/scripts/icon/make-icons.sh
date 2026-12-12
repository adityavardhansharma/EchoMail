#!/usr/bin/env bash
# Renders the Android launcher icon from the desktop icon (build/icon.svg): an adaptive icon whose background
# is the dark gradient and whose foreground is the envelope, inside the 66 dp safe zone. Needs rsvg-convert.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
res="$here/../../android/app/src/main/res"
for pair in mdpi:108 hdpi:162 xhdpi:216 xxhdpi:324 xxxhdpi:432; do
  d="${pair%%:*}"; px="${pair##*:}"
  mkdir -p "$res/mipmap-$d"
  for layer in background foreground monochrome; do
    rsvg-convert -w "$px" -h "$px" "$here/$layer.svg" -o "$res/mipmap-$d/ic_launcher_$layer.png"
  done
done
mkdir -p "$res/mipmap-anydpi-v26"
for name in ic_launcher ic_launcher_round; do
  cat > "$res/mipmap-anydpi-v26/$name.xml" <<XML
<?xml version="1.0" encoding="utf-8"?>
<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">
  <background android:drawable="@mipmap/ic_launcher_background" />
  <foreground android:drawable="@mipmap/ic_launcher_foreground" />
  <monochrome android:drawable="@mipmap/ic_launcher_monochrome" />
</adaptive-icon>
XML
done
echo "Launcher icons written to $res"
