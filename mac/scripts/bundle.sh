#!/bin/sh
# Builds build/ipabs.app from this package, and with --dmg, build/ipabs.dmg.
# CONFIG (release or debug) and BUNDLE_ID pick the build; the version is package.json's,
# which release-please keeps.
#
# DEVELOPER_ID, a "Developer ID Application: …" identity in the keychain, signs the app and
# the DMG for distribution; without it, the app is signed ad hoc. NOTARY_KEY (an App Store
# Connect API key's .p8 file), NOTARY_KEY_ID and NOTARY_ISSUER also have Apple notarize the
# DMG, and staple the ticket to it. The release workflow sets them all.
set -eu
cd "$(dirname "$0")/.."

CONFIG=${CONFIG:-release}
BUNDLE_ID=${BUNDLE_ID:-com.mosattler.ipabs}
VERSION=$(sed -n 's/^[[:space:]]*"version": "\(.*\)",$/\1/p' ../package.json)
IDENTITY=${DEVELOPER_ID:--}

swift build -c "$CONFIG" --product ipabs
BIN=$(swift build -c "$CONFIG" --show-bin-path)

APP=build/ipabs.app
rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"
cp "$BIN/ipabs" "$APP/Contents/MacOS/ipabs"
cp Resources/AppIcon.icns "$APP/Contents/Resources/AppIcon.icns"
sed -e "s/BUNDLE_ID/$BUNDLE_ID/" -e "s/VERSION/$VERSION/g" Resources/Info.plist > "$APP/Contents/Info.plist"
# With the hardened runtime and a timestamp, as notarization requires (an ad hoc signature
# gets no timestamp). The entitlement lets the app load Homebrew's libraries, which aren't
# signed by the same team.
codesign --force --options runtime --timestamp --entitlements Resources/ipabs.entitlements --sign "$IDENTITY" "$APP"
echo "Built $APP ($VERSION, $BUNDLE_ID, ${DEVELOPER_ID:-signed ad hoc})"

if [ "${1:-}" = "--dmg" ]; then
	DMG=build/ipabs.dmg
	STAGE=build/dmg
	rm -rf "$STAGE" "$DMG"
	mkdir -p "$STAGE"
	cp -R "$APP" "$STAGE/"
	ln -s /Applications "$STAGE/Applications"
	hdiutil create -volname ipabs -srcfolder "$STAGE" -format UDZO -o "$DMG" >/dev/null
	rm -rf "$STAGE"
	if [ -n "${DEVELOPER_ID:-}" ]; then
		codesign --timestamp --sign "$DEVELOPER_ID" "$DMG"
	fi
	if [ -n "${NOTARY_KEY:-}" ]; then
		xcrun notarytool submit "$DMG" --key "$NOTARY_KEY" --key-id "$NOTARY_KEY_ID" --issuer "$NOTARY_ISSUER" --wait
		xcrun stapler staple "$DMG"
	fi
	echo "Built $DMG"
fi
