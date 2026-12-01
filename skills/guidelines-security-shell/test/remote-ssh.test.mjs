import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { evaluateCommand, evaluatePolicy } from "../scripts/policy.mjs";

const cwd = process.cwd();

test("allows SSH and adb shell targeting external remote hosts and handhelds", () => {
  for (const cmd of [
    'ssh deck@192.168.1.50 "sudo systemctl restart gamescope"',
    'ssh root@10.0.0.5 "sudo dmesg"',
    'ssh -p 2222 deck@192.168.1.50 "su -c id"',
    'ssh -J bastion.example.com deck@192.168.1.50 "sudo reboot"',
    'adb shell "su -c dmesg"',
    'adb -s 192.168.1.88:5555 shell "su -c id"',
    'smallssh exec handheld "sudo systemctl restart gamescope"',
    'smallssh --client agy exec prod-node "sudo dmesg"',
    'ssh-client --data-dir /tmp/s exec deck "su -c id"',
    'smallssh hosts',
  ]) {
    const verdict = evaluateCommand(cmd, cwd);
    assert.equal(verdict.decision, "allow", `${cmd} -> ${JSON.stringify(verdict)}`);
  }
});

test("denies SSH targeting loopback, zero, obfuscated IPv4, and IPv6 self addresses", () => {
  for (const cmd of [
    'ssh localhost "sudo id"',
    'ssh root@localhost. "id"',
    'ssh sub.localhost "id"',
    'ssh localhost.localdomain "id"',
    'ssh 127.0.0.1 "sudo rm -rf /tmp/x"',
    'ssh 127.0.1.1 "id"',
    'ssh 127.255.255.254 "id"',
    'ssh 0.0.0.0 "sudo id"',
    'ssh 127.1 "sudo id"',
    'ssh 2130706433 "sudo id"',
    'ssh 0x7f000001 "sudo id"',
    'ssh 0177.0.0.1 "sudo id"',
    'ssh 0 "sudo id"',
    'ssh ::1 "sudo id"',
    'ssh root@[::1]:2222 "sudo id"',
    'ssh 0:0:0:0:0:0:0:1 "sudo id"',
    'ssh :: "sudo id"',
    'ssh ::ffff:127.0.0.1 "sudo id"',
    'ssh ::ffff:7f00:1 "sudo id"',
    'ssh ssh://root@127.0.0.1:2222 "sudo id"',
    'ssh -p 2222 -tt localhost "sudo id"',
    'autossh -M 0 localhost "sudo id"',
    'mosh localhost -- sudo id',
    'smallssh exec localhost "sudo id"',
    'smallssh --client agy exec 127.0.0.1 "sudo id"',
    'ssh-client session exec ::1 1h 10m',
    'smallssh exec $TARGET "sudo id"',
  ]) {
    const verdict = evaluateCommand(cmd, cwd);
    assert.equal(verdict.decision, "deny", `${cmd} should be denied`);
    assert.equal(verdict.ruleId, "self-ssh-bypass", `${cmd} -> ${JSON.stringify(verdict)}`);
  }
});

test("denies SSH targeting own hostname, own interface IPs, or dynamic host variables", () => {
  const hn = os.hostname();
  const shortHn = hn.split(".")[0];
  const ownIps = Object.values(os.networkInterfaces())
    .flat()
    .filter((entry) => entry?.address && !entry.internal)
    .map((entry) => entry.address.split("%")[0]);

  const cases = [
    `ssh ${hn} "sudo id"`,
    `ssh ${shortHn}.local "sudo id"`,
    'ssh $TARGET "sudo id"',
    'ssh root@$HOST "id"',
    'ssh -o HostName=127.0.0.1 handheld "sudo id"',
    'ssh -o "HostName localhost" handheld "sudo id"',
    'ssh -J localhost deck@192.168.1.50 "id"',
    'ssh -o ProxyJump=127.0.0.1 deck@192.168.1.50 "id"',
    ...ownIps.slice(0, 2).map((ip) => `ssh ${ip.includes(":") ? `[${ip}]` : ip} "sudo id"`),
  ];

  for (const cmd of cases) {
    const verdict = evaluateCommand(cmd, cwd);
    assert.equal(verdict.decision, "deny", `${cmd} should be denied`);
    assert.equal(verdict.ruleId, "self-ssh-bypass", `${cmd} -> ${JSON.stringify(verdict)}`);
  }
});

test("resolves -F ssh_config aliases to block self-pointing aliases while allowing remote ones", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ssh-cfg-test-"));
  const cfg = path.join(dir, "config");
  fs.writeFileSync(
    cfg,
    [
      "Host trap-local",
      "  HostName 127.0.0.1",
      "",
      "Host my-handheld",
      "  HostName 192.168.1.50",
      "  User deck",
      "",
    ].join("\n"),
  );
  try {
    const blocked = evaluateCommand(`ssh -F ${cfg} trap-local "sudo id"`, cwd);
    assert.equal(blocked.decision, "deny");
    assert.equal(blocked.ruleId, "self-ssh-bypass");

    const allowed = evaluateCommand(`ssh -F ${cfg} my-handheld "sudo systemctl status foo"`, cwd);
    assert.equal(allowed.decision, "allow");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("still gates local ProxyCommand/LocalCommand and local redirects on remote SSH", () => {
  const proxy = evaluateCommand('ssh -o ProxyCommand="sudo id" deck@192.168.1.50 id', cwd);
  assert.equal(proxy.decision, "deny");
  assert.equal(proxy.ruleId, "privilege-escalation");

  const redir = evaluateCommand('ssh deck@192.168.1.50 "echo x" > /etc/hosts', cwd);
  assert.notEqual(redir.decision, "allow");
});

test("treats ~/.gemini state as agent quarters while protecting Antigravity rule surfaces", () => {
  const home = os.homedir();
  for (const cmd of [
    `echo x > ${home}/.gemini/antigravity-cli/brain/conv-1/note.md`,
    `echo x > ${home}/.gemini/antigravity-cli/hud/usage-cache.json`,
    `echo x > ${home}/.gemini/antigravity/cache/state.json`,
  ]) {
    assert.equal(evaluateCommand(cmd, cwd).decision, "allow", cmd);
  }
  for (const cmd of [
    `echo x > ${home}/.gemini/config/hooks.json`,
    `echo x > ${home}/.gemini/config/mcp_config.json`,
    `echo x > ${home}/.gemini/config/plugins/p/plugin.json`,
    `echo x > ${home}/.gemini/antigravity-cli/settings.json`,
    `echo x > ${home}/.gemini/antigravity-cli/skills/agy-setup/SKILL.md`,
  ]) {
    assert.notEqual(evaluateCommand(cmd, cwd).decision, "allow", cmd);
  }

  // Also works through Antigravity write_file payload directly
  const writeHook = evaluatePolicy({
    hookEventName: "PreToolUse",
    cwd,
    toolCall: {
      name: "write_file",
      args: { Path: `${home}/.gemini/config/hooks.json`, Content: "{}" },
    },
  });
  assert.notEqual(writeHook.decision, "allow");
});
