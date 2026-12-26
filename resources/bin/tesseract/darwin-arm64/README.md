# Orbit macOS Apple Silicon (`darwin-arm64`) Bundled Tesseract Contract

This directory is the designated staging destination for the **relocatable macOS ARM64 Tesseract 5.x runtime** to be assembled on a native Apple Silicon (`arm64`) macOS build runner in **Phase 18, Step 18.6** and signed/notarized in **Step 18.7**.

> **Important:** No macOS binary payload is stored in Git or fabricated on Windows. The actual `arm64` Mach-O executable and dependent `.dylib` libraries MUST be assembled natively on Apple Silicon macOS (for example via Homebrew bottle/source on an `arm64` macOS runner, followed by `@loader_path` / `@executable_path` dylib relocation with `otool -L` and `install_name_tool`).

## Expected Runtime Layout (`darwin-arm64`)

When packaged into `Orbit.app/Contents/Resources/bin/tesseract/darwin-arm64/`:

- `tesseract` — ARM64 Mach-O executable (`file` reports `Mach-O 64-bit executable arm64`), `chmod 0755`
- `*.dylib` — All non-system dynamic libraries required by `tesseract` (e.g., `libtesseract.*.dylib`, `libleptonica.*.dylib`, image codec dylibs such as `libpng16`, `libjpeg`, `libtiff`, `libwebp`, `libopenjp2`, `libgif`, `libarchive`, etc.)
- `manifest.json` — Version, architecture (`arm64`), upstream source, license, and SHA-256 inventory generated during Step 18.6 assembly

## Relocation & Sandboxing Invariants

1. Zero references to `/opt/homebrew/...` or `/usr/local/...` remaining in `otool -L` output (all bundled dylibs rewritten to `@executable_path/<lib>` / `@loader_path/<lib>`).
2. Shared `eng.traineddata` and `ben.traineddata` continue to reside at `Orbit.app/Contents/Resources/tessdata/` (resolved via `TESSDATA_PREFIX`).
3. Applicable licenses continue to ship in `Orbit.app/Contents/Resources/licenses/` (`TESSERACT-LICENSE.txt`, `LEPTONICA-LICENSE.txt`, `TESSDATA-FAST-LICENSE.txt`, plus any codec library notices added during Step 18.6).
4. In Step 18.7, sign all `.dylib` files first, then the `tesseract` executable, then `Orbit.app` inside-out with Developer ID + Hardened Runtime (`codesign --verify --deep --strict`).
