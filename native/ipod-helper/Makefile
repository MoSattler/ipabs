# Builds native/build/ipod-helper.
#
# macOS: run native/scripts/build-libgpod.sh first; it builds libgpod into native/deps.
# Linux: install your distro's libgpod development package (libgpod-dev on Debian and Ubuntu).

ROOT := $(abspath $(dir $(lastword $(MAKEFILE_LIST)))/../..)
OUT := $(ROOT)/native/build
CJSON := $(ROOT)/native/vendor/cjson

ifeq ($(shell uname),Darwin)
BREW := $(shell brew --prefix)
PKG_CONFIG := PKG_CONFIG_PATH=$(ROOT)/native/deps/lib/pkgconfig:$(BREW)/opt/libxml2/lib/pkgconfig:$(BREW)/lib/pkgconfig pkg-config
# libgpod is static here, so its own dependencies are linked in by name.
PACKAGES := libgpod-1.0 libplist-2.0 libxml-2.0 sqlite3 gmodule-2.0
EXTRA_LIBS := -lz
else
PKG_CONFIG := pkg-config
PACKAGES := libgpod-1.0
EXTRA_LIBS :=
endif

CFLAGS ?= -O2
CFLAGS += -std=gnu11 -Wall -Wextra -Wno-unused-parameter -Wno-deprecated-declarations
CFLAGS += $(shell $(PKG_CONFIG) --cflags $(PACKAGES)) -I$(CJSON)
LDLIBS := $(shell $(PKG_CONFIG) --libs $(PACKAGES)) $(EXTRA_LIBS)

$(OUT)/ipod-helper: main.c $(CJSON)/cJSON.c $(CJSON)/cJSON.h
	@mkdir -p $(OUT)
	$(CC) $(CFLAGS) -o $@ main.c $(CJSON)/cJSON.c $(LDLIBS)

clean:
	rm -f $(OUT)/ipod-helper

.PHONY: clean
