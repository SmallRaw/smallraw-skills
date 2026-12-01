#!/usr/bin/env node

// Claude-compatible PreToolUse adapter: reads one hook payload from stdin,
// evaluates it with the policy module given as argv[2], and translates the
// host-neutral decision. Policy `allow` stays silent so native permissions
// remain authoritative; every guard failure denies (fail closed). Pass
// `--host codex` to use the local user-presence prompt for confirmations,
// because Codex PreToolUse currently cannot present native `ask`.

import path from "node:path";
import { pathToFileURL } from "node:url";
import { requestCodexConfirmation } from "./codex-confirm.mjs";

const MAX_INPUT_BYTES = 1024 * 1024;

// Echoing the incoming event keeps the reply valid if this guard is ever
// registered on something other than PreToolUse.
let hookEventName = "PreToolUse";

function emit(decision, reason) {
  if (hostName() === "antigravity") {
    if (decision === "deny") process.exitCode = denyExitCode();
    const mapped = decision === "ask" ? "force_ask" : decision;
    const payload = reason ? { decision: mapped, reason } : { decision: mapped };
    process.stdout.write(`${JSON.stringify(payload)}\n`);
    return;
  }
  if (decision === "allow") return;
  if (decision === "deny") process.exitCode = denyExitCode();
  process.stdout.write(
    `${JSON.stringify({
      hookSpecificOutput: {
        hookEventName,
        permissionDecision: decision,
        permissionDecisionReason: reason,
      },
    })}\n`,
  );
}

// A refusal works in two steps, and both have to arrive here. The policy
// supplies the first — what happened, and the spelling that does the same job
// without an approval. The second is what to do when there is no such spelling,
// and it cannot live in the guideline file: those load in well under one
// percent of sessions, while this line arrives every single time.
const WHEN_NO_SAFE_FORM =
  "换不成安全写法就停在这里：记下这一步和它要做的事，把不需要审批的先做完，收尾时一并提出来。不要改写命令重试。";

// A normal push is authorized at the conversational layer: the Git guideline
// already requires an explicit user request, while this deterministic gate
// still refuses unsafe transports. Every other confirmation uses the local
// user-presence prompt below rather than silently weakening the policy.
const CODEX_CONVERSATION_GATED_RULES = new Set(["git-push"]);

function reasonText(value, decision) {
  const parts = [value.reason ?? "该操作不被策略允许。", value.nextAction].filter(Boolean);
  if (decision === "deny") parts.push(WHEN_NO_SAFE_FORM);
  return `[${value.ruleId ?? "policy"}] ${parts.join(" ")}`;
}

// Hosts that fail open on a non-zero exit still honour an explicit blocking
// code. The installer sets this per host so a deny is signalled twice.
function denyExitCode() {
  const index = process.argv.indexOf("--deny-exit");
  if (index < 0) return 0;
  const value = Number(process.argv[index + 1]);
  return Number.isInteger(value) && value >= 0 ? value : 0;
}

function hostName() {
  const index = process.argv.indexOf("--host");
  return index < 0 ? null : process.argv[index + 1] ?? null;
}

function codexConfirmReason(value, confirmation) {
  const original = [`[${value.ruleId ?? "policy"}]`, value.reason, value.nextAction]
    .filter(Boolean)
    .join(" ");
  const tag =
    confirmation.status === "declined"
      ? "codex-confirm-declined"
      : confirmation.status === "timed-out"
        ? "codex-confirm-timeout"
        : "codex-confirm-unavailable";
  return `[${tag}] ${confirmation.reason} 原策略要求确认：${original} ${WHEN_NO_SAFE_FORM}`;
}

// Keep data strings out of the structural scan below. An apply_patch program
// can carry TypeScript such as a template-literal command property as plain
// text; reading that text as part of the surrounding JavaScript invents a
// shell command that will never run.
function structuralSource(source) {
  const output = Array.from(source, () => " ");
  const backtick = String.fromCharCode(96);
  const stack = [{ kind: "code", braceDepth: null }];

  for (let index = 0; index < source.length; index += 1) {
    const state = stack.at(-1);
    const character = source[index];
    const next = source[index + 1];

    if (state.kind === "line-comment") {
      if (character === "\n") {
        stack.pop();
        output[index] = character;
      }
      continue;
    }
    if (state.kind === "block-comment") {
      if (character === "*" && next === "/") {
        stack.pop();
        index += 1;
      }
      continue;
    }
    if (state.kind === "string") {
      if (character === "\\") index += 1;
      else if (character === state.quote) stack.pop();
      continue;
    }
    if (state.kind === "template") {
      if (character === "\\") {
        index += 1;
      } else if (character === backtick) {
        stack.pop();
      } else if (character === "$" && next === "{") {
        stack.push({ kind: "code", braceDepth: 0 });
        index += 1;
      }
      continue;
    }

    if (state.braceDepth === 0 && character === "}") {
      stack.pop();
      continue;
    }
    if (character === "/" && next === "/") {
      stack.push({ kind: "line-comment" });
      index += 1;
      continue;
    }
    if (character === "/" && next === "*") {
      stack.push({ kind: "block-comment" });
      index += 1;
      continue;
    }
    if (character === "'" || character === '"') {
      stack.push({ kind: "string", quote: character });
      continue;
    }
    if (character === backtick) {
      stack.push({ kind: "template" });
      continue;
    }

    output[index] = character;
    if (state.braceDepth !== null) {
      if (character === "{") state.braceDepth += 1;
      else if (character === "}") state.braceDepth -= 1;
    }
  }

  return output.join("");
}

// Codex's `exec` tool takes a JavaScript program that calls
// tools.exec_command({ cmd }), so the shell command is a literal inside source
// rather than a field the policy can read. Pull out what is statically knowable
// and report whether anything was built at runtime, which cannot be read here.
function extractEmbeddedCommands(source) {
  const commands = [];
  const commandCwds = [];
  let dynamic = false;
  const structure = structuralSource(source);
  const pattern =
    /(?:\b(?:cmd|command)|["'](?:cmd|command)["'])\s*:\s*(?:"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'|`((?:[^`\\]|\\.)*)`|([A-Za-z_$][\w$]*))/g;

  for (const match of source.matchAll(pattern)) {
    const colon = match.index + match[0].indexOf(":");
    if (structure[colon] !== ":") continue;
    const [, double, single, template, identifier] = match;
    if (identifier) {
      dynamic = true;
      continue;
    }
    const raw = double ?? single ?? template;
    if (raw === undefined) continue;
    if (template !== undefined && /\$\{/u.test(template)) dynamic = true;
    commands.push(decodeJsLiteral(raw));

    const object = enclosingObject(source, structure, match.index);
    const workdir = object
      ? literalWorkdir(object.source, source)
      : { value: undefined, dynamic: false };
    commandCwds.push(workdir.value);
    dynamic ||= workdir.dynamic;
  }
  const toolCalls = Array.from(
    structure.matchAll(/\btools\s*\.\s*([A-Za-z_$][\w$]*)\s*\(/gu),
    (match) => match[1],
  );
  const executionCalls = toolCalls.filter((name) => EXECUTION_TOOL.test(name)).length;
  const bashCalls = toolCalls.filter((name) => BASH_TOOL.test(name)).length;
  if (executionCalls > commands.length) dynamic = true;
  if (
    commands.length === 0 &&
    (/\b(?:exec_command|spawn|shell)\b/u.test(structure) || /\btools\s*\[/u.test(structure))
  ) {
    dynamic = true;
  }
  return { commands, commandCwds, dynamic, toolCalls: toolCalls.length, bashCalls };
}

function enclosingObject(source, structure, position) {
  const stack = [];
  for (let index = 0; index < position; index += 1) {
    if (structure[index] === "{") stack.push(index);
    else if (structure[index] === "}") stack.pop();
  }
  const start = stack.at(-1);
  if (start === undefined) return null;
  let depth = 0;
  for (let index = start; index < structure.length; index += 1) {
    if (structure[index] === "{") depth += 1;
    else if (structure[index] === "}") {
      depth -= 1;
      if (depth === 0) return { source: source.slice(start, index + 1) };
    }
  }
  return null;
}

function constantString(source, name) {
  const structure = structuralSource(source);
  const pattern =
    /\bconst\s+([A-Za-z_$][\w$]*)\s*=\s*(?:"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'|`((?:[^`\\]|\\.)*)`)\s*;/gu;
  for (const match of source.matchAll(pattern)) {
    if (match[1] !== name || structure[match.index] !== source[match.index]) continue;
    if (match[4] !== undefined && /\$\{/u.test(match[4])) return undefined;
    return decodeJsLiteral(match[2] ?? match[3] ?? match[4] ?? "");
  }
  return undefined;
}

function literalWorkdir(objectSource, enclosingSource) {
  const structure = structuralSource(objectSource);
  const pattern =
    /(?:\b(?:workdir|cwd)|["'](?:workdir|cwd)["'])\s*:\s*(?:"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'|`((?:[^`\\]|\\.)*)`|([A-Za-z_$][\w$]*))/gu;
  for (const match of objectSource.matchAll(pattern)) {
    const colon = match.index + match[0].indexOf(":");
    if (structure[colon] !== ":") continue;
    if (match[4]) {
      const value = constantString(enclosingSource, match[4]);
      return value === undefined ? { value, dynamic: true } : { value, dynamic: false };
    }
    if (match[3] !== undefined && /\$\{/u.test(match[3])) {
      return { value: undefined, dynamic: true };
    }
    return { value: decodeJsLiteral(match[1] ?? match[2] ?? match[3] ?? ""), dynamic: false };
  }
  return { value: undefined, dynamic: false };
}

function decodeJsLiteral(raw) {
  const simple = new Map([
    ["b", "\b"],
    ["f", "\f"],
    ["n", "\n"],
    ["r", "\r"],
    ["t", "\t"],
    ["v", "\v"],
  ]);
  let output = "";
  for (let index = 0; index < raw.length; index += 1) {
    const character = raw[index];
    if (character !== "\\" || index + 1 >= raw.length) {
      output += character;
      continue;
    }
    const escaped = raw[index + 1];
    index += 1;
    if (escaped === "\n") continue;
    if (escaped === "\r") {
      if (raw[index + 1] === "\n") index += 1;
      continue;
    }
    if (simple.has(escaped)) {
      output += simple.get(escaped);
      continue;
    }
    if (escaped === "x" && /^[0-9A-Fa-f]{2}$/u.test(raw.slice(index + 1, index + 3))) {
      output += String.fromCodePoint(Number.parseInt(raw.slice(index + 1, index + 3), 16));
      index += 2;
      continue;
    }
    if (escaped === "u") {
      const braced = /^\{([0-9A-Fa-f]{1,6})\}/u.exec(raw.slice(index + 1));
      if (braced) {
        output += String.fromCodePoint(Number.parseInt(braced[1], 16));
        index += braced[0].length;
        continue;
      }
      const digits = raw.slice(index + 1, index + 5);
      if (/^[0-9A-Fa-f]{4}$/u.test(digits)) {
        output += String.fromCodePoint(Number.parseInt(digits, 16));
        index += 4;
        continue;
      }
    }
    // Quotes, backslashes and legacy identity escapes all evaluate to the
    // escaped character in a JavaScript string literal.
    output += escaped;
  }
  return output;
}

// Any tool whose name says it runs things. Guessing which field carries the
// command is what let a payload through once; for these, search the whole
// thing rather than a field name someone happened to think of.
const EXECUTION_TOOL = /^(?:bash|sh|shell|exec|exec_command|run|run_command|run_terminal|terminal|command|process)/iu;
const BASH_TOOL = /^(?:bash|exec_command|run_command)$/iu;

// Translate Antigravity's camelCase PreToolUse payload (`toolCall: { name, args }`)
// into the normalized Claude-style shape every policy module already understands.
function normalizeHostPayload(input) {
  if (!input || typeof input !== "object") return input;
  if (!input.toolCall || typeof input.toolCall !== "object") return input;
  const rawName = String(input.toolCall.name ?? "");
  const lowered = rawName.toLowerCase();
  const args =
    input.toolCall.args && typeof input.toolCall.args === "object" ? input.toolCall.args : {};
  const cwd = input.cwd || input.workspacePaths?.[0] || args.cwd || args.workdir;
  if (lowered === "run_command") {
    return {
      ...input,
      cwd,
      tool_name: "Bash",
      tool_input: { ...args, command: args.CommandLine ?? args.command, cwd },
    };
  }
  if (lowered === "read_file") {
    return {
      ...input,
      cwd,
      tool_name: "Read",
      tool_input: { ...args, file_path: args.Path ?? args.path },
    };
  }
  if (lowered === "write_file") {
    return {
      ...input,
      cwd,
      tool_name: "Write",
      tool_input: {
        ...args,
        file_path: args.Path ?? args.path,
        content: args.Content ?? args.content,
      },
    };
  }
  if (lowered === "edit_file") {
    return {
      ...input,
      cwd,
      tool_name: "Edit",
      tool_input: { ...args, file_path: args.Path ?? args.path },
    };
  }
  return {
    ...input,
    cwd,
    tool_name: rawName,
    tool_input: args,
  };
}

function collectStrings(value, out = [], depth = 0) {
  if (depth > 6 || out.length > 64) return out;
  if (typeof value === "string") out.push(value);
  else if (Array.isArray(value)) for (const item of value) collectStrings(item, out, depth + 1);
  else if (value && typeof value === "object") {
    for (const item of Object.values(value)) collectStrings(item, out, depth + 1);
  }
  return out;
}

// Returns the shell commands a payload will run, however the host spells it.
function commandsFrom(input) {
  const toolInput = input?.tool_input ?? input?.input ?? input?.args ?? {};
  const toolName = String(input?.tool_name ?? input?.tool ?? "");

  if (!EXECUTION_TOOL.test(toolName)) {
    return { commands: [], commandCwds: [], dynamic: false, bash: false };
  }

  const direct = toolInput?.command ?? toolInput?.cmd ?? toolInput?.CommandLine;
  if (typeof direct === "string") {
    return {
      commands: [direct],
      commandCwds: [toolInput?.cwd ?? toolInput?.workdir ?? input?.cwd],
      dynamic: false,
      bash: BASH_TOOL.test(toolName),
    };
  }

  const commands = [];
  const commandCwds = [];
  let dynamic = false;
  let bash = BASH_TOOL.test(toolName);
  let nestedToolCalls = 0;
  for (const source of collectStrings(toolInput).concat(
    typeof input?.input === "string" ? [input.input] : [],
  )) {
    const found = extractEmbeddedCommands(source);
    commands.push(...found.commands);
    commandCwds.push(...found.commandCwds);
    dynamic ||= found.dynamic;
    bash ||= found.bashCalls > 0;
    nestedToolCalls += found.toolCalls;
  }
  // A tool that exists to run things, whose command we could not read, is not
  // evidence that nothing runs. A program made only of explicit non-execution
  // tool calls is different: its string arguments are data for those tools.
  if (commands.length === 0 && nestedToolCalls === 0) dynamic = true;
  return { commands, commandCwds, dynamic, bash };
}

const RANK = { allow: 0, confirm: 1, deny: 2 };

// A wrapper carries another command inside it. Every policy reads only the text
// it is handed, so without opening one, a push, a publish, a deletion and a
// secret read can ride through `bash -c '…'` or `$( … )` with every gate seeing
// nothing but a quoted string. Opening it is a choice, not a capability: the
// payload is a literal sitting right there.
const MAX_WRAPPER_DEPTH = 3;
// The command flag is a single-dash cluster that carries a lowercase `c`
// (`-c`, `-lc`, `-euc`, `-cx`), so matching only a lone `-c` token let
// `bash -lc 'cat .env'` — and every other bundled form — ride through unopened.
// Anything before it is a leading option: a long flag (`--login`), an option
// that takes its own argument (`-o pipefail`), or a short cluster without `c`.
const SHELL_DASH_C =
  /\b(?:ba|da|k|z)?sh\s+(?:(?:-o\s+\S+|--[A-Za-z][\w-]*|-[A-Zabd-z]+)\s+)*?-[A-Za-z]*c[A-Za-z]*\s+(?:'([^']*)'|"([^"]*)"|(\S+))/gu;
const LITERAL_ASSIGNMENT = /(?:^|[\s;&|])([A-Za-z_][A-Za-z0-9_]*)=("([^"$`]*)"|'([^']*)'|([^\s;&|'"$`]+))/gu;

// A quoted heredoc body is input to the receiving program, not shell source.
// Looking for backticks or $() inside it invented wrapper commands from
// JavaScript and documentation snippets. Unquoted bodies that really do ask
// the shell to expand a substitution stay visible.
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
      `(?:^|\\n)${match[1] ? "\\t*" : ""}${delimiter.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")}[ \\t]*(?=\\n|$)`,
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

// Bodies of $( ) and ` `, found without treating a quote inside one as if it
// belonged to the text around it. A substitution runs even inside double
// quotes, so only a single-quoted region hides one.
function substitutionBodies(command) {
  const bodies = [];
  let quote = "";
  for (let index = 0; index < command.length; index += 1) {
    const character = command[index];
    if (character === "\\" && quote !== "'") {
      index += 1;
      continue;
    }
    const opens =
      (quote !== "'" &&
        (character === "`" || (character === "$" && command[index + 1] === "("))) ||
      (quote === "" &&
        (character === "<" || character === ">") &&
        command[index + 1] === "(");
    if (opens) {
      const end = closingIndex(command, index);
      if (end !== -1) {
        bodies.push(
          character === "`"
            ? command.slice(index + 1, end - 1)
            : command.slice(index + 2, end - 1),
        );
        index = end - 1;
        continue;
      }
    }
    if (quote) {
      if (character === quote) quote = "";
      continue;
    }
    if (character === "'" || character === '"') quote = character;
  }
  return bodies;
}

function closingIndex(source, start) {
  if (source[start] === "`") {
    for (let index = start + 1; index < source.length; index += 1) {
      if (source[index] === "\\") index += 1;
      else if (source[index] === "`") return index + 1;
    }
    return -1;
  }
  let depth = 0;
  let quote = "";
  for (let index = start + 2; index < source.length; index += 1) {
    const character = source[index];
    if (quote) {
      if (character === "\\" && quote !== "'") index += 1;
      else if (character === quote) quote = "";
      continue;
    }
    if (character === "\\") index += 1;
    else if (character === "'" || character === '"') quote = character;
    else if (character === "(") depth += 1;
    else if (character === ")") {
      if (depth === 0) return index + 1;
      depth -= 1;
    }
  }
  return -1;
}

// A path parked in a variable earlier in the same command is still literal, so
// resolve those before deciding a payload cannot be read. `A=/path/to/adb;
// echo $($A shell …)` is readable; `bash -c "$CMD"` is not.
function withLiteralsResolved(payload, outer) {
  const values = new Map();
  LITERAL_ASSIGNMENT.lastIndex = 0;
  for (const match of outer.matchAll(LITERAL_ASSIGNMENT)) {
    values.set(match[1], match[3] ?? match[4] ?? match[5] ?? "");
  }
  return payload.replace(
    /\$\{([A-Za-z_][A-Za-z0-9_]*)\}|\$([A-Za-z_][A-Za-z0-9_]*)/gu,
    (whole, braced, bare) => values.get(braced ?? bare) ?? whole,
  );
}

// Unreadable means the command word itself only exists after expansion, not
// that an argument somewhere holds a variable.
function namesNoCommand(payload) {
  return /^\s*(?:\$|`)/u.test(payload) || payload.trim() === "";
}

const REMOTE_SSH_CLIENTS = new Set(["ssh", "autossh", "mosh", "slogin"]);
const SMALLSSH_CLIENTS = new Set(["smallssh", "ssh-client"]);
const SMALLSSH_VALUE_FLAGS = new Set([
  "--client", "-client",
  "--data-dir", "-data-dir",
  "--broker-key", "-broker-key",
  "--read-root", "-read-root",
]);
const PREFIX_WRAPPERS = new Set(["command", "builtin", "exec", "nohup", "nice", "time", "timeout", "stdbuf", "env"]);
const ADB_VALUE_FLAGS = new Set(["-s", "-H", "-P", "-L", "-t"]);
const SHELL_HERE_STRING =
  /\b(?:ba|da|k|z)?sh(?:\s+-[A-Za-z]+)*\s+<<<\s*(?:'([^']*)'|"([^"]*)"|(\S+))/gu;

// Split a shell line into top-level command segments without breaking inside
// quotes, escapes, or command substitutions. Used only to tell whether a
// `sh -c` literal sits inside a remote `ssh`/`adb shell` command (which runs
// on another device, not this machine) versus a local segment.
function splitShellSegments(source) {
  const segments = [];
  let current = "";
  let quote = "";
  let escaped = false;
  let subshellDepth = 0;
  let braceDepth = 0;

  for (let index = 0; index < source.length; index += 1) {
    const ch = source[index];
    const next = source[index + 1];
    if (escaped) {
      current += ch;
      escaped = false;
      continue;
    }
    if (ch === "\\" && quote !== "'") {
      current += ch;
      escaped = true;
      continue;
    }
    if (
      (quote !== "'" && (ch === "`" || (ch === "$" && next === "("))) ||
      (quote === "" && (ch === "<" || ch === ">") && next === "(")
    ) {
      const end = closingIndex(source, index);
      if (end !== -1) {
        current += source.slice(index, end);
        index = end - 1;
        continue;
      }
    }
    if (quote) {
      current += ch;
      if (ch === quote) quote = "";
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      current += ch;
      continue;
    }
    if (ch === "#" && (current === "" || /\s$/u.test(current))) {
      while (index < source.length && source[index] !== "\n") index += 1;
      if (current.trim()) segments.push(current.trim());
      current = "";
      continue;
    }
    if (ch === "(" && current.trim() === "") {
      subshellDepth += 1;
      continue;
    }
    if (ch === ")" && subshellDepth > 0) {
      subshellDepth -= 1;
      if (current.trim()) segments.push(current.trim());
      current = "";
      continue;
    }
    if (ch === "{" && current.trim() === "" && /[\s\n]/u.test(next ?? "")) {
      braceDepth += 1;
      continue;
    }
    if (
      ch === "}" &&
      braceDepth > 0 &&
      (current.trim() === "" || /[\s;]/u.test(source[index - 1] ?? "")) &&
      (index + 1 >= source.length || /[\s;\n|&)]/u.test(next ?? ""))
    ) {
      braceDepth -= 1;
      if (current.trim()) segments.push(current.trim());
      current = "";
      continue;
    }
    if (ch === ";" || ch === "\n") {
      if (current.trim()) segments.push(current.trim());
      current = "";
      continue;
    }
    if ((ch === "&" && next === "&") || (ch === "|" && next === "|")) {
      if (current.trim()) segments.push(current.trim());
      current = "";
      index += 1;
      continue;
    }
    if (ch === "|" || ch === "&") {
      if (current.trim()) segments.push(current.trim());
      current = "";
      continue;
    }
    current += ch;
  }
  if (current.trim()) segments.push(current.trim());
  return segments;
}

function leadingWords(segment, limit = 12) {
  const words = [];
  let token = "";
  let quote = "";
  let escaped = false;
  for (let index = 0; index < segment.length && words.length < limit; index += 1) {
    const ch = segment[index];
    if (escaped) {
      token += ch;
      escaped = false;
      continue;
    }
    if (ch === "\\" && quote !== "'") {
      escaped = true;
      continue;
    }
    if (quote) {
      if (ch === quote) quote = "";
      else token += ch;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      continue;
    }
    if (/\s/u.test(ch)) {
      if (token) {
        words.push(token);
        token = "";
      }
      continue;
    }
    token += ch;
  }
  if (token) words.push(token);
  return words;
}

function isRemoteTransportSegment(segment) {
  const words = leadingWords(segment);
  let index = 0;
  while (index < words.length) {
    const word = words[index];
    if (/^[A-Za-z_][A-Za-z0-9_]*=/u.test(word)) {
      index += 1;
      continue;
    }
    const base = word.split("/").at(-1).toLowerCase();
    if (PREFIX_WRAPPERS.has(base)) {
      index += 1;
      while (index < words.length && (words[index].startsWith("-") || /^[A-Za-z_][A-Za-z0-9_]*=/u.test(words[index]))) {
        index += 1;
      }
      continue;
    }
    if (REMOTE_SSH_CLIENTS.has(base)) return true;
    if (SMALLSSH_CLIENTS.has(base)) {
      index += 1;
      while (index < words.length && words[index].startsWith("-")) {
        const flag = words[index];
        if (flag === "--") {
          index += 1;
          break;
        }
        index += flag.includes("=") || !SMALLSSH_VALUE_FLAGS.has(flag) ? 1 : 2;
      }
      return (words[index] ?? "").toLowerCase() === "exec";
    }
    if (base === "adb") {
      index += 1;
      while (index < words.length && words[index].startsWith("-")) {
        const flag = words[index];
        index += ADB_VALUE_FLAGS.has(flag) ? 2 : 1;
      }
      return (words[index] ?? "").toLowerCase() === "shell";
    }
    return false;
  }
  return false;
}

// OpenSSH `-o ProxyCommand=...` and `-o LocalCommand=...` execute on THIS
// machine even when SSH targets a remote host. Extract them here so git, npm,
// and local-secrets policies see them too, not only guidelines-security-shell.
function sshLocalOptionCommands(segment) {
  const commands = [];
  const words = leadingWords(segment, 64);
  for (let index = 0; index < words.length; index += 1) {
    const word = words[index];
    let optRaw = null;
    if (word === "-o") {
      optRaw = words[index + 1] ?? "";
      index += 1;
    } else if (word.startsWith("-o") && word.length > 2) {
      optRaw = word.slice(2);
    }
    if (!optRaw) continue;
    const match = /^(proxycommand|localcommand)(?:\s*=\s*|\s+)(.*)$/iu.exec(optRaw.trim());
    if (!match) continue;
    const cmd = match[2].trim().replace(/^["']|["']$/gu, "");
    if (cmd && cmd.toLowerCase() !== "none") commands.push(cmd);
  }
  return commands;
}

function wrappedCommands(command, depth = 0) {
  const payloads = [];
  let unreadable = false;
  if (depth >= MAX_WRAPPER_DEPTH) return { payloads, unreadable };
  const shellSource = stripHeredocBodies(command);

  const found = [];
  for (const segment of splitShellSegments(shellSource)) {
    // Remote ssh / adb shell / smallssh exec arguments run on the remote host or
    // handheld, not locally — do not extract `sh -c '...'` from them as local
    // commands. Self-targeted SSH is denied separately by guidelines-security-shell.
    // Substitutions (`$(...)` / backticks outside single quotes) and OpenSSH
    // `-o ProxyCommand` / `-o LocalCommand` still execute locally, so always
    // inspect them across all policies.
    if (!isRemoteTransportSegment(segment)) {
      SHELL_DASH_C.lastIndex = 0;
      for (const match of segment.matchAll(SHELL_DASH_C)) {
        const literal = match[1] ?? match[2];
        if (literal === undefined) unreadable = true;
        else found.push(literal);
      }
      SHELL_HERE_STRING.lastIndex = 0;
      for (const match of segment.matchAll(SHELL_HERE_STRING)) {
        const literal = match[1] ?? match[2];
        if (literal === undefined) unreadable = true;
        else found.push(literal);
      }
    } else {
      found.push(...sshLocalOptionCommands(segment));
    }
    found.push(...substitutionBodies(segment));
  }

  for (const body of found) {
    const resolved = withLiteralsResolved(body, shellSource);
    if (namesNoCommand(resolved)) {
      unreadable = true;
      continue;
    }
    payloads.push(resolved);
    const deeper = wrappedCommands(resolved, depth + 1);
    payloads.push(...deeper.payloads);
    unreadable ||= deeper.unreadable;
  }
  return { payloads, unreadable };
}

async function main() {
  const policyArg = process.argv[2];

  // Always drain stdin before deciding anything. Exiting while the host is still
  // writing the payload can break its pipe, which surfaces as a hook error
  // rather than as this guard's verdict.
  let raw = "";
  let oversized = false;
  for await (const chunk of process.stdin) {
    if (oversized) continue;
    raw += chunk;
    if (Buffer.byteLength(raw) > MAX_INPUT_BYTES) oversized = true;
  }

  if (!policyArg) {
    emit("deny", "[guard-misconfigured] 未向 guard hook 传入策略模块路径。");
    return;
  }
  if (oversized) {
    emit("deny", "[guard-input-too-large] hook 载荷超过 guard 的大小限制。");
    return;
  }

  let input;
  try {
    input = JSON.parse(raw);
  } catch {
    emit("deny", "[guard-invalid-json] hook 载荷不是合法 JSON。");
    return;
  }
  if (typeof input?.hook_event_name === "string" && input.hook_event_name) {
    hookEventName = input.hook_event_name;
  } else if (typeof input?.hookEventName === "string" && input.hookEventName) {
    hookEventName = input.hookEventName;
  }
  input = normalizeHostPayload(input);

  let evaluatePolicy;
  try {
    ({ evaluatePolicy } = await import(pathToFileURL(path.resolve(policyArg)).href));
    if (typeof evaluatePolicy !== "function") throw new Error("missing evaluatePolicy export");
  } catch {
    emit("deny", "[guard-policy-unavailable] 无法加载策略模块。");
    return;
  }

  // A nested payload carries its commands inside source code, so evaluate each
  // one and keep the strictest verdict rather than handing the policy something
  // it will read as "not a shell call" and wave through.
  const embedded = commandsFrom(input);
  let value;
  if (embedded.commands.length > 1 || embedded.dynamic) {
    value = { decision: "allow", ruleId: "no-command-found" };
    for (const [index, command] of embedded.commands.entries()) {
      const cwd = embedded.commandCwds[index] ?? input?.cwd;
      const each = await evaluatePolicy({
        ...input,
        cwd,
        tool_name: "Bash",
        tool_input: { command, cwd },
      });
      if (RANK[each?.decision] > RANK[value.decision]) value = each;
    }
    if (embedded.dynamic && value.decision === "allow") {
      value = {
        decision: "confirm",
        ruleId: "unreadable-embedded-command",
        reason: "该调用在运行时拼装命令，静态检查读不到最终会执行什么。",
        nextAction: "改用字面量命令，或确认这段程序实际会执行的内容。",
      };
    }
  } else if (embedded.commands.length === 1) {
    const cwd = embedded.commandCwds[0] ?? input?.cwd;
    value = await evaluatePolicy({
      ...input,
      cwd,
      tool_name: "Bash",
      tool_input: { ...(input?.tool_input ?? {}), command: embedded.commands[0], cwd },
    });
  } else {
    // await tolerates a policy that returns a promise; a sync one is unaffected.
    value = await evaluatePolicy(input);
  }

  // Then read whatever those commands were carrying. This is what keeps a gate
  // from going blind on `bash -c 'git push && rm -rf x'`: the payload is judged
  // by the same policy, as the command it is.
  let unreadableWrapper = false;
  if (embedded.bash) {
    for (const [index, command] of embedded.commands.entries()) {
      const cwd = embedded.commandCwds[index] ?? input?.cwd;
      const carried = wrappedCommands(command);
      unreadableWrapper ||= carried.unreadable;
      for (const payload of carried.payloads) {
        const each = await evaluatePolicy({
          ...input,
          cwd,
          tool_name: "Bash",
          tool_input: { ...(input?.tool_input ?? {}), command: payload, cwd },
        });
        if (RANK[each?.decision] > RANK[value?.decision ?? "allow"]) value = each;
      }
    }
  }
  // A payload that only exists once the shell expands it cannot be judged at
  // all, and letting it past would blind every gate at once rather than one.
  if (unreadableWrapper && RANK[value?.decision ?? "allow"] < RANK.deny) {
    value = {
      decision: "deny",
      ruleId: "unreadable-wrapper",
      reason: "这条命令要执行的内容藏在变量里，展开之前读不出来。",
      nextAction: "把命令平铺写出来。",
    };
  }

  if (
    !value ||
    typeof value !== "object" ||
    !["allow", "confirm", "deny"].includes(value.decision)
  ) {
    emit("deny", "[guard-invalid-decision] 策略返回了无法识别的决策。");
    return;
  }
  if (value.decision === "allow") {
    emit("allow");
  } else if (value.decision === "deny") {
    emit("deny", reasonText(value, "deny"));
  } else if (value.decision === "confirm") {
    if (hostName() === "codex") {
      if (!CODEX_CONVERSATION_GATED_RULES.has(value.ruleId)) {
        const confirmation = requestCodexConfirmation(input, value);
        if (!confirmation.approved) emit("deny", codexConfirmReason(value, confirmation));
      }
    } else {
      emit("ask", reasonText(value, "confirm"));
    }
  }
}

main().catch(() => {
  emit("deny", "[guard-evaluation-error] guard 在判定该操作时失败。");
});
