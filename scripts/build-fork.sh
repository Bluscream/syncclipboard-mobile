#!/usr/bin/env bash
# Builds and signs the fork's release APKs into dist/, on the owner's PC in the `build-box` distrobox:
#   npm ci -> plugins -> expo prebuild -> Kotlin tests -> release APKs -> signing -> checks -> SHA256SUMS.
# Before a release, raise expo.version (<upstream>-fork.<n>) and expo.android.versionCode
# (<upstream version code> * 100 + <n>) in app.json. That keeps every fork build above upstream.
# KEYSTORE_PROPERTIES is the path of the signing config (storeFile, storePassword, keyAlias, keyPassword).
set -euo pipefail
IFS=$'\n\t'

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

if [[ ! -e /run/.containerenv && -z "${CONTAINER_ID:-}" ]]; then
    # Six cores: ninja ignores Gradle's worker limit, but it follows the CPU affinity.
    # KEYSTORE_PROPERTIES is only a path, but its name matches build-box-env's deny list.
    export BUILD_BOX_ENV_PASS="KEYSTORE_PROPERTIES"
    export BUILD_BOX_ENV_EXTRA="ANDROID_HOME NODE_BIN"
    exec build-box-env nice -n 15 distrobox enter build-box -- taskset -c 0-5 "$root/scripts/build-fork.sh"
fi

brew=/var/home/linuxbrew/.linuxbrew
props="${KEYSTORE_PROPERTIES:-$HOME/.config/android-keys/syncclipboard-mobile.properties}"
export ANDROID_HOME="${ANDROID_HOME:-$brew/share/android-commandlinetools}"
export JAVA_HOME=/usr/lib/jvm/java-21-openjdk-amd64
export CI=1 EXPO_NO_TELEMETRY=1
tools="$ANDROID_HOME/build-tools/36.0.0"

# Only node, npm and npx come from Homebrew (upstream builds with Node 26); compilers come from the box.
node_dir="$(mktemp -d)"
trap 'rm -rf "$node_dir"' EXIT
for tool in node npm npx; do
    ln -s "${NODE_BIN:-$brew/bin}/$tool" "$node_dir/$tool"
done
export PATH="$node_dir:$JAVA_HOME/bin:/usr/local/bin:/usr/bin:/bin"

prop() {
    sed -n "s/^$1=//p" "$props"
}
KS_PASS="$(prop storePassword)"
KEY_PASS="$(prop keyPassword)"
export KS_PASS KEY_PASS
: "${KS_PASS:?storePassword is missing in $props}"

cd "$root"
npm ci
npm run plugin:build
git diff --exit-code -- plugins/build
npm run prebuild:android -- --no-install --clean

gradle=(./gradlew "-Dorg.gradle.java.home=$JAVA_HOME" --no-daemon --max-workers=6 "-Dorg.gradle.jvmargs=-Xmx3g -XX:MaxMetaspaceSize=1g" "-Dkotlin.daemon.jvm.options=-Xmx1536m" --console=plain)
(
    cd android
    "${gradle[@]}" -I ../.github/gradle/local-unit-tests.gradle testLocalReleaseUnitTest
    "${gradle[@]}" -I ../scripts/hide-local-paths.gradle assembleRelease
)

version="$(node -p "require('./app.json').expo.version")"
rm -rf dist
mkdir dist
for abi in arm64-v8a armeabi-v7a x86_64 universal; do
    out="dist/SyncClipboard-$version-$abi.apk"
    # Gradle signs with the public React Native template key; apksigner replaces that signature.
    "$tools/zipalign" -P 16 -f 4 "android/app/build/outputs/apk/release/app-$abi-release.apk" "$out"
    "$tools/apksigner" sign --ks "$(prop storeFile)" --ks-key-alias "$(prop keyAlias)" \
        --ks-pass env:KS_PASS --key-pass env:KEY_PASS --v4-signing-enabled false "$out"
    "$tools/zipalign" -c -P 16 4 "$out"
    certs="$("$tools/apksigner" verify --print-certs "$out")"
    if grep -q "CN=Android Debug" <<<"$certs"; then
        echo "build-fork.sh: $out still has a debug signature" >&2
        exit 1
    fi
    # The APK's native libraries are stored uncompressed, so their strings are visible as they are.
    if grep -qaF -e "$root" -e "$HOME" "$out"; then
        echo "build-fork.sh: $out contains local paths" >&2
        exit 1
    fi
    badging="$("$tools/aapt2" dump badging "$out")"
    if grep -q "^application-debuggable" <<<"$badging"; then
        echo "build-fork.sh: $out is debuggable" >&2
        exit 1
    fi
done
(cd dist && sha256sum -- *.apk >SHA256SUMS && cat SHA256SUMS)
