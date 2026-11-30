#!/usr/bin/env bash
# Trusted archive safety plus the exact checked-out project's protocol checks.
set -euo pipefail

if [[ $# != 1 ]]; then
  echo 'Usage: check-sub-app-archive.sh <source-root>' >&2
  exit 1
fi
helpers="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
before="$(python3 "$helpers/validate-sub-app-archive.py" "$1")"
(
  cd -- "$1"
  # No optional execution, downloaded checker or legacy-schema fallback.
  pnpm run check:portal-archive storage/exports/dist.tar.gz
)
# Project checks are application code: recheck safety and refuse changed bytes
# before staging, rather than trusting the archive after another source command.
after="$(python3 "$helpers/validate-sub-app-archive.py" "$1")"
if [[ "$before" != "$after" ]]; then
  echo '::error::The project archive check changed the archive or its identity.' >&2
  exit 1
fi
printf '%s\n' "$after"
