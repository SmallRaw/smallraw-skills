#!/usr/bin/env bash
# usage-fetch.sh — Ultra-low-frequency fetcher for Antigravity CLI (/usage).
# Calls `agy --output-format json -p /usage` (0 LLM tokens) and caches buckets
# under $AGY_HUD_DIR/usage-cache.json.
#
# Guardrails:
#   - Global single data source across all agy instances / agents
#   - Recursion guard (AGY_HUD_IN_FETCH=1)
#   - Active hours window (default UTC+8 7:00–24:00)
#   - Minimum interval (default 7200s = 2h)
#   - Hard daily cap (default 9 fetches/day in Asia/Shanghai)
#   - Atomic lock directory with PID liveness check (60s stale expiry)
#   - Atomic temp-file writes (PID-suffixed) & lastGoodData preservation on error
#
# Usage: usage-fetch.sh [--force]
set -euo pipefail

# ── Recursion guard ───────────────────────────────────────────────────────────
[[ -n "${AGY_HUD_IN_FETCH:-}" ]] && exit 0

export PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:${PATH:-}"

FORCE=false
for arg in "$@"; do
  case "$arg" in
    --force|-f) FORCE=true ;;
  esac
done

# ── Paths ─────────────────────────────────────────────────────────────────────
HUD_DIR="${AGY_HUD_DIR:-$HOME/.gemini/antigravity-cli/hud}"
CONFIG_FILE="${AGY_HUD_CONFIG:-$HOME/.gemini/antigravity-cli/hud-config.json}"
CACHE_FILE="$HUD_DIR/usage-cache.json"
LAST_FETCH_FILE="$HUD_DIR/usage-last-fetch"
DAILY_COUNT_FILE="$HUD_DIR/usage-daily-count"
LOCK_DIR="$HUD_DIR/usage-fetch.lock"

mkdir -p "$HUD_DIR"

# ── Helpers ───────────────────────────────────────────────────────────────────
file_mtime() {
  local path="$1"
  if stat -f %m "$path" >/dev/null 2>&1; then
    stat -f %m "$path" 2>/dev/null || echo 0
  else
    stat -c %Y "$path" 2>/dev/null || echo 0
  fi
}

read_daily_count() {
  local today="$1"
  if [[ ! -f "$DAILY_COUNT_FILE" ]]; then
    echo 0
    return
  fi
  local saved_date="" saved_cnt=""
  read -r saved_date saved_cnt < "$DAILY_COUNT_FILE" 2>/dev/null || true
  if [[ "$saved_date" == "$today" && "$saved_cnt" =~ ^[0-9]+$ ]]; then
    echo "$saved_cnt"
  else
    echo 0
  fi
}

write_daily_count() {
  local today="$1"
  local count="$2"
  local tmp="${DAILY_COUNT_FILE}.tmp.$$"
  printf '%s %s\n' "$today" "$count" > "$tmp" && mv "$tmp" "$DAILY_COUNT_FILE"
}

write_last_fetch() {
  local ts="$1"
  local tmp="${LAST_FETCH_FILE}.tmp.$$"
  printf '%s\n' "$ts" > "$tmp" && mv "$tmp" "$LAST_FETCH_FILE"
}

write_error_cache() {
  local error_type="$1"
  local ts
  ts=$(date +%s)
  local tmp="${CACHE_FILE}.tmp.$$"
  local last_good=""
  if [[ -f "$CACHE_FILE" ]]; then
    last_good=$(jq -c '.lastGoodData // empty' "$CACHE_FILE" 2>/dev/null || true)
  fi

  if [[ -n "$last_good" && "$last_good" != "null" ]]; then
    jq -n --arg err "$error_type" --argjson now "$ts" --argjson lg "$last_good" \
      '{ error: $err, fetchedAt: $now, lastGoodData: $lg }' \
      > "$tmp"
  else
    jq -n --arg err "$error_type" --argjson now "$ts" \
      '{ error: $err, fetchedAt: $now }' \
      > "$tmp"
  fi
  mv "$tmp" "$CACHE_FILE"
  write_last_fetch "$ts"
}

resolve_agy_bin() {
  if [[ -n "${AGY_BIN:-}" && -x "${AGY_BIN}" ]]; then
    printf '%s\n' "$AGY_BIN"
    return 0
  fi
  local found=""
  found=$(command -v agy 2>/dev/null || true)
  if [[ -n "$found" && -x "$found" ]]; then
    printf '%s\n' "$found"
    return 0
  fi
  local candidate
  for candidate in \
    "/opt/homebrew/bin/agy" \
    "/usr/local/bin/agy" \
    "$HOME/.gemini/antigravity-cli/bin/agy" \
    "$HOME/.local/bin/agy"; do
    if [[ -x "$candidate" ]]; then
      printf '%s\n' "$candidate"
      return 0
    fi
  done
  return 1
}

# ── Load config ───────────────────────────────────────────────────────────────
cfg_refresh_sec=7200
cfg_max_daily=9
hour_start=7
hour_end=24

if [[ -f "$CONFIG_FILE" ]]; then
  eval "$(jq -r '
    @sh "cfg_refresh_sec=\(.refresh.usageRefreshSeconds // 7200)",
    @sh "cfg_max_daily=\(.refresh.maxDailyFetches // 9)",
    @sh "hour_start=\(.refresh.usageActiveHoursUTC8[0] // 7)",
    @sh "hour_end=\(.refresh.usageActiveHoursUTC8[1] // 24)"
  ' "$CONFIG_FILE" 2>/dev/null)" || true
fi

[[ "$cfg_refresh_sec" =~ ^[0-9]+$ ]] || cfg_refresh_sec=7200
[[ "$cfg_max_daily" =~ ^[0-9]+$ ]] || cfg_max_daily=9
[[ "$hour_start" =~ ^[0-9]+$ ]] || hour_start=7
[[ "$hour_end" =~ ^[0-9]+$ ]] || hour_end=24

# ── Rate-limit pre-checks (skipped with --force) ──────────────────────────────
now_ts=$(date +%s)
today_utc8=$(TZ=Asia/Shanghai date +%Y-%m-%d)

if ! $FORCE; then
  # 1. Active hours check (UTC+8, [start, end))
  current_hour=$((10#$(TZ=Asia/Shanghai date +%H)))
  if (( hour_start <= hour_end )); then
    if (( current_hour < hour_start || current_hour >= hour_end )); then
      exit 0
    fi
  else
    # Wrap-around window, e.g. [22, 6]
    if (( current_hour < hour_start && current_hour >= hour_end )); then
      exit 0
    fi
  fi

  # 2. Minimum interval check
  last_fetch=0
  [[ -f "$LAST_FETCH_FILE" ]] && last_fetch=$(cat "$LAST_FETCH_FILE" 2>/dev/null || echo 0)
  [[ "$last_fetch" =~ ^[0-9]+$ ]] || last_fetch=0
  if (( now_ts - last_fetch < cfg_refresh_sec )); then
    exit 0
  fi

  # 3. Hard daily cap check
  if (( cfg_max_daily <= 0 )); then
    exit 0
  fi
  daily_cnt=$(read_daily_count "$today_utc8")
  if (( daily_cnt >= cfg_max_daily )); then
    exit 0
  fi
fi

# ── Atomic concurrency lock (shared across all agy instances) ─────────────────
if ! mkdir "$LOCK_DIR" 2>/dev/null; then
  lock_pid=""
  [[ -f "$LOCK_DIR/pid" ]] && lock_pid=$(cat "$LOCK_DIR/pid" 2>/dev/null || true)
  lock_mtime=$(file_mtime "$LOCK_DIR")
  lock_age=$(( now_ts - lock_mtime ))
  # Never evict while the owning fetcher process is still alive (within 120s)
  if [[ "$lock_pid" =~ ^[0-9]+$ ]] && kill -0 "$lock_pid" 2>/dev/null && (( lock_age < 120 )); then
    exit 0
  fi
  if (( lock_age < 60 )); then
    exit 0
  fi
  rm -rf "$LOCK_DIR" 2>/dev/null || true
  mkdir "$LOCK_DIR" 2>/dev/null || exit 0
fi
printf '%s\n' "$$" > "$LOCK_DIR/pid" 2>/dev/null || true
trap 'rm -rf "$LOCK_DIR" 2>/dev/null || true' EXIT

# ── Re-check interval & daily cap under lock (avoid TOCTOU race) ─────────────
now_ts=$(date +%s)
if ! $FORCE; then
  last_fetch=0
  [[ -f "$LAST_FETCH_FILE" ]] && last_fetch=$(cat "$LAST_FETCH_FILE" 2>/dev/null || echo 0)
  [[ "$last_fetch" =~ ^[0-9]+$ ]] || last_fetch=0
  if (( now_ts - last_fetch < cfg_refresh_sec )); then
    exit 0
  fi
  daily_cnt=$(read_daily_count "$today_utc8")
  if (( daily_cnt >= cfg_max_daily )); then
    exit 0
  fi
  write_daily_count "$today_utc8" $(( daily_cnt + 1 ))
fi

# Stamp attempt time atomically so other agy instances won't spawn duplicates while agy runs
write_last_fetch "$now_ts"

# ── Locate and invoke agy ─────────────────────────────────────────────────────
if ! agy_bin=$(resolve_agy_bin); then
  write_error_cache "no-agy"
  exit 0
fi

raw_output=$(AGY_HUD_IN_FETCH=1 "$agy_bin" --output-format json --print-timeout 25s -p /usage </dev/null 2>/dev/null || true)

if [[ -z "$raw_output" ]]; then
  write_error_cache "empty"
  exit 0
fi

# Tolerate stray non-JSON preamble lines if any
json_payload="$raw_output"
if ! printf '%s\n' "$json_payload" | jq -e . >/dev/null 2>&1; then
  json_payload=$(printf '%s\n' "$raw_output" | grep -E '^\{' | tail -1 || true)
  if [[ -z "$json_payload" ]] || ! printf '%s\n' "$json_payload" | jq -e . >/dev/null 2>&1; then
    write_error_cache "parse"
    exit 0
  fi
fi

# Validate command result
cmd_status=$(printf '%s\n' "$json_payload" | jq -r '.status // ""' 2>/dev/null || true)
cmd_name=$(printf '%s\n' "$json_payload" | jq -r '.command.name // ""' 2>/dev/null || true)
if [[ "$cmd_status" != "SUCCESS" || "$cmd_name" != "usage" ]]; then
  write_error_cache "cmd-error"
  exit 0
fi

# ── Normalize buckets & write cache atomically ────────────────────────────────
finish_ts=$(date +%s)
parsed_cache=$(printf '%s\n' "$json_payload" | jq --argjson now "$finish_ts" '
  (.command.data.groups // []) as $groups |
  ([
    $groups[] |
    .name as $gname |
    (.buckets // [])[] |
    select(.id != null and (.remaining_fraction != null)) |
    {
      key: .id,
      value: {
        remaining_fraction: .remaining_fraction,
        reset_time: (.reset_time // null),
        window: (.window // null),
        group: $gname
      }
    }
  ] | from_entries) as $buckets |
  if ($buckets | length) == 0 then empty
  else {
    buckets: $buckets,
    fetchedAt: $now,
    lastGoodData: {
      buckets: $buckets,
      fetchedAt: $now
    }
  } end
' 2>/dev/null || true)

if [[ -z "$parsed_cache" ]]; then
  write_error_cache "no-buckets"
  exit 0
fi

tmp_cache="${CACHE_FILE}.tmp.$$"
printf '%s\n' "$parsed_cache" > "$tmp_cache" && mv "$tmp_cache" "$CACHE_FILE"
write_last_fetch "$finish_ts"
