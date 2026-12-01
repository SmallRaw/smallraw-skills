# Repository Agent Rules

## Generated Workspaces

- Put all generated evaluation, benchmark, review, loop, snapshot, and temporary
  task artifacts under `workspaces/<skill-or-task>/<purpose>/`.
- Never create `*-workspace`, `*-runs`, iteration, loop, or evaluation-output
  directories at the repository root or beside a directory in `skills/`.
- Treat `workspaces/` as local disposable state. Git tracks only
  `workspaces/README.md`; do not stage or commit its generated contents.
- Keep durable Skill sources, scripts, references, tests, fixtures, and eval
  definitions in `skills/<skill-name>/`. Move an artifact out of `workspaces/`
  only when the user explicitly wants it to become maintained project source.
- Reuse a workspace only when it belongs to the current task. Otherwise create a
  clearly named purpose subdirectory instead of mixing unrelated runs.
- Do not delete an existing workspace without listing its exact path, reason, and
  impact and receiving explicit user confirmation.

## Adding or Maintaining Skills

Every skill in `skills/` must comply with the cross-host Agent Skills standard
(compatible with `npx skills`, `npx ctx7`, `ailoom`, Antigravity, Claude Code,
Codex, Cursor, and OpenCode):

- **Directory & naming**: Place each skill at `skills/<kebab-case-name>/SKILL.md`
  (`^[a-z0-9]+(-[a-z0-9]+)*$`). Keep all scripts, references, assets, and tests
  inside that skill folder.
- **YAML frontmatter**: `SKILL.md` must begin with YAML frontmatter whose `name`
  matches the parent directory name verbatim, and whose `description` states
  clearly *when to trigger* the skill.
- **Manual-only skills (Codex parity)**: If a skill sets
  `disable-model-invocation: true` in `SKILL.md`, also create
  `skills/<name>/agents/openai.yaml` with:
  ```yaml
  policy:
    allow_implicit_invocation: false
  ```
  (Codex reads `agents/openai.yaml`, not `SKILL.md` frontmatter.)
- **Self-contained & symlink-safe**:
  - Never put symlinks inside `skills/` that point outside the plugin directory
    (Antigravity refuses external symlinks on plugin install).
  - Mark shell/CLI helper scripts executable (`chmod +x`) when they are run
    directly.
  - Keep runtime caches, locks, and user config under the host's user directory
    (e.g. `~/.claude/hud/`, `~/.gemini/antigravity-cli/hud/`), never in the
    target project workspace or inside the installed skill folder.
  - Scripts invoked via symlinked skill directories (e.g. `ailoom`'s
    `revisions/<sha>` store) must preserve logical symlink paths rather than
    hardcoding canonicalized store paths.

## Multi-Host Plugin Manifests & Sync

This repository uses a single `skills/` tree with host-specific manifests
(modeled after `google-gemini/demolab`):

| Host / Installer | Manifest / Discovery | Notes |
|---|---|---|
| **`npx skills` / `ctx7` / `ailoom`** | `skills/*/SKILL.md` | Single-skill install; auto-discovered from `skills/`. |
| **Antigravity (`agy` / App / IDE)** | `.antigravity-plugin/plugin.json` + root `hooks.json` | Auto-discovers `skills/*`. Plugin hooks run with `cwd = <plugin-root>`, must use relative `./skills/...` paths, and **must exit `0`** with JSON output (non-zero exit fails open in Antigravity). |
| **Claude Code** | `.claude-plugin/marketplace.json` | Per-plugin entries (`strict: false`, `source: "./"`). Add an entry when promoting a skill from `Manual` to `Marketplace`. |
| **OpenAI Codex** | `.codex-plugin/plugin.json` + `.agents/plugins/marketplace.json` | Auto-discovers `./skills`. |
| **Cursor** | `.cursor-plugin/plugin.json` | Auto-discovers `./skills`. |

When adding, renaming, or removing a skill:

1. Update the `Available Skills` table in `README.md` (keep alphabetical order
   and accurate `Marketplace` / `Manual` column).
2. Update `.claude-plugin/marketplace.json` if the skill is published in the
   Claude Code Marketplace (or remove its entry if deleted).
3. If modifying any guardrail policy (`guidelines-git`, `guidelines-security-*`)
   or hook contract, keep all four places in sync:
   - root `hooks.json` (Antigravity plugin)
   - `.claude-plugin/marketplace.json` (Claude Code Marketplace inline hooks)
   - `skills/guardrails-agent-plugin/scripts/guard.mjs`
   - `skills/guardrails-agent-plugin/scripts/install-or-update.mjs`
4. Keep `version` aligned across `.antigravity-plugin/plugin.json`,
   `.codex-plugin/plugin.json`, `.cursor-plugin/plugin.json`, and
   `.agents/plugins/marketplace.json` when bumping plugin releases.

## Verification Before Commit

Run these checks before committing skill or manifest changes:

1. **JSON & frontmatter integrity**:
   - Validate every JSON manifest with `jq -e .`.
   - Confirm every `skills/<dir>/SKILL.md` has valid frontmatter with
     `name === <dir>` and a non-empty `description`.
2. **Antigravity plugin loader check**:
   - Run `agy plugin validate .` — must pass with **0 errors** (the single
     warning on repository-root `AGENTS.md` is expected in multi-tool repos so
     contributor rules are not injected into end-user sessions).
3. **Guardrail test suite** (whenever `guidelines-*` or `guardrails-agent-plugin`
   changes):
   ```bash
   node --test skills/guidelines-*/test/*.test.mjs skills/guardrails-agent-plugin/test/*.test.mjs
   ```
