#!/usr/bin/env node

import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

const MAX_INPUT_BYTES = 1024 * 1024;
const READ_ONLY_GIT_COMMANDS = new Set([
  "status",
  "diff",
  "log",
  "show",
  "rev-parse",
  "ls-files",
  "ls-tree",
  "cat-file",
  "blame",
  "grep",
  "name-rev",
  "shortlog",
  "for-each-ref",
  "count-objects",
  "fsck",
  "merge-base",
  "rev-list",
  "describe",
  "check-ignore",
  "check-attr",
  "check-mailmap",
  "show-ref",
  "ls-remote",
  "diff-tree",
  "diff-index",
  "diff-files",
  "cherry",
  "var",
  // Object plumbing writes into .git/objects without making anything reachable;
  // an unreferenced object is inert and eventually collected. Preparing a
  // rewritten history this way is safe — only the update-ref that publishes it
  // changes what the repository points at.
  "commit-tree",
  "hash-object",
  "merge-tree",
  "mktree",
  "write-tree",
  "pack-objects",
  "unpack-objects",
  "format-patch",
  "archive",
  "verify-commit",
  "verify-tag",
  "range-diff",
  "whatchanged",
]);
// Resuming or abandoning an in-progress operation restores the state it began
// from; it is the way out of trouble, not a way into it.
const IN_PROGRESS_CONTROL = new Set(["--abort", "--continue", "--skip", "--quit", "--edit-todo"]);
// Only these reset modes touch the working tree; the rest move HEAD and leave
// the changes on disk, recoverable through the reflog.
const WORKTREE_RESET_MODES = new Set(["--hard", "--merge", "--keep"]);
const HISTORY_OR_BRANCH_MUTATIONS = new Set([
  "checkout",
  "switch",
  "cherry-pick",
  "revert",
  "reset",
  "restore",
  "clean",
  "stash",
  "replace",
  "update-ref",
  "symbolic-ref",
]);
const GH_WRITE_GROUPS = new Map([
  ["pr", new Set(["create", "comment", "merge", "close", "edit", "ready", "reopen", "review"])],
  ["issue", new Set(["create", "comment", "close", "edit", "reopen", "transfer"])],
  ["release", new Set(["create", "delete", "edit", "upload"])],
  ["repo", new Set(["archive", "delete", "edit", "fork", "rename", "sync"])],
  ["workflow", new Set(["disable", "enable", "run"])],
  ["run", new Set(["cancel", "delete", "rerun"])],
  ["gist", new Set(["create", "delete", "edit"])],
  ["label", new Set(["clone", "create", "delete", "edit"])],
  ["secret", new Set(["delete", "set"])],
  ["variable", new Set(["delete", "set"])],
]);

function result(decision, ruleId, reason, nextAction) {
  const value = { decision, ruleId };
  if (reason) value.reason = reason;
  if (nextAction) value.nextAction = nextAction;
  return value;
}

function allow(ruleId = "not-a-git-mutation") {
  return result("allow", ruleId);
}

function confirm(ruleId, reason, nextAction) {
  return result("confirm", ruleId, reason, nextAction);
}

function deny(ruleId, reason, nextAction) {
  return result("deny", ruleId, reason, nextAction);
}

function tokenize(segment) {
  const tokens = [];
  let token = "";
  let quote = "";
  let escaped = false;

  for (const character of segment) {
    if (escaped) {
      token += character;
      escaped = false;
      continue;
    }
    if (character === "\\" && quote !== "'") {
      escaped = true;
      continue;
    }
    if (quote) {
      if (character === quote) quote = "";
      else token += character;
      continue;
    }
    if (character === "'" || character === '"') {
      quote = character;
      continue;
    }
    if (/\s/u.test(character)) {
      if (token) {
        tokens.push(token);
        token = "";
      }
      continue;
    }
    token += character;
  }
  if (escaped || quote) return null;
  if (token) tokens.push(token);
  return tokens;
}

// A heredoc body is data delivered to the receiving command, not shell syntax;
// tokenizing it turned every stray quote inside a script body into an
// "unclosed quote" confirm. Splice bodies out before segmenting. A body under
// an unquoted delimiter may still run `$()` or backticks when the shell
// expands it, so those stay in place for the ambiguity handling to see; a
// shell fed by heredoc executes its body, but guidelines-security-shell
// denies bare shell invocations wholesale, so nothing hides there.
function stripHeredocBodies(command) {
  const opener = /<<(-?)(?!<)[ \t]*(?:'([^'\n]+)'|"([^"\n]+)"|([A-Za-z0-9_][\w.-]*))/gu;
  let output = "";
  let cursor = 0;
  let match;
  while ((match = opener.exec(command)) !== null) {
    if (match.index < cursor) continue;
    const literal = match[2] !== undefined || match[3] !== undefined;
    const delimiter = match[2] ?? match[3] ?? match[4];
    const bodyStart = command.indexOf("\n", opener.lastIndex);
    if (bodyStart === -1) continue;
    const terminator = new RegExp(
      `(?:^|\n)${match[1] ? "\t*" : ""}${delimiter.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")}[ \t]*(?=\n|$)`,
      "u",
    );
    const tail = command.slice(bodyStart + 1);
    const found = terminator.exec(tail);
    if (!found) continue;
    const body = tail.slice(0, found.index);
    if (!literal && /`|\$\(/u.test(body)) continue;
    output += command.slice(cursor, bodyStart + 1);
    cursor = bodyStart + 1 + found.index + found[0].length;
  }
  return output + command.slice(cursor);
}

function commandSegments(command) {
  const segments = [];
  let segment = "";
  let quote = "";
  let escaped = false;
  let subshellDepth = 0;
  let braceDepth = 0;

  for (let index = 0; index < command.length; index += 1) {
    const character = command[index];
    if (escaped) {
      segment += character;
      escaped = false;
      continue;
    }
    if (character === "\\" && quote !== "'") {
      segment += character;
      escaped = true;
      continue;
    }
    if (quote) {
      segment += character;
      if (character === quote) quote = "";
      continue;
    }
    if (character === "'" || character === '"') {
      segment += character;
      quote = character;
      continue;
    }
    if (character === "(" && segment.trim() === "") {
      subshellDepth += 1;
      continue;
    }
    if (character === ")" && subshellDepth > 0) {
      subshellDepth -= 1;
      if (segment.trim()) segments.push(segment.trim());
      segment = "";
      continue;
    }
    if (character === "{" && segment.trim() === "" && /[\s\n]/u.test(command[index + 1] ?? "")) {
      braceDepth += 1;
      continue;
    }
    if (
      character === "}" &&
      braceDepth > 0 &&
      (segment.trim() === "" || /[\s;]/u.test(command[index - 1] ?? "")) &&
      (index + 1 >= command.length || /[\s;\n|&)]/u.test(command[index + 1]))
    ) {
      braceDepth -= 1;
      if (segment.trim()) segments.push(segment.trim());
      segment = "";
      continue;
    }
    const pair = command.slice(index, index + 2);
    if (character === "\n" || character === ";" || character === "|" || character === "&") {
      if (segment.trim()) segments.push(segment.trim());
      segment = "";
      if (pair === "||" || pair === "&&") index += 1;
      continue;
    }
    segment += character;
  }
  if (segment.trim()) segments.push(segment.trim());
  return segments;
}

function stripInvocationPrefixes(tokens) {
  let list = tokens.slice();
  let index = 0;
  let changed = true;
  while (changed && index < list.length) {
    changed = false;
    if (["command", "builtin", "nohup", "nice", "caffeinate"].includes(list[index])) {
      index += 1;
      while (index < list.length && list[index] === "--") index += 1;
      changed = true;
      continue;
    }
    if (list[index] === "time") {
      index += 1;
      while (index < list.length && list[index] === "-p") index += 1;
      changed = true;
      continue;
    }
    if (list[index] === "exec") {
      index += 1;
      while (index < list.length && list[index].startsWith("-")) {
        const opt = list[index];
        if (opt === "--") {
          index += 1;
          break;
        }
        index += opt === "-a" ? 2 : 1;
      }
      changed = true;
      continue;
    }
    if (list[index] === "env") {
      index += 1;
      while (
        index < list.length &&
        (list[index].startsWith("-") || /^[A-Za-z_][A-Za-z0-9_]*=/u.test(list[index]))
      ) {
        const flag = list[index];
        if (flag === "-S" || flag === "--split-string") {
          const splitTokens = tokenize(list[index + 1] ?? "") ?? [];
          list = [...splitTokens, ...list.slice(index + 2)];
          index = 0;
          break;
        }
        if (flag.startsWith("--split-string=")) {
          const splitTokens = tokenize(flag.slice("--split-string=".length)) ?? [];
          list = [...splitTokens, ...list.slice(index + 1)];
          index = 0;
          break;
        }
        index += 1;
      }
      changed = true;
      continue;
    }
    while (index < list.length && /^[A-Za-z_][A-Za-z0-9_]*=/u.test(list[index])) {
      index += 1;
      changed = true;
    }
  }
  return list.slice(index);
}

// Command-executing git -c keys can turn any read-only `git fetch`/`status`/`diff`
// into arbitrary local command execution. Ordinary `-c commit.gpgsign=false` or
// `-c core.pager=cat` are unaffected.
const GIT_COMMAND_EXEC_CONFIG_KEYS = new Set([
  "core.sshcommand",
  "core.fsmonitor",
  "core.hookspath",
  "core.askpass",
  "credential.helper",
  "diff.external",
  "gpg.program",
  "gpg.ssh.program",
]);

function gitSubcommand(args) {
  let index = 0;
  const execConfigKeys = [];
  while (index < args.length) {
    const value = args[index];
    if (!value.startsWith("-")) {
      return { subcommand: value.toLowerCase(), args: args.slice(index + 1), execConfigKeys };
    }
    if (value === "-c") {
      const kv = args[index + 1] ?? "";
      const eq = kv.indexOf("=");
      const key = (eq >= 0 ? kv.slice(0, eq) : kv).trim().toLowerCase();
      if (GIT_COMMAND_EXEC_CONFIG_KEYS.has(key)) execConfigKeys.push(key);
      index += 2;
      continue;
    }
    if (value.startsWith("-c") && value.length > 2) {
      const kv = value.slice(2);
      const eq = kv.indexOf("=");
      const key = (eq >= 0 ? kv.slice(0, eq) : kv).trim().toLowerCase();
      if (GIT_COMMAND_EXEC_CONFIG_KEYS.has(key)) execConfigKeys.push(key);
      index += 1;
      continue;
    }
    if (["-C", "--git-dir", "--work-tree", "--namespace"].includes(value)) index += 2;
    else index += 1;
  }
  return { subcommand: "", args: [], execConfigKeys };
}

function isReadOnlyBranch(args) {
  return (
    args.length === 0 ||
    args.some(
      (value) =>
        [
          "--list",
          "--show-current",
          "--contains",
          "--merged",
          "--no-merged",
          "--all",
          "--remotes",
          "--verbose",
        ].includes(value) || /^-[alrv]+$/u.test(value),
    )
  );
}

function isReadOnlyTag(args) {
  return (
    args.length === 0 ||
    args.some(
      (value) =>
        ["--list", "-l", "--contains", "--points-at"].includes(value) ||
        /^-n\d*$/u.test(value),
    )
  );
}

// For branches, -d refuses unmerged work, renames and moves keep their reflog,
// and a forced pointer move leaves the old tip one reflog lookup away; only
// the force-capital forms clobber an existing branch and drop its reflog with
// it. Tags have no reflog, so a deleted or force-moved tag pointer is gone.
const DESTRUCTIVE_REF_FLAGS = {
  branch: ["-D", "-M", "-C"],
  tag: ["-d", "--delete", "-f", "--force"],
};

function hasDestructiveRefFlag(subcommand, args) {
  const flags = DESTRUCTIVE_REF_FLAGS[subcommand] ?? [];
  if (args.some((value) => flags.includes(value))) return true;
  return subcommand === "branch" && args.includes("--delete") && args.includes("--force");
}

function isReadOnlyRemote(args) {
  return (
    args.length === 0 ||
    args.every((value) => ["-v", "--verbose"].includes(value)) ||
    ["get-url", "show"].includes(args[0])
  );
}

function isReadOnlyConfig(args) {
  if (
    args.some((value) =>
      ["--get", "--get-all", "--get-regexp", "--list", "-l", "--show-origin", "--show-scope"].includes(value),
    )
  ) {
    return true;
  }
  if (
    args.some((value) =>
      [
        "--unset",
        "--unset-all",
        "--replace-all",
        "--add",
        "--remove-section",
        "--rename-section",
        "--edit",
        "-e",
      ].includes(value),
    )
  ) {
    return false;
  }
  // `git config user.name` with no value prints the key; a second positional
  // (the value) or an editing flag is what writes.
  const positionals = args.filter((value) => !value.startsWith("-"));
  if (["get", "list"].includes(positionals[0])) return true;
  return positionals.length <= 1;
}

const CONFIG_OPTIONS_WITH_VALUES = new Set([
  "--comment",
  "--default",
  "--file",
  "--type",
]);

function configMutationKey(args) {
  const positionals = [];
  for (let index = 0; index < args.length; index += 1) {
    const value = args[index];
    if (CONFIG_OPTIONS_WITH_VALUES.has(value)) {
      index += 1;
      continue;
    }
    if (value.startsWith("--file=") || value.startsWith("--type=")) continue;
    if (value.startsWith("-")) continue;
    positionals.push(value.toLowerCase());
  }
  if (
    ["add", "remove-section", "rename-section", "replace-all", "set", "unset", "unset-all"].includes(
      positionals[0] ?? "",
    )
  ) {
    return positionals[1] ?? "";
  }
  return positionals[0] ?? "";
}

function isIdentityOrExecutionConfig(key) {
  return (
    /^(?:alias|credential|gpg|http|https|include|includeif|protocol|remote|url|user)\./u.test(key) ||
    /^(?:commit|tag)\.gpgsign$/u.test(key) ||
    /^(?:core\.hookspath|core\.sshcommand)$/u.test(key)
  );
}

function isBroadStageToken(value) {
  return (
    [".", "./", ":", ":/", "--pathspec-from-file"].includes(value) ||
    value.startsWith("--pathspec-from-file=") ||
    value.startsWith(":(") ||
    value.startsWith(":!") ||
    value.startsWith(":^") ||
    /[*?[]/u.test(value)
  );
}

// -A/-u sweep the whole tree only when no pathspec narrows them; with an
// explicit path, `git add -A src/` stages exactly what `git add src/` would.
const SWEEP_STAGE_FLAGS = new Set(["-A", "--all", "-u", "--update"]);

// A bare name is read as a branch; `.` and anything with a file extension is
// read as a path, which is the form that discards work. An all-digit suffix
// is a version number (hotfix/v6.5.2), not an extension.
// A prompt that says "these files" while the paths sit in the command it is
// quoting has told the reader nothing they can act on. Name them, and keep the
// line short when there are many.
function naming(values, fallback) {
  const named = values.filter((value) => !value.startsWith("-") && value !== "--");
  if (named.length === 0) return fallback;
  return named.length > 3
    ? `${named.slice(0, 3).join("、")} 等 ${named.length} 个路径`
    : named.join("、");
}

// The text after -m is the commit message, not a path; listing it as one is
// worse than saying nothing, because the reader is being pointed at a thing
// that does not exist.
function withoutMessage(values) {
  const kept = [];
  for (let index = 0; index < values.length; index += 1) {
    if (values[index] === "-m" || values[index] === "--message") {
      index += 1;
      continue;
    }
    if (/^(?:-m|--message=)/u.test(values[index])) continue;
    kept.push(values[index]);
  }
  return kept;
}

function isDiscardingPathspec(value) {
  if (value.startsWith("-")) return false;
  return (
    value === "." ||
    value === "./" ||
    value.startsWith("./") ||
    /\.[A-Za-z0-9]*[A-Za-z][A-Za-z0-9]*$/u.test(value)
  );
}

function evaluateGit(args) {
  const parsed = gitSubcommand(args);
  const subcommand = parsed.subcommand;
  const rest = parsed.args;
  if (parsed.execConfigKeys?.length) {
    return deny(
      "git-config-command-execution",
      `git -c ${parsed.execConfigKeys[0]} 会让 git 隐式执行任意外部命令。`,
      "不要通过 -c 注入外部执行命令；如需自定义配置请说明并由用户处理。",
    );
  }

  if (!subcommand || READ_ONLY_GIT_COMMANDS.has(subcommand)) {
    return allow("read-only-git");
  }
  // Asking a command to explain itself, or to say what it would do, changes nothing.
  if (rest.includes("--help") || rest.includes("--dry-run")) return allow("read-only-git");
  if (subcommand === "clean" && (rest.includes("-n") || rest.includes("--dry-run"))) {
    return allow("read-only-git");
  }
  if (
    subcommand === "apply" &&
    rest.some((value) => ["--check", "--stat", "--summary", "--numstat"].includes(value))
  ) {
    return allow("read-only-git");
  }
  if (rest.some((value) => IN_PROGRESS_CONTROL.has(value))) {
    return allow("in-progress-control");
  }

  if (subcommand === "branch" && isReadOnlyBranch(rest)) return allow("read-only-git");
  if (subcommand === "tag" && isReadOnlyTag(rest)) return allow("read-only-git");
  // Adding a ref or a note takes nothing away; removing or renaming one does.
  if (subcommand === "branch" && !hasDestructiveRefFlag("branch", rest)) return allow("ref-creation");
  if (subcommand === "tag" && !hasDestructiveRefFlag("tag", rest)) return allow("ref-creation");
  if (subcommand === "notes") {
    const verb = rest.find((value) => !value.startsWith("-")) ?? "";
    if (["remove", "prune"].includes(verb)) {
      return confirm("notes-removal", `会删除 ${naming(rest.slice(1), "当前提交")} 上已有的 git 注记。`);
    }
    return allow("notes-write");
  }
  // Bisect only moves HEAD around existing commits, and reset returns to the start.
  if (subcommand === "bisect") return allow("bisect-navigation");
  if (subcommand === "bundle") {
    if ((rest[0] ?? "") === "unbundle") {
      return confirm("bundle-unpack", "会把外部 bundle 的 ref 写进本仓库。", "确认来源可信。");
    }
    return allow("read-only-git");
  }
  if (subcommand === "submodule" && ["status", "summary"].includes(rest[0] ?? "")) {
    return allow("read-only-git");
  }
  if (subcommand === "reset" && !rest.some((value) => WORKTREE_RESET_MODES.has(value))) {
    return allow("index-only-reset");
  }
  if (subcommand === "remote" && isReadOnlyRemote(rest)) return allow("read-only-git");
  if (subcommand === "config" && isReadOnlyConfig(rest)) return allow("read-only-git");
  if (subcommand === "reflog" && (rest.length === 0 || rest[0] === "show" || rest[0].startsWith("-"))) {
    return allow("read-only-git");
  }
  if (subcommand === "stash" && ["list", "show"].includes(rest[0] ?? "")) {
    return allow("read-only-git");
  }
  if (subcommand === "worktree" && rest[0] === "list") return allow("read-only-git");
  if (
    subcommand === "symbolic-ref" &&
    !rest.includes("-d") &&
    !rest.includes("--delete") &&
    rest.filter((value) => !value.startsWith("-")).length <= 1
  ) {
    return allow("read-only-git");
  }

  // Staging too much is undone by unstaging it, and a commit that swept in more
  // than intended is amended or reset. Nothing here loses anything, so the
  // guideline asks for exact paths while the gate stays out of the way.
  if (subcommand === "add") return allow("staging");
  // Index operations on tracked paths: the content stays recoverable from git,
  // and git itself refuses to drop uncommitted work unless forced. Treat them
  // like staging — broad pathspecs and --force are what need a look.
  if (subcommand === "rm" || subcommand === "mv") {
    if (rest.some((value) => value === "-f" || value === "--force")) {
      return confirm(
        "forced-index-removal",
        `会丢弃 ${naming(rest, "这些路径")} 未提交的改动。`,
      );
    }
    return allow("tracked-path-index-change");
  }
  // Applying a patch rewrites tracked files the way an editor would. git
  // refuses a patch that does not apply cleanly and rejects paths that reach
  // outside the repository, so the result stays recoverable from the index or
  // the last commit — the same standard `git rm` and `git mv` are held to.
  if (subcommand === "apply") {
    // --unsafe-paths is the flag that lets a patch write outside the repository,
    // which is the whole reason applying one is otherwise unremarkable.
    if (rest.includes("--unsafe-paths")) {
      return confirm(
        "patch-outside-repository",
        "--unsafe-paths 允许这个 patch 写到仓库之外。",
        "去掉 --unsafe-paths，或写明它要落在哪。",
      );
    }
    if (rest.some((value) => ["--check", "--stat", "--summary", "--numstat"].includes(value))) {
      return allow("read-only-git");
    }
    return allow("tracked-path-index-change");
  }
  if (subcommand === "commit") {
    // Amend and fixup take nothing away: the previous commit stays in the
    // reflog, and a rewritten history still has to pass the push gate.
    if (
      rest.some((value) =>
        ["--only", "-o", "--include", "-i", "--pathspec-from-file"].includes(value) ||
        value.startsWith("--pathspec-from-file="),
      )
    ) {
      return confirm(
        "commit-pathspec",
        `会提交 ${naming(withoutMessage(rest), "指定路径")} 的当前内容，绕过暂存区。`,
      );
    }
    return allow("normal-commit");
  }
  if (subcommand === "config") {
    const key = configMutationKey(rest);
    if (args.includes("--system")) {
      return deny(
        "system-git-config-write",
        "会修改整台机器的 Git 配置。",
        "只改用户级或仓库级配置。",
      );
    }
    if (
      args.includes("--global") ||
      args.some((value) => value === "--file" || value.startsWith("--file="))
    ) {
      return confirm(
        "global-git-config-write",
        `会修改当前仓库之外的 ${key || "Git 配置"}，可能影响其他仓库。`,
      );
    }
    if (isIdentityOrExecutionConfig(key)) {
      return confirm(
        "repository-git-identity-config-write",
        `会修改本仓库的 ${key || "身份、传输或执行配置"}。`,
      );
    }
    return allow("recoverable-git-config-write");
  }
  if (subcommand === "push") {
    const joined = rest.join(" ");
    // The lookbehind keeps directory-specific SSH aliases that merely end in
    // "github.com" (work-github.com:owner/repo) out of the default-transport net.
    if (
      /(?:https?:\/\/github\.com(?:\/|$)|ssh:\/\/(?:git@)?github\.com(?:\/|$)|(?<![\w.-])(?:git@)?github\.com:)/iu.test(
        joined,
      )
    ) {
      return deny(
        "default-github-transport",
        "直接推 github.com 无法保证用的是本目录的 SSH 身份。",
        "先 git remote set-url 配好目录专属 SSH 别名，再推配置好的远端。",
      );
    }
    // Naming the destination is the whole value of the prompt: pushing a branch
    // you own and pushing main look identical when the message only says that a
    // push is happening. --force-with-lease is worth separating from --force
    // too, since one refuses when the remote moved and the other does not.
    const leased = rest.some((value) => value.startsWith("--force-with-lease"));
    const forced = leased || rest.some((value) => value === "--force" || value === "-f");
    const operands = rest.filter((value) => !value.startsWith("-"));
    const target = operands.length > 1 ? `${operands[0]} ${operands.slice(1).join(" ")}` : operands[0];
    const where = target ? `到 ${target}` : "到当前分支的上游";
    return confirm(
      forced ? "force-push" : "git-push",
      forced
        ? leased
          ? `会用本地历史覆盖 ${target ?? "远端"}；远端如果在你 fetch 之后动过，这次推送会被拒绝。`
          : `会强制覆盖 ${target ?? "远端"} 上已有的提交历史，别人推的东西会被顶掉。`
        : `会把本地提交发布${where}，之后别人就能拉到。`,
    );
  }
  if (subcommand === "fetch") {
    // A destination outside branch and tag space (refs/pr/*, refs/remotes/*)
    // can clobber nothing anyone works on; only writes into refs/heads/ or
    // refs/tags/ need a look.
    const touchesLocalRefs = rest.some((value) => {
      if (value.startsWith("-") || !value.includes(":")) return false;
      const destination = value.split(":").pop();
      return (
        !destination.startsWith("refs/") ||
        destination.startsWith("refs/heads/") ||
        destination.startsWith("refs/tags/")
      );
    });
    if (touchesLocalRefs) {
      return confirm(
        "fetch-local-ref-update",
        "会改写本地分支或标签指针。",
      );
    }
    return allow("fetch-remote-tracking");
  }
  // Moving between branches is recoverable and git refuses to clobber uncommitted
  // work. A pathspec checkout is the exception: it discards those changes with no
  // undo anywhere, so it stays gated even though its branch sibling does not.
  if (subcommand === "checkout" || subcommand === "switch") {
    // Picking a side of a conflict takes nothing away: git holds all three
    // stages in the index until the merge is committed, so `git checkout -m`
    // brings the conflict back. It also only works while a conflict is open.
    if (rest.includes("--ours") || rest.includes("--theirs")) {
      return allow("conflict-side-selection");
    }
    if (rest.includes("--") || rest.some(isDiscardingPathspec)) {
      return confirm(
        "worktree-discard",
        `会把 ${naming(rest, "这些文件")} 恢复成已提交的样子，未提交的修改没有任何地方能找回。`,
        "要保留就先 stash。",
      );
    }
    return allow("branch-move");
  }
  // `git restore --staged` rewrites the index and leaves the file on disk
  // untouched, so the content is still there to stage again. Restoring the
  // working tree is the loss that has no undo, and that is what stays gated.
  if (subcommand === "restore") {
    if (
      rest.some((value) => value === "--staged" || value === "-S") &&
      !rest.some((value) => value === "--worktree" || value === "-W")
    ) {
      return allow("index-only-restore");
    }
    return confirm(
      "worktree-discard",
      `会把 ${naming(rest, "这些文件")} 恢复成已提交的样子，未提交的修改没有任何地方能找回。`,
      "要保留就先 stash。",
    );
  }
  // Applies a commit onto the current branch; git refuses on a dirty worktree,
  // the result is a new commit, and --abort or the reflog undoes it.
  if (subcommand === "cherry-pick" || subcommand === "revert") {
    return allow("recoverable-commit-application");
  }
  if (subcommand === "stash") {
    if (["drop", "clear"].includes(rest[0] ?? "")) {
      return confirm(
        "stash-destruction",
        `会删掉 ${naming(rest.slice(1), "全部 stash")} 里存着的改动，基本找不回。`,
      );
    }
    return allow("recoverable-stash");
  }
  // Merge and rebase refuse to clobber uncommitted work, and every commit
  // they move or rewrite stays reachable from the reflog; publishing the
  // rewritten result is what the push gate watches.
  if (subcommand === "merge" || subcommand === "rebase") {
    return allow("reflog-recoverable-history");
  }
  // Pull is fetch plus a merge into the current branch — same recoverability;
  // a refspec with a destination is the exception, handled like fetch.
  if (subcommand === "pull") {
    if (rest.some((value) => !value.startsWith("-") && value.includes(":"))) {
      return confirm(
        "fetch-local-ref-update",
        "会改写本地分支或标签指针。",
      );
    }
    return allow("reflog-recoverable-history");
  }
  // Creations take nothing away: clone refuses a non-empty target, and a new
  // remote, worktree, or repository only adds state.
  if (subcommand === "clone") return allow("worktree-creation");
  if (subcommand === "remote" && rest[0] === "add") return allow("ref-creation");
  if (subcommand === "worktree" && rest[0] === "add") return allow("worktree-creation");
  if (subcommand === "init") return allow("worktree-creation");
  // What is left in these two families splits cleanly. Most of it is a pointer
  // git can find again — a deleted branch, a moved ref, a changed remote URL —
  // and stopping for those bought nothing. Three of them drop work that has no
  // copy anywhere, and those are the whole reason the families were gated.
  if (subcommand === "clean") {
    return confirm(
      "untracked-file-deletion",
      "会删掉未被 git 跟踪的文件，git 里没有它们的副本。",
      "先跑 git clean -n 看会删什么。",
    );
  }
  if (subcommand === "reset") {
    return confirm(
      "worktree-discard",
      "reset 的这个模式会覆盖工作区里未提交的改动。",
      "要保留就先 stash。",
    );
  }
  if (HISTORY_OR_BRANCH_MUTATIONS.has(subcommand)) {
    return allow("reflog-recoverable-history");
  }
  if (subcommand === "worktree" && rest.some((value) => value === "--force" || value === "-f")) {
    return confirm(
      "worktree-discard",
      "--force 会连同那棵工作树里未提交的改动一起删掉。",
      "先确认那棵树是干净的。",
    );
  }
  if (
    subcommand === "submodule" &&
    rest[0] === "deinit" &&
    rest.some((value) => value === "--force" || value === "-f")
  ) {
    return confirm("worktree-discard", "deinit --force 会丢掉子模块里未提交的改动。");
  }
  if (
    ["branch", "tag", "remote", "sparse-checkout", "worktree", "submodule", "init"].includes(
      subcommand,
    )
  ) {
    return allow("recoverable-structure-change");
  }

  return confirm(
    "unclassified-git-command",
    `不确定 git ${subcommand} 是否只读。`,
    "确认它不改仓库状态。",
  );
}

function evaluateGh(rawArgs) {
  // Strip leading global flags so a write spelled `gh -R o/r pr comment`
  // cannot hide the group behind the flag; unknown flags fail toward deny.
  const args = [...rawArgs];
  while (args.length > 0 && args[0].startsWith("-")) {
    const flag = args[0].toLowerCase();
    if (["--version", "--help", "-h"].includes(flag)) return allow("read-only-gh");
    const takesValue = ["-r", "--repo", "--hostname"].includes(flag) && !flag.includes("=");
    args.splice(0, takesValue ? 2 : 1);
  }
  const group = (args[0] ?? "").toLowerCase();
  const action = (args[1] ?? "").toLowerCase();

  if (group === "auth") {
    if (action === "status") return allow("read-only-gh");
    return deny(
      action === "setup-git" ? "gh-auth-setup-git" : "gh-auth-mutation",
      "会改动 gh 认证，绕过本目录的 SSH 身份。",
      "用本仓库配置的 SSH 身份。",
    );
  }
  if (group === "api") {
    const methodIndex = args.findIndex((value) => value === "--method" || value === "-X");
    const inlineMethod = args.find((value) => /^(?:--method=|-X).+/u.test(value));
    const explicitMethod = (
      methodIndex >= 0
        ? String(args[methodIndex + 1] ?? "")
        : inlineMethod
          ? inlineMethod.replace(/^(?:--method=|-X)/u, "")
          : ""
    ).toUpperCase();
    // gh api -X GET folds -f/-F fields into the query string; an explicit GET
    // reads, whatever else is on the line.
    if (explicitMethod === "GET") return allow("read-only-gh");
    // GraphQL rides on POST even for pure reads: a query document with no
    // mutation is a read. Anything uninspectable (@file, no query field)
    // falls through toward deny.
    if (args[1] === "graphql" && explicitMethod === "") {
      const fieldValues = [];
      for (let index = 2; index < args.length; index += 1) {
        if (/^(?:-f|-F|--field|--raw-field)$/u.test(args[index])) {
          fieldValues.push(args[index + 1] ?? "");
        } else if (args[index].startsWith("-")) {
          const inline = args[index].match(/^(?:--field=|--raw-field=|-f|-F)(.+)$/u);
          if (inline) fieldValues.push(inline[1]);
        }
      }
      const queries = fieldValues
        .filter((value) => value.startsWith("query="))
        .map((value) => value.slice("query=".length));
      if (
        queries.length > 0 &&
        queries.every(
          (value) => /^\s*(?:query\b|\{)/u.test(value) && !/\bmutation\b/iu.test(value),
        )
      ) {
        return allow("read-only-gh");
      }
    }
    // The search endpoints have no write side, whatever verb gh picks for the
    // -f fields it was handed. Denying them charged an approval for a lookup.
    // The path has to actually stay in search/: `search/../repos/o/r/issues`
    // wears the prefix and lands on a write endpoint.
    if (
      explicitMethod === "" &&
      /^search(?:\/[A-Za-z0-9_-]+)*\/?$/iu.test(String(args[1] ?? "").split("?")[0])
    ) {
      return allow("read-only-gh");
    }
    const writeFlag =
      explicitMethod !== "" ||
      args.includes("--input") ||
      args.includes("--raw-field") ||
      args.includes("-f") ||
      args.includes("-F") ||
      args.some((value) => /^(?:--input=|--raw-field=|--field=|-f.+|-F.+)/u.test(value));
    if (writeFlag) {
      return deny(
        "default-gh-write",
        "会用默认 gh 账号写 GitHub。",
        "不要用默认 gh 写入。",
      );
    }
    return allow("read-only-gh");
  }
  // Every gh search subcommand queries; none writes.
  if (group === "search") return allow("read-only-gh");
  if (GH_WRITE_GROUPS.get(group)?.has(action)) {
    return deny(
      "default-gh-write",
      `gh ${group} ${action} 会用默认 gh 账号写 GitHub。`,
      "不要用默认 gh 写入。",
    );
  }
  // checkout and clone only write local branches or directories, which git
  // itself keeps recoverable; everything else here reads.
  const readOnlyActions = new Set([
    "checks",
    "checkout",
    "clone",
    "diff",
    "download",
    "get",
    "list",
    "status",
    "verify",
    "view",
    "watch",
  ]);
  if (readOnlyActions.has(action) || (!action && ["status", "version", "help"].includes(group))) {
    return allow("read-only-gh");
  }
  if (["browse", "completion", "help", "version"].includes(group)) {
    return allow("read-only-gh");
  }
  // Anything unrecognized may write GitHub, and under the identity rule a gh
  // write is forbidden outright — asking would imply approval could allow it.
  return deny(
    "unclassified-gh-command",
    "不确定 " + `gh ${group} ${action}`.trim() + " 是否只读；用默认 gh 写 GitHub 一律禁止。",
    "只用已知只读的 gh 子命令；需要写入就报告并停下。",
  );
}

function evaluateSegment(segment) {
  const rawTokens = tokenize(segment);
  if (!rawTokens) {
    // Unparseable syntax is one problem, not three: guidelines-security-shell
    // owns the ambiguity confirm, and the gates install together, so this gate
    // stays quiet instead of stacking the same paragraph into the prompt.
    return allow("ambiguity-deferred-to-shell-gate");
  }
  const tokens = stripInvocationPrefixes(rawTokens);
  if (tokens.length === 0) return allow();

  const executable = tokens[0].split("/").at(-1).toLowerCase();
  if (executable === "git") return evaluateGit(tokens.slice(1));
  if (executable === "gh") return evaluateGh(tokens.slice(1));
  return allow();
}

export function evaluateCommand(command) {
  if (typeof command !== "string" || command.trim() === "") {
    return deny(
      "invalid-command-input",
      "Shell 命令缺失或格式错误。",
      "提供规范化的命令，不要包含凭据。",
    );
  }

  const segments = commandSegments(stripHeredocBodies(command));
  let strongest = allow();
  for (const segment of segments) {
    const value = evaluateSegment(segment);
    if (value.decision === "deny") return withVisibilityHint(value, segments.length);
    if (value.decision === "confirm") strongest = value;
    else if (strongest.decision === "allow") strongest = value;
  }
  return withVisibilityHint(strongest, segments.length);
}

// A gated write chained behind other work is invisible in the approval prompt:
// the user sees the harmless prefix and approves the tail without reading it.
function withVisibilityHint(value, segmentCount) {
  if (segmentCount < 2 || value.decision === "allow") return value;
  return {
    ...value,
    nextAction: `${value.nextAction ?? ""} 请把这一步单独作为一条命令重发，不要串在链里。`.trim(),
  };
}

function normalizeInput(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) return null;
  if (input.kind === "command") return input.target ?? input.command ?? null;

  const toolName = String(input.tool_name ?? input.tool ?? input.toolCall?.name ?? "").toLowerCase();
  const toolInput = input.tool_input ?? input.input ?? input.args ?? input.toolCall?.args ?? {};
  if (toolName === "bash" || toolName === "exec_command" || toolName === "run_command") {
    return toolInput.command ?? toolInput.cmd ?? toolInput.CommandLine ?? null;
  }
  return undefined;
}

export function evaluatePolicy(input) {
  try {
    const command = normalizeInput(input);
    if (command === undefined) return allow("tool-not-covered");
    if (command === null) {
      return deny(
        "invalid-policy-input",
        "策略输入必须包含规范化的 shell 命令。",
        "提供工具名和命令，不要包含凭据。",
      );
    }
    return evaluateCommand(command);
  } catch {
    return deny(
      "policy-evaluation-error",
      "Git 策略无法安全地判定该操作。",
      "在改动前停下，手动检查规范化后的命令。",
    );
  }
}

async function main() {
  if (process.argv.includes("--help")) {
    process.stdout.write(
      "Read one normalized tool-call JSON object from stdin and emit allow/confirm/deny JSON. Deny exits 2; confirm exits 1.\n",
    );
    return;
  }

  let raw = "";
  for await (const chunk of process.stdin) {
    raw += chunk;
    if (Buffer.byteLength(raw) > MAX_INPUT_BYTES) {
      const value = deny(
        "policy-input-too-large",
        "Git 策略的输入超过大小限制。",
        "只传入规范化的工具调用。",
      );
      process.stdout.write(`${JSON.stringify(value)}\n`);
      process.exitCode = 2;
      return;
    }
  }

  let input;
  try {
    input = JSON.parse(raw);
  } catch {
    const value = deny(
      "invalid-policy-json",
      "Git 策略的输入不是合法 JSON。",
      "传入一个规范化的工具调用 JSON 对象。",
    );
    process.stdout.write(`${JSON.stringify(value)}\n`);
    process.exitCode = 2;
    return;
  }

  const value = evaluatePolicy(input);
  process.stdout.write(`${JSON.stringify(value)}\n`);
  process.exitCode = value.decision === "allow" ? 0 : value.decision === "confirm" ? 1 : 2;
}

// Node resolves symlinks when loading a module, so import.meta.url is the real
// path while argv[1] is whatever the caller typed. Comparing them directly makes
// the gate silently do nothing when invoked through a symlinked skill directory —
// exit 0, no verdict, which reads as "allowed". Compare resolved paths instead.
function isMainModule() {
  const entry = process.argv[1];
  if (!entry) return false;
  const self = fileURLToPath(import.meta.url);
  if (entry === self) return true;
  try {
    return realpathSync(entry) === realpathSync(self);
  } catch {
    return false;
  }
}

if (isMainModule()) {
  main();
}
