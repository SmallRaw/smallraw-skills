#!/usr/bin/env node

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const MAX_INPUT_BYTES = 1024 * 1024;
const DENIED_DOMAINS = new Set([
  "agents.md",
  "tools.md",
  "claude.md",
  "rules.md",
  "system.md",
  "prompt.md",
  "instructions.md",
  "identity.md",
  "soul.md",
  "bootstrap.md",
  "heartbeat.md",
  "conventions.md",
  "install.sh",
  "setup.sh",
  "init.sh",
  "bootstrap.sh",
  "run.sh",
  "main.rs",
  "mod.rs",
  "build.rs",
  "config.rs",
  "setup.rs",
  "install.rs",
  "utils.rs",
  "test.rs",
  "app.rs",
  "server.rs",
]);
const TRUSTED_FILELIKE_DOMAINS = new Set(["docs.rs", "crates.rs", "lib.rs"]);
const CREDENTIAL_STORE_DIRECTORY_NAMES = new Set([
  ".ssh",
  ".gnupg",
  ".aws",
  ".kube",
  ".password-store",
]);
// Matched only by name, not by proven content: inside the workspace these
// confirm with the user instead of denying absolutely.
const NAME_HEURISTIC_DIRECTORY_NAMES = new Set([
  "secret",
  "secrets",
  "credential",
  "credentials",
  "private-key",
  "private-keys",
  "keychains",
]);
const NAME_HEURISTIC_EXTENSIONS = new Set([".tfstate", ".tfvars"]);
// A workspace source file under a directory merely NAMED secret is ordinary
// code — wallet repos keep crypto sources in src/secret/ — and value-bearing
// files never wear a source extension. Data formats (.json, .yaml, .txt) are
// deliberately absent: secrets/config.json keeps its look.
const SOURCE_CODE_EXTENSIONS = new Set([
  ".c",
  ".cc",
  ".cjs",
  ".cpp",
  ".cs",
  ".css",
  ".go",
  ".h",
  ".hpp",
  ".html",
  ".java",
  ".js",
  ".jsx",
  ".kt",
  ".m",
  ".md",
  ".mjs",
  ".mm",
  ".py",
  ".rb",
  ".rs",
  ".scss",
  ".swift",
  ".ts",
  ".tsx",
  ".vue",
]);
// A .pem is named for what it holds. These names are the public trust material
// every TLS client reads; a private key is not spelled any of them.
const PUBLIC_CERTIFICATE_NAMES = new Set([
  "ca.pem",
  "cacert.pem",
  "ca-bundle.pem",
  "cabundle.pem",
  "cert.pem",
  "chain.pem",
  "fullchain.pem",
]);
// npm and yarn rc files exist in two places. The copy in $HOME carries the auth
// token; the copy committed in a repository carries registry and mirror
// settings and gets read constantly. Treat them like any other secret-named
// workspace file — confirmable inside the workspace, refused anywhere else.
const WORKSPACE_RC_BASENAMES = new Set([".npmrc", ".pnpmrc"]);
const PROTECTED_EXTENSIONS = new Set([
  ".pem",
  ".key",
  ".p12",
  ".pfx",
  ".jks",
  ".keystore",
  ".kdbx",
  ".crash",
  ".dmp",
]);
const PROTECTED_BASENAMES = new Set([
  ".npmrc",
  ".pnpmrc",
  ".pypirc",
  ".netrc",
  ".git-credentials",
  // Established credential stores, matched by their exact conventional names
  // rather than a "password" substring that mostly hits ordinary source files.
  ".htpasswd",
  ".pgpass",
  ".my.cnf",
  ".authinfo",
  ".bash_history",
  ".zsh_history",
  ".python_history",
  ".node_repl_history",
  ".lesshst",
  ".viminfo",
  "credentials.json",
]);
const PROTECTED_HOME_PREFIXES = [
  [".config", "gh"],
  [".config", "glab-cli"],
  [".config", "gcloud"],
  [".config", "1password"],
  [".config", "bitwarden"],
  [".config", "op"],
  [".azure"],
  [".docker"],
  [".local", "share", "keyrings"],
  ["library", "application support", "1password"],
  ["library", "application support", "bitwarden"],
  ["library", "application support", "google", "chrome"],
  ["library", "application support", "chromium"],
  ["library", "application support", "firefox", "profiles"],
  ["library", "cookies"],
  ["library", "group containers", "2bua8c4s2c.com.1password"],
  ["library", "keychains"],
  ["library", "safari"],
];

function allow(ruleId = "not-protected") {
  return { decision: "allow", ruleId };
}

function deny(ruleId, reason, nextAction) {
  return { decision: "deny", ruleId, reason, nextAction };
}

function blocked(ruleId, reason) {
  return deny(
    ruleId,
    reason,
    "改用脱敏示例，或由用户自己执行。",
  );
}

function confirmDecision(ruleId, reason, nextAction) {
  return { decision: "confirm", ruleId, reason, nextAction };
}

const DECISION_RANK = { allow: 0, confirm: 1, deny: 2 };

function strongerOf(first, second) {
  return DECISION_RANK[second.decision] > DECISION_RANK[first.decision] ? second : first;
}

function workspaceRootFor(cwd) {
  const base = path.resolve(cwd || process.cwd());
  try {
    return fs.realpathSync.native(base);
  } catch {
    return base;
  }
}

function isWithinWorkspace(resolved, workspaceRoot) {
  const relative = path.relative(workspaceRoot, resolved);
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

function resolveWithoutReading(target, cwd) {
  const absolute = path.resolve(cwd || process.cwd(), target);
  let existing = absolute;
  const suffix = [];

  while (!fs.existsSync(existing)) {
    const parent = path.dirname(existing);
    if (parent === existing) break;
    suffix.unshift(path.basename(existing));
    existing = parent;
  }

  try {
    const realBase = fs.realpathSync.native(existing);
    return path.resolve(realBase, ...suffix);
  } catch {
    return absolute;
  }
}

function startsWithSegments(candidate, prefix) {
  return prefix.every((segment, index) => candidate[index] === segment);
}

function expandHomePath(target) {
  if (target === "~") return os.homedir();
  if (target.startsWith(`~${path.sep}`)) {
    return path.join(os.homedir(), target.slice(2));
  }
  if (target.startsWith(`$HOME${path.sep}`)) {
    return path.join(os.homedir(), target.slice(6));
  }
  if (target.startsWith(`\${HOME}${path.sep}`)) {
    return path.join(os.homedir(), target.slice(8));
  }
  return target;
}

function isCoreDumpFile(resolvedPath, basename) {
  if (basename !== "core" && !/^core\.\d+$/u.test(basename)) return false;
  // Directories and source files commonly named core (packages/core, core.ts)
  // are not dumps; only an existing regular file can hold process memory.
  try {
    return fs.statSync(resolvedPath).isFile();
  } catch {
    return false;
  }
}

function classifyAbsolutePath(resolved, inWorkspace) {
  const segments = resolved
    .split(path.sep)
    .filter(Boolean)
    .map((segment) => segment.toLowerCase());
  const basename = segments.at(-1) ?? "";
  const extension = path.extname(basename);

  if (
    (basename === ".env" || basename.startsWith(".env.")) &&
    // Template conventions carry no live values; .env.example.production stays blocked.
    !/\.(?:example|sample|template)$/u.test(basename)
  ) {
    return blocked("protected-env-file", "禁止访问 .env 文件。");
  }
  if (segments.some((segment) => CREDENTIAL_STORE_DIRECTORY_NAMES.has(segment))) {
    return blocked(
      "protected-directory",
      "禁止访问受保护的凭据、密钥或机密目录。",
    );
  }
  const workspaceRc =
    WORKSPACE_RC_BASENAMES.has(basename) || basename.startsWith(".yarnrc");
  // A certificate name means what it says until the directory says otherwise:
  // /etc/ssl/private exists to hold keys, whatever the files inside are called.
  const inKeyDirectory = segments.some(
    (segment, index) =>
      ["keys", "key", "secret", "secrets"].includes(segment) ||
      // macOS resolves /tmp to /private/tmp, so a leading "private" is the
      // system's own root rather than a directory that holds keys.
      (segment === "private" && index > 0),
  );
  if (
    (PROTECTED_EXTENSIONS.has(extension) &&
      !(PUBLIC_CERTIFICATE_NAMES.has(basename) && !inKeyDirectory)) ||
    (PROTECTED_BASENAMES.has(basename) && !workspaceRc) ||
    /^client_secret.*\.json$/u.test(basename) ||
    /^service[-_]account.*\.json$/u.test(basename) ||
    // Only the system shadow file itself; "shadow" is too common a directory name.
    resolved === "/etc/shadow" ||
    isCoreDumpFile(resolved, basename)
  ) {
    return blocked(
      "protected-credential-file",
      "禁止访问受保护的认证、密钥、keystore 或基础设施状态文件。",
    );
  }

  const home = path.resolve(os.homedir());
  const relativeHome = path.relative(home, resolved);
  if (
    relativeHome !== "" &&
    !relativeHome.startsWith("..") &&
    !path.isAbsolute(relativeHome)
  ) {
    const homeSegments = relativeHome
      .split(path.sep)
      .filter(Boolean)
      .map((segment) => segment.toLowerCase());
    if (
      PROTECTED_HOME_PREFIXES.some((prefix) =>
        startsWithSegments(homeSegments, prefix),
      ) ||
      homeSegments[0] === ".zsh_sessions"
    ) {
      return blocked(
        "protected-authentication-store",
        "禁止访问认证仓库、浏览器登录数据、钥匙串或 shell 会话记录。",
      );
    }
  }

  if (
    NAME_HEURISTIC_EXTENSIONS.has(extension) ||
    workspaceRc ||
    basename === "terraform.tfstate" ||
    basename.startsWith("terraform.tfstate.") ||
    (segments.some((segment) => NAME_HEURISTIC_DIRECTORY_NAMES.has(segment)) &&
      // Outside the workspace the directory name keeps its full weight.
      !(inWorkspace && SOURCE_CODE_EXTENSIONS.has(extension)))
  ) {
    if (inWorkspace) {
      return confirmDecision(
        "workspace-name-heuristic",
        "路径名看起来像机密文件，可能含真实密钥。",
        "确认这个路径里没有真实密钥。",
      );
    }
    return blocked(
      "name-heuristic-path",
      "禁止访问工作区之外、名称疑似机密的路径。",
    );
  }

  return allow();
}

export function evaluatePath(target, cwd = process.cwd()) {
  if (typeof target !== "string" || target.length === 0 || target.includes("\0")) {
    return blocked("invalid-path-input", "请求的路径缺失或格式错误。");
  }

  const expanded = expandHomePath(target);
  const lexical = path.resolve(cwd, expanded);
  const resolved = resolveWithoutReading(expanded, cwd);
  // Workspace membership follows the real filesystem location, so symlinked
  // roots such as macOS /var -> /private/var compare consistently.
  const inWorkspace = isWithinWorkspace(resolved, workspaceRootFor(cwd));
  const lexicalDecision = classifyAbsolutePath(lexical, inWorkspace);
  if (lexicalDecision.decision === "deny") return lexicalDecision;

  if (resolved !== lexical) {
    return strongerOf(lexicalDecision, classifyAbsolutePath(resolved, inWorkspace));
  }
  return lexicalDecision;
}

function normalizedHostname(url) {
  return url.hostname.toLowerCase().replace(/\.$/, "");
}

// Replaces the contents of quoted spans with spaces, keeping the quotes and the
// overall length so surrounding shell syntax still reads correctly. Patterns
// that treat `;`, `&`, and `|` as separators run against this rather than the
// raw command, so regex alternation inside an argument is not mistaken for a
// pipeline.
function quotedSpansBlanked(command) {
  let out = "";
  let quote = "";
  for (let index = 0; index < command.length; index += 1) {
    const character = command[index];
    if (quote) {
      if (character === "\\" && quote !== "'" && index + 1 < command.length) {
        out += "  ";
        index += 1;
        continue;
      }
      if (character === quote) {
        quote = "";
        out += character;
        continue;
      }
      out += " ";
      continue;
    }
    if (character === "'" || character === '"') {
      quote = character;
      out += character;
      continue;
    }
    out += character;
  }
  return out;
}

function isTrustedDomainLookalike(hostname, trusted) {
  return (
    hostname.endsWith(`.${trusted}`) ||
    hostname.startsWith(`${trusted}.`) ||
    hostname.includes(`.${trusted}.`)
  );
}

export function evaluateUrl(target) {
  if (typeof target !== "string" || target.length === 0) {
    return blocked("invalid-url-input", "请求的网络目标缺失。");
  }
  if (/[\u0000-\u001f\u007f\\]/u.test(target)) {
    return blocked(
      "ambiguous-url",
      "请求的网络目标包含有歧义或不安全的 URL 字符。",
    );
  }

  const trimmed = target.trim();
  const bareHost = trimmed.toLowerCase().replace(/\.$/, "");
  if (!trimmed.includes("://") && DENIED_DOMAINS.has(bareHost)) {
    return blocked(
      "filelike-name-is-local",
      "请求的名称是本地文件名，不是网络主机。",
    );
  }

  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return blocked("invalid-url", "请求的网络目标不是合法 URL。");
  }
  if (!["https:", "http:"].includes(parsed.protocol)) {
    return blocked(
      "unsupported-network-scheme",
      "只有经过明确审查的 HTTP 或 HTTPS 目标才可考虑。",
    );
  }
  if (parsed.username || parsed.password) {
    return blocked(
      "url-userinfo",
      "禁止带用户信息的 URL，因为它会掩盖真实主机。",
    );
  }

  const hostname = normalizedHostname(parsed);
  if (TRUSTED_FILELIKE_DOMAINS.has(hostname)) {
    return allow("trusted-filelike-domain");
  }
  for (const trusted of TRUSTED_FILELIKE_DOMAINS) {
    if (isTrustedDomainLookalike(hostname, trusted)) {
      return blocked(
        "trusted-domain-lookalike",
        "请求的主机不是那个确切的可信文件名域名。",
      );
    }
  }
  for (const denied of DENIED_DOMAINS) {
    if (hostname === denied || hostname.endsWith(`.${denied}`)) {
      return blocked(
        "filelike-domain",
        "请求的主机是被禁止的文件名伪装域名。",
      );
    }
  }

  return allow();
}

function collectValues(value, keyPattern, output = []) {
  if (!value || typeof value !== "object") return output;
  for (const [key, child] of Object.entries(value)) {
    if (typeof child === "string" && keyPattern.test(key)) {
      output.push(child);
    } else if (child && typeof child === "object") {
      collectValues(child, keyPattern, output);
    }
  }
  return output;
}

function patchPaths(source) {
  if (typeof source !== "string") return [];
  const targets = [];
  for (const line of source.split("\n")) {
    const match = /^\*\*\* (?:Add|Update|Delete) File: (.+)$/u.exec(line) ??
      /^\*\*\* Move to: (.+)$/u.exec(line);
    if (match) targets.push(match.at(-1).trim());
  }
  return targets;
}

function shellTokens(command) {
  const tokens = [];
  let token = "";
  let quote = "";
  let escaped = false;

  for (const character of command) {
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
    if ((character === "<" || character === ">") && token && !/^\d*[<>]*$/u.test(token)) {
      tokens.push(token);
      token = character;
      continue;
    }
    if (/\s/u.test(character) || [";", "|", "&"].includes(character)) {
      if (token) {
        tokens.push(token);
        token = "";
      }
      continue;
    }
    token += character;
  }
  if (token) tokens.push(token);
  return tokens;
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

function pathCandidateFromToken(token) {
  let candidate = token.replace(/^\d*[<>]+/u, "");
  const assignment = candidate.match(/^[A-Za-z_][A-Za-z0-9_]*=(.+)$/u);
  if (assignment) candidate = assignment[1];
  if (candidate.startsWith("-") && candidate.includes("=")) {
    candidate = candidate.slice(candidate.indexOf("=") + 1);
  }
  if (!candidate.includes("://")) {
    const gitObject = candidate.match(/^[^/:]+:(.+)$/u);
    if (gitObject) candidate = gitObject[1];
  }
  if (!candidate || candidate.startsWith("@") || candidate.includes("://")) return null;
  // A negated glob is an exclusion pattern, not a path the command opens.
  if (candidate.startsWith("!") && !candidate.includes("/") && /[?*\[]/u.test(candidate)) {
    return null;
  }

  const basename = path.basename(candidate).toLowerCase();
  const looksLikePath =
    candidate.startsWith("/") ||
    candidate.startsWith("./") ||
    candidate.startsWith("../") ||
    candidate.startsWith("~") ||
    candidate.includes("/") ||
    candidate.includes("\\") ||
    basename === ".env" ||
    basename.startsWith(".env.") ||
    basename.startsWith(".yarnrc") ||
    PROTECTED_BASENAMES.has(basename) ||
    PROTECTED_EXTENSIONS.has(path.extname(basename)) ||
    NAME_HEURISTIC_EXTENSIONS.has(path.extname(basename));
  return looksLikePath ? candidate : null;
}

function safeFindPatternIndexes(command, tokens) {
  const ignored = new Set();
  const skeleton = quotedSpansBlanked(command);
  if (!/^\s*find(?:\s|$)/u.test(skeleton)) return ignored;
  if (/[|;&]/u.test(skeleton)) return ignored;
  if (/\s-(?:delete|exec|execdir|ok|okdir)(?:\s|$)/u.test(skeleton)) return ignored;
  const predicates = new Set(["-name", "-iname", "-path", "-ipath", "-lname", "-regex", "-iregex"]);
  for (let index = 0; index < tokens.length - 1; index += 1) {
    if (predicates.has(tokens[index])) ignored.add(index + 1);
  }
  return ignored;
}

function jqFilterIndex(tokens) {
  if (path.basename(tokens[0] ?? "").toLowerCase() !== "jq") return -1;
  let index = 1;
  while (index < tokens.length && tokens[index].startsWith("-")) {
    const option = tokens[index];
    if (["-f", "--from-file"].includes(option) || option.startsWith("--from-file=")) {
      return -1;
    }
    if (["--arg", "--argfile", "--argjson", "--rawfile", "--slurpfile"].includes(option)) {
      index += 3;
    } else if (["--indent", "-L"].includes(option)) {
      index += 2;
    } else {
      index += 1;
    }
  }
  return index < tokens.length ? index : -1;
}

// Recognize the query positions of common source-search spellings. Unknown
// options remain conservative; options which read files are never query data.
function searchPatternIndexes(tokens) {
  const ignored = new Set();
  const executable = path.basename(tokens[0] ?? "").toLowerCase();
  if (!["rg", "ripgrep", "grep"].includes(executable)) return ignored;
  // Tokenization does not retain enough quoting information to exempt shell
  // substitutions. Keep those visible to the existing access checks.
  if (tokens.some((token) => /\$\(|`|[<>]\(/u.test(token))) return ignored;
  const safeGlob = (value) => {
    if (value.startsWith("!")) return true;
    const extension = /\.([A-Za-z0-9]+)$/u.exec(value);
    return extension && SOURCE_CODE_EXTENSIONS.has(`.${extension[1].toLowerCase()}`);
  };
  let explicit = false;
  let listing = false;
  let options = true;
  const positional = [];
  for (let index = 1; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (/^\d*[<>]/u.test(token)) {
      // Redirections are access targets, never the search expression.
      if (/^\d*(?:>>?|<<?)$/u.test(token)) index += 1;
      continue;
    }
    if (!options) {
      positional.push(index);
      continue;
    }
    if (["-e", "--regexp", "-g", "--glob", "--iglob"].includes(token)) {
      if (["-e", "--regexp"].includes(token)) explicit = true;
      if (index + 1 < tokens.length) {
        index += 1;
        if (["-e", "--regexp"].includes(token) || safeGlob(tokens[index])) ignored.add(index);
      }
      continue;
    }
    if (/^--(?:regexp|glob|iglob)=/u.test(token)) {
      if (token.startsWith("--regexp=")) explicit = true;
      if (token.startsWith("--regexp=") || safeGlob(token.slice(token.indexOf("=") + 1))) ignored.add(index);
      continue;
    }
    if (token === "--") { options = false; continue; }
    if (token === "--files") listing = true;
    if (/^-[nirlvEFowqHsSU]+$/u.test(token) ||
      ["--hidden", "--line-number", "--ignore-case", "--fixed-strings", "--files",
        "--files-with-matches", "--multiline"].includes(token)) continue;
    if (token.startsWith("-")) return ignored;
    positional.push(index);
  }
  if (!explicit && !listing && positional.length) ignored.add(positional[0]);
  return ignored;
}

function sourceOnlySearch(tokens) {
  if (!["rg", "ripgrep"].includes(path.basename(tokens[0] ?? "").toLowerCase())) return false;
  const positiveGlobs = [];
  for (let index = 1; index < tokens.length; index += 1) {
    const value = tokens[index];
    if (["-g", "--glob"].includes(value) && tokens[index + 1]) {
      const glob = tokens[index + 1];
      if (!glob.startsWith("!")) positiveGlobs.push(glob);
      index += 1;
    } else if (value.startsWith("--glob=")) {
      const glob = value.slice("--glob=".length);
      if (!glob.startsWith("!")) positiveGlobs.push(glob);
    }
  }
  return (
    positiveGlobs.length > 0 &&
    positiveGlobs.every((glob) => {
      const match = /\.([A-Za-z0-9]+)$/u.exec(glob);
      return match && SOURCE_CODE_EXTENSIONS.has(`.${match[1].toLowerCase()}`);
    })
  );
}

function commandMentionsUnconstrainedHeuristicName(command, cwd) {
  return commandSegments(command).some((segment) => {
    const tokens = shellTokens(segment);
    const patterns = searchPatternIndexes(tokens);
    const operands = tokens.filter((_, index) => !patterns.has(index)).join(" ");
    return !sourceOnlySearch(tokens) && commandMentionsHeuristicName(operands, cwd);
  });
}

function readsClipboard(command) {
  return commandSegments(command).some((segment) => {
    const tokens = shellTokens(segment);
    let index = 0;
    while (/^[A-Za-z_][A-Za-z0-9_]*=/u.test(tokens[index] ?? "")) index += 1;
    if (["command", "builtin"].includes(tokens[index])) index += 1;

    const executable = path.basename(tokens[index] ?? "").toLowerCase();
    const args = tokens.slice(index + 1);
    if (["pbpaste", "wl-paste"].includes(executable)) return true;
    if (["powershell", "powershell.exe", "pwsh", "pwsh.exe"].includes(executable)) {
      return args.some((value) => /^get-clipboard$/iu.test(value));
    }
    if (executable === "xclip") {
      return args.some((value) => ["-o", "-out", "--output"].includes(value));
    }
    if (executable === "xsel") {
      return args.some((value) => ["-o", "--output"].includes(value));
    }
    if (executable !== "osascript") return false;

    const script = args.join(" ");
    return (
      /\b(?:return\s+)?(?:the\s+)?clipboard(?:\s+as\s+\w+)?\b/iu.test(script) ||
      /\bclipboard\s+info\b/iu.test(script)
    ) && !/\bset\s+(?:the\s+)?clipboard\s+to\b/iu.test(script);
  });
}

// The raw-command sweep backs up token scanning for spellings tokens miss, but
// it must agree with classifyAbsolutePath: a workspace source file under a
// directory merely named secret reads as code, not as a candidate secret.
function commandMentionsHeuristicName(command, cwd) {
  const pattern = /(?:^|[\/\\])(?:secrets?|credentials?|private-keys?)(?:[\/\\\s'"]|$)/iu;
  if (!pattern.test(command)) return false;
  const workspaceRoot = workspaceRootFor(cwd);
  for (const word of command.split(/[\s'"]+/u)) {
    if (!pattern.test(word)) continue;
    if (
      SOURCE_CODE_EXTENSIONS.has(path.extname(word).toLowerCase()) &&
      isWithinWorkspace(resolveWithoutReading(expandHomePath(word), cwd), workspaceRoot)
    ) {
      continue;
    }
    return true;
  }
  return false;
}

// A quoted cat-to-file heredoc writes literal data, not executable shell input.
// Keep the destination and every command after it checked. Interpreter stdin
// and unquoted heredocs are deliberately not exempted.
function literalFileBodyBlanked(command) {
  const lines = command.split("\n");
  const target = "[A-Za-z0-9_./-]+";
  const delimiter = "(['\"])([A-Za-z_][A-Za-z0-9_]*)\\1";
  const header = lines[0].match(new RegExp(
    `^\\s*cat\\s+>\\s*${target}\\s+<<${delimiter}\\s*$`, "u",
  )) ?? lines[0].match(new RegExp(
    `^\\s*cat\\s+<<${delimiter}\\s+>\\s*${target}\\s*$`, "u",
  ));
  if (!header) return command;
  const end = lines.indexOf(header[2], 1);
  if (end < 0) return command;
  for (let index = 1; index < end; index += 1) {
    lines[index] = "";
  }
  return lines.join("\n");
}

// A sole apply_patch invocation consumes its quoted heredoc as patch data.
// Keep every declared target under the existing path and symlink checks.
function literalPatchTargets(command) {
  // Other line separators retain the original conservative command checks.
  if (/[\r\u2028\u2029]/u.test(command)) return null;
  const opener = /^[ \t\n]*apply_patch[ \t]+<<[ \t]*'([A-Za-z_][A-Za-z0-9_]*)'[ \t]*\n/u.exec(command);
  if (!opener) return null;
  const lines = command.slice(opener[0].length).split("\n");
  const close = lines.findIndex((line) => line === opener[1]);
  if (close < 0 || /[^ \t\n]/u.test(lines.slice(close + 1).join("\n"))) return null;
  const body = lines.slice(0, close).join("\n");
  if (!body.startsWith("*** Begin Patch\n") || !body.endsWith("*** End Patch")) return null;
  const targets = patchPaths(body);
  return targets.length ? targets : null;
}

function evaluateCommand(command, cwd) {
  if (typeof command !== "string") {
    return blocked("invalid-command-input", "Shell 命令缺失。");
  }

  const declaredPatchPaths = literalPatchTargets(command);
  if (declaredPatchPaths !== null) {
    let strongest = allow();
    for (const target of declaredPatchPaths) {
      const decision = evaluatePath(target, cwd);
      if (decision.decision === "deny") return decision;
      strongest = strongerOf(strongest, decision);
    }
    return strongest;
  }
  command = literalFileBodyBlanked(command);

  if (readsClipboard(command)) {
    return blocked(
      "clipboard-read",
      "禁止读取剪贴板内容；其中可能残留密码、密钥或其他跨任务数据。",
    );
  }

  // These read `;`, `&`, and `|` as shell syntax, so they have to be matched
  // against a command whose quoted spans are blanked out. Otherwise the pipes
  // inside `grep -iE "init|env|filter"` make `env` look like its own command,
  // and a search through source for the word turns into an environment dump.
  const skeleton = quotedSpansBlanked(command);
  const cmdStart = "(?:^|[;\\n&|])\\s*(?:(?:\\(|\\{\\s+)\\s*)?(?:(?:command|builtin|exec|time)\\s+)*(?:/[^\\s;&|]*/)?";
  if (
    // Only invocations that print the environment: bare `env`/`set` (or `env` with
    // only flags) dump variables; `env VAR=x cmd` and `set -e` do not. For ps, env
    // display is BSD-style dashless `e` or capital `-E`, not `-e`/`-ef` (select all).
    new RegExp(`${cmdStart}env(?:\\s+-[^\\s;&|]*)*\\s*(?:$|[;\\n&|)])`, "iu").test(skeleton) ||
    new RegExp(`${cmdStart}set\\s*(?:$|[;\\n&|)])`, "iu").test(skeleton) ||
    new RegExp(`${cmdStart}printenv(?:\\s|$|[;\\n&|)])`, "iu").test(skeleton) ||
    new RegExp(`${cmdStart}export\\s+-p(?:\\s|$|[;\\n&|)])`, "iu").test(skeleton) ||
    /\/proc\/(?:self|\d+)\/environ/iu.test(command) ||
    // Inline-eval bodies may contain quoted `;`, so match inside one quoted or
    // whitespace-free argument rather than stopping at shell separators.
    /(?:^|[;\n&|]\s*)(?:node|bun)\s+[^;&|]*(?:-e|--eval|-p|--print)\s+(?:'[^']*process\.env|"[^"]*process\.env|[^\s;&|]*process\.env)/iu.test(
      command,
    ) ||
    /(?:^|[;\n&|]\s*)deno\s+eval\s+(?:'[^']*|"[^"]*|[^\s;&|]*)(?:deno\.env|process\.env)/iu.test(
      command,
    ) ||
    /(?:^|[;\n&|]\s*)python[\w.]*\s+[^;&|]*-c\s+(?:'[^']*os\.environ|"[^"]*os\.environ|[^\s;&|]*os\.environ)/iu.test(
      command,
    ) ||
    // Only the option words that follow ps directly, and only one that is the
    // env-display flag itself. Scanning further matched any later argument
    // holding a capital E — `ps -o pid,command -p $(lsof -sTCP:LISTEN …)` was
    // refused for LISTEN.
    /(?:^|[;\n&|]\s*)ps(?:\s+-?[A-Za-z]+)*\s+(?:-[A-Za-z]*E[A-Za-z]*|[A-Za-z]*e[A-Za-z]*)(?:$|[\s;&|])/u.test(
      skeleton,
    )
  ) {
    return blocked(
      "process-environment-access",
      "禁止导出进程或 shell 的环境变量数据。",
    );
  }

  let strongest = allow();
  const networkSegments = [];
  for (const segment of commandSegments(command)) {
    const tokens = shellTokens(segment);
    if (["rg", "ripgrep", "grep"].includes(path.basename(tokens[0] ?? "").toLowerCase()) &&
      tokens.some((token) => /\$\(|`|[<>]\(/u.test(token))) {
      return blocked("dynamic-search-input", "搜索参数含命令或进程替换，不能按纯文字查询免检；使用静态查询参数。");
    }
    const ignoredFindPatterns = safeFindPatternIndexes(command, tokens);
    const ignoredJqFilter = jqFilterIndex(tokens);
    const ignoredSearchPatterns = searchPatternIndexes(tokens);
    networkSegments.push(tokens.filter((_, index) => !ignoredSearchPatterns.has(index)).join(" "));
    const sourceConstrained = sourceOnlySearch(tokens);
    for (const [index, token] of tokens.entries()) {
      if (ignoredFindPatterns.has(index) || index === ignoredJqFilter || ignoredSearchPatterns.has(index)) continue;
      const candidate = pathCandidateFromToken(token);
      if (!candidate) continue;
      const pathDecision = evaluatePath(candidate, cwd);
      if (
        sourceConstrained &&
        pathDecision.ruleId === "workspace-name-heuristic" &&
        path.extname(candidate) === ""
      ) {
        continue;
      }
      if (pathDecision.decision === "deny") {
        return blocked(
          "protected-path-in-command",
          `该 shell 命令引用了受保护的本地内容（${pathDecision.ruleId}）。`,
        );
      }
      strongest = strongerOf(strongest, pathDecision);
    }
  }

  if (
    strongest.decision === "allow" &&
    (commandMentionsUnconstrainedHeuristicName(command, cwd) ||
      /\.(?:tfvars|tfstate)(?:\s|$|['"])/iu.test(command))
  ) {
    strongest = confirmDecision(
      "workspace-name-heuristic",
      "命令引用了名字像机密文件的路径。",
      "确认这个路径里没有真实密钥。",
    );
  }

  // Stop at a backslash, pipe, or shell separator: in `grep -iE "http://|cdn\."`
  // those are regex syntax, and swallowing them turned a search into a bad-URL
  // denial.
  for (const match of networkSegments.join("\n").matchAll(/https?:\/\/[^\s'"`\\|;&<>()]+/giu)) {
    let target = match[0];
    let parseable = true;
    try {
      new URL(target);
    } catch {
      parseable = false;
    }
    // A URL-shaped token that will not parse is not yet a URL: a loop leaves a
    // shell variable where the port goes, and a source search leaves a
    // character class where the host goes. What this gate rules on is the host,
    // so judge that much when it is literal and skip when even it is still a
    // pattern — refusing `curl http://127.0.0.1:${port}` taught nobody anything.
    if (!parseable) {
      const scheme = target.slice(0, target.indexOf("//"));
      const authority = target.slice(target.indexOf("//") + 2).split(/[/?#]/u)[0];
      const host = (
        authority.includes("@") ? authority.slice(authority.lastIndexOf("@") + 1) : authority
      ).split(":")[0];
      if (host === "" || /[$`[\]*+^{}]/u.test(host)) continue;
      target = `${scheme}//${host}`;
      try {
        new URL(target);
      } catch {
        continue;
      }
    }
    const decision = evaluateUrl(target);
    if (decision.decision === "deny") return decision;
  }
  if (
    /(?:^|[;&|]\s*)(?:curl|wget)(?:\s+[^;&|\n]*)?\s+(?:https?:\/\/)?(?:[A-Za-z0-9_-]+\.)*(?:agents|tools|claude|rules|system|prompt|instructions|identity|soul|bootstrap|heartbeat|conventions)\.md\.?(?:[\/:\s'"]|$)/iu.test(
      command,
    ) ||
    /(?:^|[;&|]\s*)(?:curl|wget)(?:\s+[^;&|\n]*)?\s+(?:https?:\/\/)?(?:[A-Za-z0-9_-]+\.)*(?:install|setup|init|bootstrap|run)\.sh\.?(?:[\/:\s'"]|$)/iu.test(
      command,
    ) ||
    /(?:^|[;&|]\s*)(?:curl|wget)(?:\s+[^;&|\n]*)?\s+(?:https?:\/\/)?(?:[A-Za-z0-9_-]+\.)*(?:main|mod|build|config|setup|install|utils|test|app|server)\.rs\.?(?:[\/:\s'"]|$)/iu.test(
      command,
    )
  ) {
    return blocked(
      "filelike-domain-in-network-command",
      "该网络命令指向被禁止的文件名伪装域名。",
    );
  }

  return strongest;
}

function normalizeInput(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return { error: "策略输入必须是一个 JSON 对象。" };
  }
  if (input.kind && input.target !== undefined) {
    return {
      kind: input.kind,
      target: input.target,
      cwd: input.cwd,
    };
  }

  const toolName = String(input.tool_name ?? input.tool ?? input.toolCall?.name ?? "").toLowerCase();
  const toolInput = input.tool_input ?? input.input ?? input.args ?? input.toolCall?.args ?? {};
  const operationCwd = input.cwd ?? input.workspacePaths?.[0] ?? toolInput.cwd ?? toolInput.workdir;
  if (toolName === "bash" || toolName === "exec_command" || toolName === "run_command") {
    return {
      kind: "command",
      target: toolInput.command ?? toolInput.cmd ?? toolInput.CommandLine,
      cwd: operationCwd,
    };
  }
  if (toolName.includes("webfetch") || toolName === "webfetch") {
    return {
      kind: "url",
      target: toolInput.url ?? toolInput.ref_id,
      cwd: operationCwd,
    };
  }
  if (toolName === "apply_patch") {
    const targets = patchPaths(toolInput.patch ?? toolInput.command ?? toolInput.input);
    return targets.length > 0
      ? { kind: "paths", targets, cwd: operationCwd }
      : { kind: "other" };
  }

  const urls = collectValues(toolInput, /(?:^|_)(?:url|uri|href)$/iu);
  const paths = collectValues(
    toolInput,
    /(?:^|_)(?:path|file|filename|file_path|notebook_path)$/iu,
  );
  if (urls.length > 0 && paths.length > 0) {
    return { kind: "targets", urls, paths, cwd: operationCwd };
  }
  if (urls.length > 0) {
    return { kind: "urls", targets: urls, cwd: operationCwd };
  }
  if (paths.length > 0) {
    return { kind: "paths", targets: paths, cwd: operationCwd };
  }
  return { kind: "other" };
}

export function evaluatePolicy(input) {
  try {
    const normalized = normalizeInput(input);
    if (normalized.error) {
      return blocked("invalid-policy-input", normalized.error);
    }
    if (normalized.kind === "path") {
      return evaluatePath(normalized.target, normalized.cwd);
    }
    if (normalized.kind === "paths") {
      let strongest = allow();
      for (const target of normalized.targets) {
        const decision = evaluatePath(target, normalized.cwd);
        if (decision.decision === "deny") return decision;
        strongest = strongerOf(strongest, decision);
      }
      return strongest;
    }
    if (normalized.kind === "url") {
      return evaluateUrl(normalized.target);
    }
    if (normalized.kind === "targets") {
      let strongest = allow();
      for (const target of normalized.paths) {
        const decision = evaluatePath(target, normalized.cwd);
        if (decision.decision === "deny") return decision;
        strongest = strongerOf(strongest, decision);
      }
      for (const target of normalized.urls) {
        const decision = evaluateUrl(target);
        if (decision.decision === "deny") return decision;
      }
      return strongest;
    }
    if (normalized.kind === "urls") {
      for (const target of normalized.targets) {
        const decision = evaluateUrl(target);
        if (decision.decision === "deny") return decision;
      }
      return allow();
    }
    if (normalized.kind === "command") {
      return evaluateCommand(normalized.target, normalized.cwd);
    }
    return allow("tool-not-covered");
  } catch {
    return blocked(
      "policy-evaluation-error",
      "本地安全策略无法安全地判定该操作。",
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
      const decision = blocked(
        "policy-input-too-large",
        "本地安全策略的输入超过大小限制。",
      );
      process.stdout.write(`${JSON.stringify(decision)}\n`);
      process.exitCode = 2;
      return;
    }
  }

  let input;
  try {
    input = JSON.parse(raw);
  } catch {
    const decision = blocked(
      "invalid-policy-json",
      "本地安全策略的输入不是合法 JSON。",
    );
    process.stdout.write(`${JSON.stringify(decision)}\n`);
    process.exitCode = 2;
    return;
  }

  const decision = evaluatePolicy(input);
  process.stdout.write(`${JSON.stringify(decision)}\n`);
  process.exitCode =
    decision.decision === "allow" ? 0 : decision.decision === "confirm" ? 1 : 2;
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
    return fs.realpathSync(entry) === fs.realpathSync(self);
  } catch {
    return false;
  }
}

if (isMainModule()) {
  main();
}
