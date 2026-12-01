import assert from "node:assert/strict";
import test from "node:test";
import { evaluatePolicy } from "../scripts/policy.mjs";

const cwd = process.cwd();
const check = (command) => evaluatePolicy({ tool_name: "Bash", tool_input: { command }, cwd });
const patch = (target, body = "event.key", operation = "Add") =>
  `apply_patch <<'PATCH'\n*** Begin Patch\n*** ${operation} File: ${target}\n+${body}\n*** End Patch\nPATCH`;

test("keyboard event.key is source text, not a credential path", () => {
  assert.equal(check(patch("src/editor.tsx")).decision, "allow");
});

test("ordinary add, update, delete and move targets keep their path semantics", () => {
  for (const operation of ["Add", "Update", "Delete"]) {
    assert.equal(check(patch("src/editor.tsx", "event.key", operation)).decision, "allow");
  }
  const command = "apply_patch <<'PATCH'\n*** Begin Patch\n*** Update File: src/old.tsx\n*** Move to: src/new.tsx\n@@\n-a\n+b\n*** End Patch\nPATCH";
  assert.equal(check(command).decision, "allow");
});

test("protected add, update, delete and move destinations remain denied", () => {
  for (const operation of ["Add", "Update", "Delete"]) {
    for (const target of ["fixtures/.env", "fixtures/signing.key", "fixtures/account.p12"]) {
      assert.equal(check(patch(target, "event.key", operation)).decision, "deny");
    }
  }
  const command = "apply_patch <<'PATCH'\n*** Begin Patch\n*** Update File: src/old.tsx\n*** Move to: fixtures/signing.key\n@@\n-a\n+b\n*** End Patch\nPATCH";
  assert.equal(check(command).decision, "deny");
});

test("commands following a quoted patch keep their original checks", () => {
  assert.equal(check(patch("src/editor.tsx", "plain") + "\ncat fixtures/.env").decision, "deny");
  assert.equal(check(patch("src/editor.tsx", "plain") + "\nprintenv").decision, "deny");
});

test("a second terminator cannot hide commands after the first one", () => {
  assert.equal(check(patch("src/editor.tsx", "plain") + "\ncat fixtures/signing.key\nPATCH").decision, "deny");
});

test("unquoted and interpreter heredocs do not gain the patch exception", () => {
  assert.equal(check(patch("src/editor.tsx").replace("<<'PATCH'", "<<PATCH")).decision, "deny");
  assert.equal(check("bash <<'PATCH'\ncat fixtures/.env\nPATCH").decision, "deny");
});

test("only ASCII shell whitespace may surround the sole invocation", () => {
  for (const space of ["\u00a0", "\u2003", "\ufeff"]) {
    assert.equal(check(space + patch("src/editor.tsx")).decision, "deny");
    assert.equal(check(patch("src/editor.tsx") + "\n" + space).decision, "deny");
  }
  assert.equal(check(" \t\n" + patch("src/editor.tsx") + "\n \t").decision, "allow");
});

test("quoted source examples are inert while actual reads stay denied", () => {
  assert.equal(check(patch("src/example.tsx", "const example = `printenv`; // $(not_executed)")).decision, "allow");
  for (const command of ["cat fixtures/.env", "cat fixtures/signing.key", "printenv", "pbpaste"]) {
    assert.equal(check(command).decision, "deny");
  }
});

test("a shell newline does not hide an actual environment dump", () => {
  for (const command of ["printenv", "env", "set", "export -p"]) {
    assert.equal(check("printf ready\n" + command).ruleId, "process-environment-access");
    assert.equal(check("printf ready\n" + command + "\nprintf done").ruleId, "process-environment-access");
  }
});
