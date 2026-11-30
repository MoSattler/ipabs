#!/bin/sh
# Builds build/ipabs.app from this package, and with --dmg, build/ipabs.dmg.
# CONFIG (release or debug) and BUNDLE_ID pick the build; the version is package.json's,
# which release-please keeps.
set -eu
cd "$(dirname "$0")/.."

CONFIG=${CONFIG:-release}
BUNDLE_ID=${BUNDLE_ID:-com.mosattler.ipabs}
VERSION=$(sed -n 's/^[[:space:]]*"version": "\(.*\)",$/\1/p' ../package.json)

swift build -c "$CONFIG" --product ipabs
BIN=$(swift build -c "$CONFIG" --show-bin-path)

APP=build/ipabs.app
rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"
cp "$BIN/ipabs" "$APP/Contents/MacOS/ipabs"
cp Resources/AppIcon.icns "$APP/Contents/Resources/AppIcon.icns"
sed -e "s/BUNDLE_ID/$BUNDLE_ID/" -e "s/VERSION/$VERSION/g" Resources/Info.plist > "$APP/Contents/Info.plist"
# Ad hoc: the app isn't notarised, so a download needs "Open" from the context menu the first time.
codesign --force --sign - "$APP"
echo "Built $APP ($VERSION, $BUNDLE_ID)"

if [ "${1:-}" = "--dmg" ]; then
	STAGE=build/dmg
	rm -rf "$STAGE" build/ipabs.dmg
	mkdir -p "$STAGE"
	cp -R "$APP" "$STAGE/"
	ln -s /Applications "$STAGE/Applications"
	hdiutil create -volname ipabs -srcfolder "$STAGE" -format UDZO -o build/ipabs.dmg >/dev/null
	rm -rf "$STAGE"
	echo "Built build/ipabs.dmg"
fi
