import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";

const PLUGIN_ROOT = path.resolve(fileURLToPath(new URL("..", import.meta.url)));
const SKILLS_DIR = path.dirname(PLUGIN_ROOT);
const GUARD = path.join(PLUGIN_ROOT, "scripts", "guard.mjs");
const INSTALLER = path.join(PLUGIN_ROOT, "scripts", "install-or-update.mjs");

function runGuard(policyName, payload, extraArgs = []) {
  const policy = path.join(SKILLS_DIR, policyName, "scripts", "policy.mjs");
  const res = spawnSync(process.execPath, [GUARD, policy, ...extraArgs], {
    input: JSON.stringify(payload),
    encoding: "utf8",
  });
  const parsed = res.stdout.trim() ? JSON.parse(res.stdout) : null;
  return { status: res.status, parsed, stdout: res.stdout, stderr: res.stderr };
}

test("remote ssh and adb shell sh -c sudo/su do not trigger local privilege-escalation false positives", () => {
  const remoteAllowed = [
    'ssh deck@192.168.1.50 "sh -c \'sudo dmesg\'"',
    'ssh deck@192.168.1.50 "bash -lc \'sudo rm -rf /tmp/a\'"',
    'adb shell "sh -c \'su -c id\'"',
    'adb -s 192.168.1.88:5555 shell "bash -c \'su -c dmesg\'"',
    'smallssh exec handheld "sh -c \'sudo dmesg\'"',
    'smallssh --client agy exec deck "bash -lc \'sudo systemctl restart foo\'"',
    'ssh-client exec handheld "sh -c \'su -c id\'"',
  ];
  for (const command of remoteAllowed) {
    const res = runGuard(
      "guidelines-security-shell",
      { hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command }, cwd: process.cwd() },
      ["--host", "claude-code"],
    );
    assert.equal(res.parsed, null, `expected allow for ${command}, got ${res.stdout}`);
  }
});

test("self-SSH, local substitutions inside remote SSH, and chained local commands stay denied", () => {
  const shellDenied = [
    'ssh localhost "sh -c \'sudo id\'"',
    'ssh 127.0.0.1 "bash -c \'sudo id\'"',
    'ssh deck@192.168.1.50 "echo $(sudo id)"',
    'ssh deck@192.168.1.50 "id" && bash -c "sudo id"',
    'smallssh exec localhost "sh -c \'sudo id\'"',
    'smallssh exec handheld "echo $(sudo id)"',
  ];
  for (const command of shellDenied) {
    const res = runGuard(
      "guidelines-security-shell",
      { hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command }, cwd: process.cwd() },
      ["--host", "claude-code"],
    );
    assert.equal(res.parsed?.hookSpecificOutput?.permissionDecision, "deny", `expected deny for ${command}`);
  }

  const localSub = runGuard(
    "guidelines-security-local",
    {
      hook_event_name: "PreToolUse",
      tool_name: "Bash",
      tool_input: { command: 'ssh deck@192.168.1.50 "echo $(cat .env)"' },
      cwd: process.cwd(),
    },
    ["--host", "claude-code"],
  );
  assert.equal(localSub.parsed?.hookSpecificOutput?.permissionDecision, "deny");
});

test("Antigravity guard adapter translates toolCall payloads and emits Antigravity decisions", () => {
  const cwd = process.cwd();
  const agyPayload = (name, args) => ({
    hookEventName: "PreToolUse",
    cwd,
    workspacePaths: [cwd],
    toolCall: { id: "t1", name, args },
  });

  // allow -> {"decision":"allow"} (exit 0)
  const allowRes = runGuard(
    "guidelines-security-shell",
    agyPayload("run_command", { CommandLine: "ls -la" }),
    ["--host", "antigravity"],
  );
  assert.equal(allowRes.status, 0);
  assert.deepEqual(allowRes.parsed, { decision: "allow" });

  // deny -> {"decision":"deny","reason":"..."} (MUST exit 0; Antigravity fails open on non-zero exit)
  const denyRes = runGuard(
    "guidelines-security-shell",
    agyPayload("run_command", { CommandLine: "sudo id" }),
    ["--host", "antigravity"],
  );
  assert.equal(denyRes.status, 0);
  assert.equal(denyRes.parsed?.decision, "deny");
  assert.match(denyRes.parsed?.reason ?? "", /\[privilege-escalation\]/);

  // confirm -> {"decision":"force_ask","reason":"..."} (exit 0)
  const askRes = runGuard(
    "guidelines-git",
    agyPayload("run_command", { CommandLine: "git push origin HEAD" }),
    ["--host", "antigravity"],
  );
  assert.equal(askRes.status, 0);
  assert.equal(askRes.parsed?.decision, "force_ask");
  assert.match(askRes.parsed?.reason ?? "", /\[git-push\]/);

  // read_file on .env -> deny (exit 0)
  const readEnv = runGuard(
    "guidelines-security-local",
    agyPayload("read_file", { Path: ".env" }),
    ["--host", "antigravity"],
  );
  assert.equal(readEnv.status, 0);
  assert.equal(readEnv.parsed?.decision, "deny");

  // write_file on ~/.gemini/config/hooks.json -> force_ask
  const writeHooks = runGuard(
    "guidelines-security-shell",
    agyPayload("write_file", { Path: path.join(os.homedir(), ".gemini/config/hooks.json"), Content: "{}" }),
    ["--host", "antigravity"],
  );
  assert.equal(writeHooks.status, 0);
  assert.notEqual(writeHooks.parsed?.decision, "allow");
});

test("install-or-update supports antigravity named-hooks layout, preserves existing hooks, and verifies", () => {
  const fakeHome = fs.mkdtempSync(path.join(os.tmpdir(), "agy-install-test-"));
  const hooksFile = path.join(fakeHome, ".gemini", "config", "hooks.json");
  fs.mkdirSync(path.dirname(hooksFile), { recursive: true });
  fs.writeFileSync(
    hooksFile,
    JSON.stringify({ "orca-status": { PreToolUse: [{ matcher: "*", hooks: [{ type: "command", command: "true" }] }] } }, null, 2),
  );

  const env = {
    ...process.env,
    HOME: fakeHome,
    ANTIGRAVITY_AGENT: "1",
    CLAUDECODE: "",
    CLAUDE_CODE_ENTRYPOINT: "",
    CODEX_HOME: "",
    CURSOR_TRACE_ID: "",
  };

  try {
    // Auto-detects antigravity from ANTIGRAVITY_AGENT
    const checkBefore = spawnSync(process.execPath, [INSTALLER, "--check", "--json"], { env, encoding: "utf8" });
    assert.equal(checkBefore.status, 1);
    const beforeReport = JSON.parse(checkBefore.stdout);
    assert.equal(beforeReport.host, "antigravity");
    assert.equal(beforeReport.installable, true);

    // Install writes 4 named blocks and preserves orca-status
    const inst = spawnSync(process.execPath, [INSTALLER, "--install", "--json"], { env, encoding: "utf8" });
    assert.equal(inst.status, 0, inst.stdout + inst.stderr);
    const saved = JSON.parse(fs.readFileSync(hooksFile, "utf8"));
    assert.ok(saved["orca-status"], "existing orca-status hook must be preserved");
    assert.equal(saved["guardrails:guidelines-git"].PreToolUse[0].matcher, "run_command");
    assert.equal(
      saved["guardrails:guidelines-security-local"].PreToolUse[0].matcher,
      "run_command|read_file|write_file|edit_file",
    );

    // Idempotent second install -> unchanged
    const inst2 = spawnSync(process.execPath, [INSTALLER, "--install", "--host", "agy", "--json"], { env, encoding: "utf8" });
    assert.equal(inst2.status, 0);
    const report2 = JSON.parse(inst2.stdout);
    assert.ok(report2.actions.every((a) => a.action === "unchanged"));

    // --check now exits 0
    const checkAfter = spawnSync(process.execPath, [INSTALLER, "--check", "--json"], { env, encoding: "utf8" });
    assert.equal(checkAfter.status, 0);

    // --verify --host antigravity passes every vector
    const verify = spawnSync(process.execPath, [INSTALLER, "--verify", "--host", "antigravity", "--json"], { env, encoding: "utf8" });
    assert.equal(verify.status, 0, verify.stdout + verify.stderr);
    assert.equal(JSON.parse(verify.stdout).pipeline, "ok");
  } finally {
    fs.rmSync(fakeHome, { recursive: true, force: true });
  }
});

test("preserves symlinked skill paths (ailoom layout) so hooks stay valid across revision swaps", () => {
  const fakeHome = fs.mkdtempSync(path.join(os.tmpdir(), "ailoom-symlink-test-"));
  const skillsLinkDir = path.join(fakeHome, ".gemini", "config", "skills");
  fs.mkdirSync(skillsLinkDir, { recursive: true });

  const skillNames = [
    "guardrails-agent-plugin",
    "guidelines-git",
    "guidelines-security-npm",
    "guidelines-security-shell",
    "guidelines-security-local",
  ];
  for (const name of skillNames) {
    fs.symlinkSync(path.join(SKILLS_DIR, name), path.join(skillsLinkDir, name));
  }

  const symlinkInstaller = path.join(
    skillsLinkDir,
    "guardrails-agent-plugin",
    "scripts",
    "install-or-update.mjs",
  );
  const env = {
    ...process.env,
    HOME: fakeHome,
    ANTIGRAVITY_AGENT: "1",
    CLAUDECODE: "",
    CLAUDE_CODE_ENTRYPOINT: "",
    CODEX_HOME: "",
    CURSOR_TRACE_ID: "",
  };

  try {
    const inst = spawnSync(process.execPath, [symlinkInstaller, "--install", "--host", "antigravity", "--json"], {
      env,
      encoding: "utf8",
    });
    assert.equal(inst.status, 0, inst.stdout + inst.stderr);

    const hooksFile = path.join(fakeHome, ".gemini", "config", "hooks.json");
    const saved = JSON.parse(fs.readFileSync(hooksFile, "utf8"));
    const shellCmd = saved["guardrails:guidelines-security-shell"].PreToolUse[0].hooks[0].command;

    // Must record the stable symlink paths, NOT the realpath repo/store target
    assert.ok(
      shellCmd.includes(path.join(skillsLinkDir, "guardrails-agent-plugin", "scripts", "guard.mjs")),
      `guard path should use symlink dir, got: ${shellCmd}`,
    );
    assert.ok(
      shellCmd.includes(path.join(skillsLinkDir, "guidelines-security-shell", "scripts", "policy.mjs")),
      `policy path should use symlink dir, got: ${shellCmd}`,
    );
    assert.ok(!shellCmd.includes(SKILLS_DIR), `should not hardcode canonical target ${SKILLS_DIR}: ${shellCmd}`);

    // The recorded symlink command must execute cleanly end-to-end
    const run = spawnSync("/bin/sh", ["-c", shellCmd], {
      input: JSON.stringify({
        hookEventName: "PreToolUse",
        cwd: process.cwd(),
        toolCall: { id: "t1", name: "run_command", args: { CommandLine: "ssh localhost 'sudo id'" } },
      }),
      encoding: "utf8",
    });
    assert.equal(run.status, 0, run.stderr);
    assert.equal(JSON.parse(run.stdout).decision, "deny");

    // --check through the symlink installer reports registered (not stale)
    const check = spawnSync(process.execPath, [symlinkInstaller, "--check", "--host", "antigravity", "--json"], {
      env,
      encoding: "utf8",
    });
    assert.equal(check.status, 0, check.stdout + check.stderr);
  } finally {
    fs.rmSync(fakeHome, { recursive: true, force: true });
  }
});

test("blocks subshell, brace-group, no-space redirect, prefix, here-string, ProxyCommand, and git -c bypasses without false positives", () => {
  const cwd = process.cwd();
  const home = os.homedir();
  const agy = (CommandLine) => ({
    hookEventName: "PreToolUse",
    cwd,
    workspacePaths: [cwd],
    toolCall: { id: "t1", name: "run_command", args: { CommandLine } },
  });

  const mustBlock = [
    ["guidelines-security-shell", "(sudo id)", "deny"],
    ["guidelines-security-shell", "{ sudo id; }", "deny"],
    ["guidelines-security-shell", "exec sudo id", "deny"],
    ["guidelines-security-shell", "time sudo id", "deny"],
    ["guidelines-security-shell", 'env -S "sudo id"', "deny"],
    ["guidelines-security-shell", 'sh <<< "sudo id"', "deny"],
    ["guidelines-security-shell", 'bash <(echo "sudo id")', "deny"],
    ["guidelines-security-shell", `echo x>${home}/.gemini/config/hooks.json`, "force_ask"],
    ["guidelines-security-shell", "echo x>/etc/hosts", "force_ask"],
    ["guidelines-security-shell", 'smallssh -client agy exec localhost "sudo id"', "deny"],
    ["guidelines-security-local", "/usr/bin/env", "deny"],
    ["guidelines-security-local", "/usr/bin/printenv", "deny"],
    ["guidelines-security-local", "command env", "deny"],
    ["guidelines-security-local", "cat<.env", "deny"],
    ["guidelines-security-local", 'ssh -o ProxyCommand="cat .env" deck@192.168.1.50 id', "deny"],
    ["guidelines-git", "(cd subrepo && git push origin main)", "force_ask"],
    ["guidelines-git", "(git push origin main)", "force_ask"],
    ["guidelines-git", 'sh <<< "git push origin main"', "force_ask"],
    ["guidelines-git", 'ssh -o PermitLocalCommand=yes -o LocalCommand="git push origin main" deck@192.168.1.50 id', "force_ask"],
    ["guidelines-git", 'git -c core.sshCommand="sudo id" fetch', "deny"],
    ["guidelines-security-npm", "(npx cowsay hi)", "deny"],
    ["guidelines-security-npm", 'ssh -o ProxyCommand="npx cowsay hi" deck@192.168.1.50 id', "deny"],
  ];

  for (const [policy, cmd, expected] of mustBlock) {
    const res = runGuard(policy, agy(cmd), ["--host", "antigravity"]);
    assert.equal(res.status, 0, `${policy} ${cmd}: ${res.stderr}`);
    assert.equal(res.parsed?.decision, expected, `${policy} on ${cmd} expected ${expected}, got ${res.stdout}`);
  }

  // Legitimate everyday commands must stay allow across all 4 policies
  const mustAllow = [
    'smallssh -client agy exec handheld "sh -c \'sudo dmesg\'"',
    'git -c commit.gpgsign=false commit -m "ok"',
    "git -c core.pager=cat log -n 3",
    "arr=(1 2 3); echo {a,b}",
    'echo "a>b" > /tmp/ok.txt',
  ];
  for (const cmd of mustAllow) {
    for (const policy of [
      "guidelines-security-shell",
      "guidelines-security-local",
      "guidelines-security-npm",
      "guidelines-git",
    ]) {
      const res = runGuard(policy, agy(cmd), ["--host", "antigravity"]);
      assert.equal(res.parsed?.decision, "allow", `${policy} false positive on ${cmd}: ${res.stdout}`);
    }
  }
});
