#!/usr/bin/env bash
# Verify that the macOS app of a release build is signed, and notarized when
# asked (#1898).
#
# The packager turns a failed code signature into a warning and leaves the
# ad-hoc signature that Electron ships with. When the notarization is
# configured, it then stops the build. When it is not, nothing does, and the
# package step of the release workflow passes with an app that Gatekeeper
# refuses on the machine of a user. This script checks the app itself. The
# release workflow runs it before it uploads an artifact.
#
# Usage: scripts/verify-macos-signature.sh <path to the .app>
#   VERIFY_NOTARIZATION=1  also require a stapled notarization ticket
set -euo pipefail

app="${1:?usage: verify-macos-signature.sh <path to the .app>}"

if [[ ! -d "$app" ]]; then
  echo "::error::No app at $app. The signature cannot be checked."
  exit 1
fi

# The seal of each file of the bundle holds.
if ! codesign --verify --deep --strict --verbose=2 "$app"; then
  echo "::error::The code signature of $app does not verify."
  exit 1
fi

# An ad-hoc signature verifies too. The signature must be of a Developer ID
# Application certificate, which is the kind that Gatekeeper accepts for an app
# from outside the App Store.
details="$(codesign --display --verbose=4 "$app" 2>&1)"
if ! grep -q '^Authority=Developer ID Application: ' <<<"$details"; then
  echo "::error::$app is not signed with a Developer ID Application certificate."
  echo "$details"
  exit 1
fi

if [[ "${VERIFY_NOTARIZATION:-}" == "1" ]]; then
  # The notarize step staples the ticket to the app, so a missing ticket means
  # that the notarization did not finish. The check asks Apple for the ticket,
  # so try again after a fault of the network.
  validated=0
  for attempt in 1 2 3; do
    if xcrun stapler validate "$app"; then
      validated=1
      break
    fi
    if [[ "$attempt" -lt 3 ]]; then
      echo "The ticket check failed (attempt $attempt of 3). Trying again in 15 seconds."
      sleep 15
    fi
  done
  if [[ "$validated" -ne 1 ]]; then
    echo "::error::$app has no valid notarization ticket, or the lookup of the ticket failed 3 times."
    exit 1
  fi
fi

echo "The signature of $app verifies."
