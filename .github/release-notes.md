## Install

**macOS** (Apple Silicon, macOS 14 or newer). ipabs needs ffmpeg to convert music, and libgpod's libraries to write the iPod's database:

```bash
brew install ffmpeg glib gdk-pixbuf libplist libxml2
```

Download `macos-arm64-ipabs.dmg` below and drag ipabs into Applications. ipabs is not code-signed, so macOS refuses a copy taken straight from the DMG until you run this once:

```bash
xattr -dr com.apple.quarantine /Applications/ipabs.app
```

ipabs lives in the menu bar.
