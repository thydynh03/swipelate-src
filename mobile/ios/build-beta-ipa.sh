#!/usr/bin/env bash
set -euo pipefail

if [[ "$(uname -s)" != Darwin ]]; then
  echo "This build requires macOS with Xcode." >&2
  exit 1
fi

endpoint="${SWIPELATE_BETA_URL:-https://mobile-beta-quick-translate-stats.request-desk.workers.dev}"
if [[ ! "$endpoint" =~ ^https://[a-zA-Z0-9.-]+$ ]]; then
  echo "Use an HTTPS Worker origin without a trailing slash." >&2
  exit 1
fi

cd "$(dirname "$0")/.."
flutter pub get
flutter build ios --config-only --release --no-codesign --dart-define="SWIPELATE_API=$endpoint"
pod install --project-directory=ios

build="$(pwd)/build/ios/beta"
xcodebuild -workspace ios/Runner.xcworkspace -scheme Runner -configuration Release \
  -sdk iphoneos -destination 'generic/platform=iOS' -derivedDataPath "$build" \
  CODE_SIGNING_ALLOWED=NO CODE_SIGNING_REQUIRED=NO "SWIPELATE_API_URL=$endpoint" build

app="$build/Build/Products/Release-iphoneos/Runner.app"
action="$app/PlugIns/TranslateAction.appex"
[[ -d "$action" ]]
[[ "$(plutil -extract SwipelateAPI raw "$action/Info.plist")" == "$endpoint" ]]

package_dir="$(mktemp -d "$build/package.XXXXXX")"
mkdir -p "$package_dir/Payload"
ditto "$app" "$package_dir/Payload/Runner.app"
artifact="$build/Swipelate-beta-unsigned.ipa"
ditto -c -k --keepParent "$package_dir/Payload" "$artifact"
echo "$artifact"

