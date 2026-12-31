#!/bin/bash
# Share the CLI's non-destructive launch and status checks.
exec node "$(dirname "$0")/../src/cli/index.js" launch --port "${1:-${TV_CDP_PORT:-${CDP_PORT:-9222}}}"
