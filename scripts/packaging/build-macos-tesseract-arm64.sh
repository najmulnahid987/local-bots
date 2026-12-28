#!/usr/bin/env bash
# Native macOS Apple Silicon (darwin-arm64) Tesseract 5.5.5 + Leptonica 1.87.0 builder
# Stages a self-contained, relocatable runtime into resources/bin/tesseract/darwin-arm64/
# using @executable_path / @loader_path (zero Homebrew runtime dependency).
#
# Must be executed natively on macOS arm64.

set -euo pipefail

TESSERACT_VERSION="5.5.5"
TESSERACT_COMMIT_SHA="4292f6890aa86ef64eba32090358f40f69dd6d28"
TESSERACT_REPO_URL="https://github.com/tesseract-ocr/tesseract.git"

LEPTONICA_VERSION="1.87.0"
LEPTONICA_TARBALL_URL="https://github.com/DanBloomberg/leptonica/releases/download/${LEPTONICA_VERSION}/leptonica-${LEPTONICA_VERSION}.tar.gz"
LEPTONICA_TARBALL_SHA256="c73363397f96eb1295602bf44d708a994ad42046c791bf03ea0505d829bdb6a7"

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "${SCRIPT_DIR}/../.." && pwd)"
STAGE_DIR="${PROJECT_ROOT}/resources/bin/tesseract/darwin-arm64"
TESSDATA_DIR="${PROJECT_ROOT}/resources/tessdata"
WORK_ROOT="${RUNNER_TEMP:-/tmp}/orbit-tesseract-arm64-build"
PREFIX_DIR="${WORK_ROOT}/install-prefix"
SRC_DIR="${WORK_ROOT}/src"

cleanup() {
  rm -rf "${WORK_ROOT}"
}
trap cleanup EXIT

if [[ "$(uname -s)" != "Darwin" ]] || [[ "$(uname -m)" != "arm64" ]]; then
  echo "ERROR: build-macos-tesseract-arm64.sh must run natively on macOS arm64 (got $(uname -s)/$(uname -m))." >&2
  exit 1
fi

for cmd in git curl shasum cmake ninja pkg-config otool install_name_tool lipo file codesign brew node; do
  if ! command -v "${cmd}" >/dev/null 2>&1; then
    echo "ERROR: Missing required build tool: ${cmd}" >&2
    exit 1
  fi
done

echo "==> Installing pinned native build dependencies via Homebrew"
HOMEBREW_NO_AUTO_UPDATE=1 brew install \
  cmake ninja pkg-config libpng jpeg-turbo libtiff webp openjpeg giflib libarchive

BREW_PREFIX="$(brew --prefix)"
CMAKE_PREFIX_PATHS="${PREFIX_DIR};${BREW_PREFIX};${BREW_PREFIX}/opt/jpeg-turbo;${BREW_PREFIX}/opt/libarchive"
PKG_CONFIG_PATHS="${PREFIX_DIR}/lib/pkgconfig:${BREW_PREFIX}/opt/jpeg-turbo/lib/pkgconfig:${BREW_PREFIX}/opt/libarchive/lib/pkgconfig:${BREW_PREFIX}/lib/pkgconfig"

rm -rf "${WORK_ROOT}"
mkdir -p "${PREFIX_DIR}" "${SRC_DIR}"

echo "==> Downloading and verifying Leptonica ${LEPTONICA_VERSION}"
LEPTONICA_TGZ="${SRC_DIR}/leptonica-${LEPTONICA_VERSION}.tar.gz"
curl -fsSL --retry 3 "${LEPTONICA_TARBALL_URL}" -o "${LEPTONICA_TGZ}"
echo "${LEPTONICA_TARBALL_SHA256}  ${LEPTONICA_TGZ}" | shasum -a 256 -c -
tar -xzf "${LEPTONICA_TGZ}" -C "${SRC_DIR}"

export PKG_CONFIG_PATH="${PKG_CONFIG_PATHS}"
cmake -S "${SRC_DIR}/leptonica-${LEPTONICA_VERSION}" -B "${SRC_DIR}/build-leptonica" -G Ninja \
  -DCMAKE_BUILD_TYPE=Release \
  -DCMAKE_INSTALL_PREFIX="${PREFIX_DIR}" \
  -DCMAKE_PREFIX_PATH="${CMAKE_PREFIX_PATHS}" \
  -DCMAKE_OSX_ARCHITECTURES=arm64 \
  -DCMAKE_OSX_DEPLOYMENT_TARGET=11.0 \
  -DBUILD_SHARED_LIBS=ON \
  -DBUILD_PROG=OFF \
  -DSW_BUILD=OFF
cmake --build "${SRC_DIR}/build-leptonica" --parallel
cmake --install "${SRC_DIR}/build-leptonica"

echo "==> Cloning and verifying Tesseract ${TESSERACT_VERSION} (${TESSERACT_COMMIT_SHA})"
git clone --depth 1 --branch "${TESSERACT_VERSION}" "${TESSERACT_REPO_URL}" "${SRC_DIR}/tesseract"
ACTUAL_SHA="$(git -C "${SRC_DIR}/tesseract" rev-parse HEAD)"
if [[ "${ACTUAL_SHA}" != "${TESSERACT_COMMIT_SHA}" ]]; then
  echo "ERROR: Tesseract tag ${TESSERACT_VERSION} resolved to ${ACTUAL_SHA}, expected ${TESSERACT_COMMIT_SHA}" >&2
  exit 1
fi

cmake -S "${SRC_DIR}/tesseract" -B "${SRC_DIR}/build-tesseract" -G Ninja \
  -DCMAKE_BUILD_TYPE=Release \
  -DCMAKE_INSTALL_PREFIX="${PREFIX_DIR}" \
  -DCMAKE_PREFIX_PATH="${CMAKE_PREFIX_PATHS}" \
  -DCMAKE_OSX_ARCHITECTURES=arm64 \
  -DCMAKE_OSX_DEPLOYMENT_TARGET=11.0 \
  -DBUILD_SHARED_LIBS=ON \
  -DBUILD_TRAINING_TOOLS=OFF \
  -DENABLE_LTO=OFF \
  -DDISABLED_LEGACY_ENGINE=OFF \
  -DUSE_SYSTEM_ICU=ON \
  -DCMAKE_INSTALL_RPATH="" \
  -DCMAKE_BUILD_WITH_INSTALL_RPATH=OFF
cmake --build "${SRC_DIR}/build-tesseract" --parallel
cmake --install "${SRC_DIR}/build-tesseract"

echo "==> Staging clean relocatable darwin-arm64 payload into ${STAGE_DIR}"
mkdir -p "${STAGE_DIR}"
find "${STAGE_DIR}" -mindepth 1 -maxdepth 1 ! -name 'README.md' -exec rm -rf {} +

cp -f "${PREFIX_DIR}/bin/tesseract" "${STAGE_DIR}/tesseract"
chmod 0755 "${STAGE_DIR}/tesseract"

# Recursively resolve non-system Mach-O dylib dependencies
STAGE_DIR="${STAGE_DIR}" PREFIX_DIR="${PREFIX_DIR}" BREW_PREFIX="${BREW_PREFIX}" node -e '
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");

const stageDir = process.env.STAGE_DIR;
const prefixLib = path.join(process.env.PREFIX_DIR, "lib");
const brewPrefix = process.env.BREW_PREFIX;
const searchRoots = [prefixLib, path.join(brewPrefix, "lib"), path.join(brewPrefix, "opt")];

function isSystemLib(dep) {
  return dep.startsWith("/System/") || dep.startsWith("/usr/lib/");
}

function getDeps(machoPath) {
  const out = execFileSync("otool", ["-L", machoPath], { encoding: "utf8" });
  const lines = out.split(/\r?\n/).slice(1);
  const deps = [];
  for (const line of lines) {
    const m = /^\s+([^\s]+)\s+\(/.exec(line);
    if (m) deps.push(m[1]);
  }
  return deps;
}

function resolveDepFile(dep, originDir) {
  if (dep.startsWith("@rpath/")) {
    const rel = dep.slice("@rpath/".length);
    for (const root of [originDir, ...searchRoots]) {
      const candidate = path.join(root, rel);
      if (fs.existsSync(candidate)) return fs.realpathSync(candidate);
    }
  } else if (dep.startsWith("@loader_path/") || dep.startsWith("@executable_path/")) {
    const rel = dep.replace(/^@(?:loader_path|executable_path)\//, "");
    const candidate = path.join(originDir, rel);
    if (fs.existsSync(candidate)) return fs.realpathSync(candidate);
  } else if (fs.existsSync(dep)) {
    return fs.realpathSync(dep);
  }
  throw new Error(`Unable to resolve non-system Mach-O dependency: ${dep}`);
}

const copiedByBasename = new Map();
const queue = [{ pathInStage: path.join(stageDir, "tesseract"), originDir: path.join(process.env.PREFIX_DIR, "bin"), isExe: true }];

while (queue.length > 0) {
  const current = queue.shift();
  const deps = getDeps(current.pathInStage);
  for (const dep of deps) {
    if (isSystemLib(dep)) continue;
    const baseName = path.basename(dep);
    // Avoid overwriting/self-looping LC_ID_DYLIB entry when same basename
    const stagedTarget = path.join(stageDir, baseName);
    if (!copiedByBasename.has(baseName)) {
      const resolvedSrc = resolveDepFile(dep, current.originDir);
      fs.copyFileSync(resolvedSrc, stagedTarget);
      fs.chmodSync(stagedTarget, 0o755);
      copiedByBasename.set(baseName, resolvedSrc);
      queue.push({ pathInStage: stagedTarget, originDir: path.dirname(resolvedSrc), isExe: false });
    }
    const newRef = current.isExe ? `@executable_path/${baseName}` : `@loader_path/${baseName}`;
    execFileSync("install_name_tool", ["-change", dep, newRef, current.pathInStage], { stdio: "inherit" });
  }
  if (!current.isExe) {
    const ownBase = path.basename(current.pathInStage);
    execFileSync("install_name_tool", ["-id", `@loader_path/${ownBase}`, current.pathInStage], { stdio: "inherit" });
  }
}
console.log(`Staged ${copiedByBasename.size} non-system dylib dependencies.`);
'

echo "==> Refreshing local arm64 ad-hoc Mach-O CDHash (required by XNU after install_name_tool; no cert/entitlements)"
for macho in "${STAGE_DIR}"/*.dylib "${STAGE_DIR}/tesseract"; do
  codesign --force --sign - "${macho}"
done

echo "==> Auditing Mach-O architectures and dynamic library references"
file "${STAGE_DIR}/tesseract" | grep -q "Mach-O 64-bit executable arm64"
if [[ "$(lipo -archs "${STAGE_DIR}/tesseract")" != "arm64" ]]; then
  echo "ERROR: Expected arm64 single-arch binary, got: $(lipo -archs "${STAGE_DIR}/tesseract")" >&2
  exit 1
fi

for macho in "${STAGE_DIR}/tesseract" "${STAGE_DIR}"/*.dylib; do
  if otool -L "${macho}" | grep -E "(/opt/homebrew|/usr/local|${WORK_ROOT})" >/dev/null; then
    echo "ERROR: Unrelocated host path detected in ${macho}:" >&2
    otool -L "${macho}" >&2
    exit 1
  fi
done

echo "==> Capturing licenses & generating provenance manifest"
mkdir -p "${STAGE_DIR}/licenses"
cp -f "${SRC_DIR}/tesseract/LICENSE" "${STAGE_DIR}/licenses/TESSERACT-LICENSE.txt"
cp -f "${SRC_DIR}/leptonica-${LEPTONICA_VERSION}/leptonica-license.txt" "${STAGE_DIR}/licenses/LEPTONICA-LICENSE.txt"

BREW_CODEC_JSON="$(brew list --versions libpng jpeg-turbo libtiff webp openjpeg giflib libarchive | awk '{printf "{\"name\":\"%s\",\"version\":\"%s\"}\n", $1, $2}' | paste -sd, -)"

STAGE_DIR="${STAGE_DIR}" \
TESSERACT_VERSION="${TESSERACT_VERSION}" \
TESSERACT_COMMIT_SHA="${TESSERACT_COMMIT_SHA}" \
LEPTONICA_VERSION="${LEPTONICA_VERSION}" \
LEPTONICA_TARBALL_SHA256="${LEPTONICA_TARBALL_SHA256}" \
BREW_CODEC_JSON="[${BREW_CODEC_JSON}]" \
node -e '
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");

const stageDir = process.env.STAGE_DIR;
const files = fs.readdirSync(stageDir)
  .filter((name) => name === "tesseract" || name.endsWith(".dylib"))
  .sort()
  .map((name) => {
    const full = path.join(stageDir, name);
    const buf = fs.readFileSync(full);
    return {
      name,
      sizeBytes: buf.length,
      sha256: crypto.createHash("sha256").update(buf).digest("hex")
    };
  });

const manifest = {
  target: "darwin-arm64",
  provenanceStatus: "NATIVE_CI_COMPILED_UNSIGNED",
  tesseract: {
    version: process.env.TESSERACT_VERSION,
    commitSha: process.env.TESSERACT_COMMIT_SHA,
    sourceUrl: "https://github.com/tesseract-ocr/tesseract.git",
    license: "Apache-2.0"
  },
  leptonica: {
    version: process.env.LEPTONICA_VERSION,
    tarballSha256: process.env.LEPTONICA_TARBALL_SHA256,
    sourceUrl: `https://github.com/DanBloomberg/leptonica/releases/download/${process.env.LEPTONICA_VERSION}/leptonica-${process.env.LEPTONICA_VERSION}.tar.gz`,
    license: "BSD-2-Clause"
  },
  homebrewBuildDeps: JSON.parse(process.env.BREW_CODEC_JSON),
  signingNote: "Relocated arm64 Mach-O files hold linker-equivalent ad-hoc CDHash only for execution; Developer ID signing occurs in Step 18.7.",
  artifacts: files
};
fs.writeFileSync(path.join(stageDir, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n");
'

echo "==> Verifying staged macOS ARM64 Tesseract execution & English/Bengali OCR"
env -i PATH="/usr/bin:/bin" TESSDATA_PREFIX="${TESSDATA_DIR}" "${STAGE_DIR}/tesseract" --version
LANGS_OUTPUT="$(env -i PATH="/usr/bin:/bin" TESSDATA_PREFIX="${TESSDATA_DIR}" "${STAGE_DIR}/tesseract" --list-langs)"
echo "${LANGS_OUTPUT}"
echo "${LANGS_OUTPUT}" | grep -qx "eng"
echo "${LANGS_OUTPUT}" | grep -qx "ben"

echo "==> Native macOS ARM64 Tesseract staging complete."
