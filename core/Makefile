# IpabsCore tasks. On macOS, `deps` builds libgpod into .deps first.
BREW := $(shell command -v brew >/dev/null 2>&1 && brew --prefix)
export PKG_CONFIG_PATH := $(CURDIR)/.deps/lib/pkgconfig:$(BREW)/opt/libxml2/lib/pkgconfig:$(BREW)/lib/pkgconfig:$(PKG_CONFIG_PATH)

.PHONY: deps build test clean standin

deps:
	./scripts/build-libgpod.sh

build: deps
	swift build

test: deps
	swift test

clean:
	rm -rf .build

# Sets up a folder, or a mounted disk image, as an iPod: make standin POD=/Volumes/TestPod [MODEL=MB029]
standin: deps
	swift run ipod-standin "$(POD)" $(MODEL)
