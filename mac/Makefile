# The menu-bar app. libgpod is built into ../core/.deps first (Homebrew has none).
BREW := $(shell command -v brew >/dev/null 2>&1 && brew --prefix)
export PKG_CONFIG_PATH := $(CURDIR)/../core/.deps/lib/pkgconfig:$(BREW)/opt/libxml2/lib/pkgconfig:$(BREW)/lib/pkgconfig:$(PKG_CONFIG_PATH)

.PHONY: deps build app dmg dev clean

deps:
	$(MAKE) -C ../core deps

build: deps
	swift build

# A release build in build/ipabs.app, and with dmg, build/ipabs.dmg.
app: deps
	./scripts/bundle.sh

dmg: deps
	./scripts/bundle.sh --dmg

# A debug build with its own bundle id, so its settings and sign-ins stay apart from a release's.
dev: deps
	CONFIG=debug BUNDLE_ID=com.mosattler.ipabs.dev ./scripts/bundle.sh
	open build/ipabs.app

clean:
	rm -rf .build build
