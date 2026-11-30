#!/bin/sh
# Builds libgpod as a static library into core/.deps, for the CGpod module.
#
# macOS only. Homebrew has no libgpod, so this builds Debian's version: the
# last upstream release (0.8.3) with the patches that keep it building against
# today's libplist and compilers. On Linux, install your distro's libgpod
# development package instead (libgpod-dev on Debian and Ubuntu).
#
# Needs: brew install glib gdk-pixbuf libplist libxml2 sqlite intltool pkgconf
set -eu

if [ "$(uname)" != Darwin ]; then
	exit 0
fi

VERSION=0.8.3
DEBIAN_REVISION=24
MIRROR=http://deb.debian.org/debian/pool/main/libg/libgpod
ORIG=libgpod_${VERSION}.orig.tar.bz2
ORIG_SHA256=638a7959d04e95f1e62abad02bd33702e4e8dfef98485ac7d9d50395c37e955d
PATCHES=libgpod_${VERSION}-${DEBIAN_REVISION}.debian.tar.xz
PATCHES_SHA256=157292286d51d5b1d705aec79cfbd92b9c42df6a76f4d5a11416500902365a7a

CORE=$(cd "$(dirname "$0")/.." && pwd)
DEPS="$CORE/.deps"
WORK="$CORE/.build/libgpod"

if [ -f "$DEPS/lib/libgpod.a" ]; then
	echo "libgpod is already built in $DEPS"
	exit 0
fi

rm -rf "$WORK"
mkdir -p "$WORK/download" "$WORK/src" "$WORK/pkgconfig"

cd "$WORK/download"
curl -fsSL -o "$ORIG" "$MIRROR/$ORIG"
curl -fsSL -o "$PATCHES" "$MIRROR/$PATCHES"
echo "$ORIG_SHA256  $ORIG" | shasum -a 256 -c -
echo "$PATCHES_SHA256  $PATCHES" | shasum -a 256 -c -

tar xjf "$ORIG" -C "$WORK/src"
SRC="$WORK/src/libgpod-$VERSION"
tar xJf "$PATCHES" -C "$SRC"

# Debian's patches, all but the one that edits configure.ac: applying that one
# would mean regenerating configure. The libplist.pc alias below does its job.
for patch in $(cat "$SRC/debian/patches/series"); do
	case "$patch" in 0007-*) continue ;; esac
	patch -d "$SRC" -p1 -s < "$SRC/debian/patches/$patch"
done

# libgpod asks pkg-config for "libplist"; libplist 2.x installs "libplist-2.0".
BREW=$(brew --prefix)
cp "$BREW/opt/libplist/lib/pkgconfig/libplist-2.0.pc" "$WORK/pkgconfig/libplist.pc"
PKG_CONFIG_PATH="$WORK/pkgconfig:$BREW/opt/libxml2/lib/pkgconfig:$BREW/lib/pkgconfig"
export PKG_CONFIG_PATH

cd "$SRC"
# The oldest macOS the app runs on, so the linker doesn't warn about each object.
export MACOSX_DEPLOYMENT_TARGET=14.0
# intltool's check needs XML::Parser, which macOS's perl has and Homebrew's lacks.
INTLTOOL_PERL=/usr/bin/perl ./configure \
	--prefix="$DEPS" \
	--enable-static --disable-shared \
	--disable-udev --disable-pygobject --disable-nls \
	--without-hal --without-libimobiledevice --without-python --without-mono \
	CFLAGS="-O2 -Wno-implicit-function-declaration -Wno-int-conversion -Wno-incompatible-pointer-types -Wno-deprecated-declarations"
make -C src -j"$(sysctl -n hw.ncpu)"
make -C src install
make install-pkgconfigDATA

# The library is static, so whatever links it needs libgpod's own dependencies
# too. They go on the Libs line, where SwiftPM's pkg-config lookup finds them.
PC="$DEPS/lib/pkgconfig/libgpod-1.0.pc"
EXTRA=$(pkg-config --libs libplist-2.0 libxml-2.0 sqlite3 gmodule-2.0)
sed -i '' "s|^Libs: .*|Libs: -L\${libdir} -lgpod $EXTRA -lz|" "$PC"

echo "libgpod built into $DEPS"
