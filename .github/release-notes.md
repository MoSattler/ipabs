## Install

ipabs needs ffmpeg to convert music, and libgpod's libraries to write the iPod's database.

**macOS** (Apple Silicon, macOS 14 or newer)

```bash
brew install ffmpeg glib gdk-pixbuf libplist libxml2
```

Download `macos-arm64-ipabs.dmg` below and drag ipabs into Applications. ipabs is not code-signed, so macOS refuses a copy taken straight from the DMG until you run this once:

```bash
xattr -dr com.apple.quarantine /Applications/ipabs.app
```

**Linux** (x64, built on Ubuntu 24.04)

```bash
sudo apt install ffmpeg libgpod4t64
```

Download `linux-x64-ipabs-Setup.tar.gz` below, then:

```bash
tar -xzf linux-x64-ipabs-Setup.tar.gz -C /tmp && /tmp/installer
```

This installs ipabs into `~/.local/share` without root, adds it to the application menu and starts it.
