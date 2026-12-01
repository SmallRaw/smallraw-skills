#!/usr/bin/env bash
# statusline.sh — Stacked quota status line for Antigravity CLI (agy).
# Designed for `"stack_with_default": true`: renders a single clean quota line
# (5h & 7d bars + reset countdown) beneath agy's built-in status line.
#
# Hybrid data strategy (single shared source across all agy instances / agents):
#   1. Reads native `stdin.quota` first (real-time, zero external calls).
#   2. If the active model group's 5h or weekly bucket is missing, reads the
#      global shared cache $AGY_HUD_DIR/usage-cache.json and triggers
#      usage-fetch.sh in the background under strict global low-frequency guards
#      (default: 2h interval, max 9 fetches/day, UTC+8 7:00–24:00, atomic lock).
#
# All runtime state lives under $AGY_HUD_DIR (default ~/.gemini/antigravity-cli/hud).
# Nothing is ever written into the project workspace.

# ── Recursion guard ───────────────────────────────────────────────────────────
[[ -n "${AGY_HUD_IN_FETCH:-}" ]] && exit 0

export PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:${PATH:-}"

command -v jq >/dev/null 2>&1 || exit 0

input=$(cat 2>/dev/null || true)
[[ -z "$input" ]] && input='{}'

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
HUD_DIR="${AGY_HUD_DIR:-$HOME/.gemini/antigravity-cli/hud}"
CONFIG_FILE="${AGY_HUD_CONFIG:-$HOME/.gemini/antigravity-cli/hud-config.json}"
USAGE_CACHE="$HUD_DIR/usage-cache.json"
LAST_FETCH_FILE="$HUD_DIR/usage-last-fetch"
DAILY_COUNT_FILE="$HUD_DIR/usage-daily-count"
LOCK_DIR="$HUD_DIR/usage-fetch.lock"

# ── Load config ───────────────────────────────────────────────────────────────
cfg_source="hybrid"
cfg_showGroupLabel="true"
cfg_percentMode="used"
cfg_usageRefresh=7200
cfg_maxDaily=9
cfg_hourStart=7
cfg_hourEnd=24

if [[ -f "$CONFIG_FILE" ]]; then
  eval "$(jq -r '
    @sh "cfg_source=\(.quota.source // "hybrid")",
    @sh "cfg_showGroupLabel=\(if .quota.showGroupLabel == false then "false" else "true" end)",
    @sh "cfg_percentMode=\(.quota.showPercentMode // "used")",
    @sh "cfg_usageRefresh=\(.refresh.usageRefreshSeconds // 7200)",
    @sh "cfg_maxDaily=\(.refresh.maxDailyFetches // 9)",
    @sh "cfg_hourStart=\(.refresh.usageActiveHoursUTC8[0] // 7)",
    @sh "cfg_hourEnd=\(.refresh.usageActiveHoursUTC8[1] // 24)"
  ' "$CONFIG_FILE" 2>/dev/null)" || true
fi

[[ "$cfg_usageRefresh" =~ ^[0-9]+$ ]] || cfg_usageRefresh=7200
[[ "$cfg_maxDaily" =~ ^[0-9]+$ ]] || cfg_maxDaily=9
[[ "$cfg_hourStart" =~ ^[0-9]+$ ]] || cfg_hourStart=7
[[ "$cfg_hourEnd" =~ ^[0-9]+$ ]] || cfg_hourEnd=24

# ── Load cache JSON safely ────────────────────────────────────────────────────
cache_json='null'
if [[ -f "$USAGE_CACHE" ]]; then
  maybe_cache=$(jq -c 'select(type == "object")' "$USAGE_CACHE" 2>/dev/null || true)
  [[ -n "$maybe_cache" ]] && cache_json="$maybe_cache"
fi

# ── Merge stdin.quota + cache and render in a single jq pass ──────────────────
now_ts=$(date +%s)
eval "$(printf '%s\n' "$input" | jq -r \
  --argjson cache "$cache_json" \
  --arg source "$cfg_source" \
  --arg show_label "$cfg_showGroupLabel" \
  --arg pct_mode "$cfg_percentMode" \
  --argjson now "$now_ts" '
  def valid_bucket:
    if type == "object" and (.disabled != true) and (.remaining_fraction | type == "number") then .
    else null end;

  def reset_secs:
    if (.reset_in_seconds | type == "number") and .reset_in_seconds > 0 then
      (.reset_in_seconds | floor)
    elif (.reset_time | type == "string") and (.reset_time != "") then
      ((.reset_time | sub("\\.[0-9]+"; "") | sub("\\+00:00$"; "Z") | (try fromdateiso8601 catch 0))) as $ep |
      if $ep <= 86400 then 0
      else (($ep - $now) | floor | if . > 0 then . else 0 end)
      end
    else 0 end;

  def fmt_dur($s):
    if $s <= 0 then ""
    elif $s < 60 then "<1m"
    elif $s < 3600 then "\($s / 60 | floor)m"
    elif $s < 86400 then "\($s / 3600 | floor)h\(($s % 3600) / 60 | floor)m"
    else "\($s / 86400 | floor)d \(($s % 86400) / 3600 | floor)h"
    end;

  def bucket_pct($mode):
    if $mode == "remaining" then
      ((.remaining_fraction * 100) | if . < 0 then 0 elif . > 100 then 100 else round end)
    else
      (((1 - .remaining_fraction) * 100) | if . < 0 then 0 elif . > 100 then 100 else round end)
    end;

  def render_bar($b; $window; $mode):
    ($b | bucket_pct($mode)) as $pct |
    (if $mode == "remaining" then
       if $pct <= 0 then "\u001b[31m"
       elif $pct <= 20 then "\u001b[35m"
       else "\u001b[34m" end
     else
       if $pct >= 100 then "\u001b[31m"
       elif $pct >= 80 then "\u001b[35m"
       else "\u001b[34m" end
     end) as $c |
    (($pct * 10 / 100) | floor | if . > 10 then 10 elif . < 0 then 0 else . end) as $f |
    (10 - $f) as $e |
    ([range($f)] | map("█") | join("")) as $bf |
    ([range($e)] | map("░") | join("")) as $be |
    ($b | reset_secs) as $rs |
    (fmt_dur($rs)) as $dur |
    (if $dur != "" then " \($dur)/\($window)" else " \($window)" end) as $t |
    $c + $bf + "\u001b[0m\u001b[2m" + $be + "\u001b[0m " + $c + "\($pct)%\u001b[0m" +
    "\u001b[2m" + $t + "\u001b[0m";

  # Detect active model group
  ((.model.display_name // .model.id // "") | ascii_downcase) as $m |
  (if ($m | test("claude|gpt|opus|sonnet|haiku|\\bo1\\b|\\bo3\\b|\\bo4\\b|codex"))
   then { prefix: "3p", label: "Claude/GPT" }
   else { prefix: "gemini", label: "Gemini" }
   end) as $grp |

  ("\($grp.prefix)-5h") as $id5 |
  ("\($grp.prefix)-weekly") as $id7 |

  # Native stdin.quota buckets
  ((.quota // {})[$id5] | valid_bucket) as $s5 |
  ((.quota // {})[$id7] | valid_bucket) as $s7 |

  # Cached buckets (fall back to lastGoodData on error)
  (if $cache == null then null
   elif ($cache.error and $cache.lastGoodData) then $cache.lastGoodData
   elif $cache.error then null
   else $cache end) as $csrc |
  ((($csrc.buckets // {})[$id5]) | valid_bucket) as $c5 |
  ((($csrc.buckets // {})[$id7]) | valid_bucket) as $c7 |

  # Resolve buckets according to source mode
  (if $source == "stdin-only" then
     { b5: $s5, b7: $s7, need_fetch: false }
   elif $source == "usage-cmd" then
     { b5: $c5, b7: $c7, need_fetch: true }
   else
     { b5: ($s5 // $c5), b7: ($s7 // $c7), need_fetch: (($s5 == null) or ($s7 == null)) }
   end) as $res |

  # Error suffix only when cache/fetcher was actually needed
  (if ($res.need_fetch and ($cache != null) and (($cache.error // null) != null))
   then " \u001b[2m✗ \($cache.error)\u001b[0m"
   else "" end) as $err_suffix |

  (if $show_label == "true" then "\u001b[2m\($grp.label)\u001b[0m  " else "" end) as $prefix |

  (
    if ($res.b5 == null and $res.b7 == null) then
      if ($res.need_fetch and ($cache != null) and (($cache.error // null) != null)) then
        "\u001b[2mquota ✗ \($cache.error)\u001b[0m"
      else
        ""
      end
    else
      (if $res.b5 != null then ($res.b5 | bucket_pct($pct_mode)) else null end) as $p5 |
      (if $res.b7 != null then ($res.b7 | bucket_pct($pct_mode)) else null end) as $p7 |
      (if $pct_mode == "remaining" then
         (($p5 != null and $p5 <= 0) or ($p7 != null and $p7 <= 0))
       else
         (($p5 != null and $p5 >= 100) or ($p7 != null and $p7 >= 100))
       end) as $limit |
      if $limit then
        (if ($p5 != null and (($pct_mode == "remaining" and $p5 <= 0) or ($pct_mode != "remaining" and $p5 >= 100)))
         then $res.b5 else $res.b7 end) as $lb |
        (fmt_dur($lb | reset_secs)) as $rdur |
        (if $rdur != "" then " (resets \($rdur))" else "" end) as $rstr |
        $prefix + "\u001b[31m⚠ Limit reached\($rstr)\u001b[0m" + $err_suffix
      else
        (if $res.b5 != null then render_bar($res.b5; "5h"; $pct_mode) else null end) as $bar5 |
        (if $res.b7 != null then render_bar($res.b7; "7d"; $pct_mode) else null end) as $bar7 |
        ([ $bar5, $bar7 ] | map(select(. != null)) | join(" \u001b[2m|\u001b[0m ")) as $bars |
        $prefix + $bars + $err_suffix
      end
    end
  ) as $line |

  @sh "rendered_line=\($line)",
  @sh "need_fetch=\($res.need_fetch)"
' 2>/dev/null)" || exit 0

# ── Print output line ─────────────────────────────────────────────────────────
[[ -n "${rendered_line:-}" ]] && printf '%b\n' "$rendered_line"

# ── Trigger background low-frequency fetch (after output, fds closed) ─────────
if [[ "${need_fetch:-false}" == "true" && "$cfg_maxDaily" -gt 0 ]]; then
  # Skip spawning if another instance currently holds a fresh lock (<60s);
  # allow stale locks (>=60s) through so usage-fetch.sh can check PID & reap them.
  lock_active=false
  if [[ -d "$LOCK_DIR" ]]; then
    lock_mtime=$(stat -f %m "$LOCK_DIR" 2>/dev/null || stat -c %Y "$LOCK_DIR" 2>/dev/null || echo 0)
    [[ "$lock_mtime" =~ ^[0-9]+$ ]] || lock_mtime=0
    (( now_ts - lock_mtime < 60 )) && lock_active=true
  fi

  # Fast local gate in bash so 99.99% of redraws spawn zero subprocesses
  in_window=false
  current_hour=$((10#$(TZ=Asia/Shanghai date +%H)))
  if (( cfg_hourStart <= cfg_hourEnd )); then
    (( current_hour >= cfg_hourStart && current_hour < cfg_hourEnd )) && in_window=true
  else
    (( current_hour >= cfg_hourStart || current_hour < cfg_hourEnd )) && in_window=true
  fi

  if ! $lock_active && $in_window; then
    last_fetch=0
    [[ -f "$LAST_FETCH_FILE" ]] && last_fetch=$(cat "$LAST_FETCH_FILE" 2>/dev/null || echo 0)
    [[ "$last_fetch" =~ ^[0-9]+$ ]] || last_fetch=0

    if (( now_ts - last_fetch >= cfg_usageRefresh )); then
      today_utc8=$(TZ=Asia/Shanghai date +%Y-%m-%d)
      daily_cnt=0
      if [[ -f "$DAILY_COUNT_FILE" ]]; then
        saved_date="" saved_cnt=""
        read -r saved_date saved_cnt < "$DAILY_COUNT_FILE" 2>/dev/null || true
        if [[ "$saved_date" == "$today_utc8" && "$saved_cnt" =~ ^[0-9]+$ ]]; then
          daily_cnt="$saved_cnt"
        fi
      fi

      if (( daily_cnt < cfg_maxDaily )); then
        /bin/bash "$SCRIPT_DIR/usage-fetch.sh" </dev/null >/dev/null 2>&1 & disown
      fi
    fi
  fi
fi

exit 0
