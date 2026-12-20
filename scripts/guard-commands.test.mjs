// Tests for hooks/guard-commands.mjs: which commands a session may not run on the owner's machine.
// Run: node --test scripts/guard-commands.test.mjs

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { refusal } from "./hooks/guard-commands.mjs";
import { hookShell } from "./test-support.mjs";

const ROOT = join(fileURLToPath(import.meta.url), "..", "..");
const HOOK = join(ROOT, "scripts", "hooks", "guard-commands.mjs");

test("refuses the Windows shell's launchers, wherever a command starts and inside a nested shell", () => {
  for (const c of [
    // The command that put "Windows cannot find '--test-threads'" on the owner's screen.
    'cmd //c "start /belownormal /wait /b  --test-threads 4"',
    "cmd /c start notepad",
    "CMD.EXE /C start x",
    "start foo.exe",
    "Start-Process notepad -ArgumentList x",
    "start-process x",
    "saps x",
    "cd x; explorer .",
    "C:/Windows/explorer.exe C:/x",
    "Invoke-Item a.txt",
    "ls && ii .",
    "Get-ChildItem | ForEach-Object { Start-Process $_ }",
    'powershell -NoProfile -Command "Start-Process x"',
    "pwsh -c 'explorer .'",
  ]) {
    const why = refusal(c);
    assert.match(why ?? "", /Windows shell.*Run the program directly/s, c);
  }
});

test("refuses npx and an online package install, and says what to run instead", () => {
  for (const c of ["npx vitest run", "cd apps/shell && npx tsc", "FOO=1 npx x", "C:/tools/npx.cmd x", "pnpm dlx foo", "npm exec foo", 'bash -c "npx foo"']) {
    assert.match(refusal(c) ?? "", /can download and run a package\. Run a tool the repository installs with `pnpm exec <tool>`/, c);
  }
  for (const c of ["pnpm -C apps/shell dlx foo", "npm --prefix apps/shell exec foo", "npm -w shell exec foo"]) {
    assert.match(refusal(c) ?? "", /can download and run a package/, `an option before the subcommand: ${c}`);
  }
  for (const c of [
    "pnpm install",
    "npm i",
    "npm ci",
    "npm install -g pnpm@12",
    "pnpm add left-pad",
    "yarn",
    "yarn add x",
    "pnpm update",
    // An option, or a wrapper, before the subcommand.
    "pnpm -C apps/shell install",
    "pnpm --dir apps/shell install",
    "npm --prefix apps/shell install",
    "pnpm -w add x",
    "corepack pnpm install",
    "yarn --cwd apps/shell",
  ]) {
    assert.match(refusal(c) ?? "", /installs packages online\. Install the interface's packages with `node scripts\/install-packages\.mjs`/, c);
  }
});

// Each backend has its own word under one reserved prefix.
const OWNER_WORDS = ["ERSA_OWNER_ALLOWS_REAL_CLAUDE", "ERSA_OWNER_ALLOWS_REAL_ANTIGRAVITY"];

test("refuses a command that sets the owner's variable for a real backend, in any shell, quoted or in a heredoc", () => {
  for (const word of OWNER_WORDS) for (const raw of [
    "ERSA_OWNER_ALLOWS_REAL_CLAUDE=1 pnpm exec playwright test live/shelf.live.ts",
    "export ERSA_OWNER_ALLOWS_REAL_CLAUDE=1",
    "ERSA_OWNER_ALLOWS_REAL_CLAUDE=1; export ERSA_OWNER_ALLOWS_REAL_CLAUDE",
    "export ERSA_OWNER_ALLOWS_REAL_CLAUDE",
    "declare -x ERSA_OWNER_ALLOWS_REAL_CLAUDE=1",
    "printf -v ERSA_OWNER_ALLOWS_REAL_CLAUDE 1",
    '$env:ERSA_OWNER_ALLOWS_REAL_CLAUDE = "1"; pnpm exec playwright test',
    '${env:ERSA_OWNER_ALLOWS_REAL_CLAUDE} = "1"',
    "setx ERSA_OWNER_ALLOWS_REAL_CLAUDE 1",
    "reg add HKCU\\Environment /v ERSA_OWNER_ALLOWS_REAL_CLAUDE /d 1",
    "cd apps/shell && env ERSA_OWNER_ALLOWS_REAL_CLAUDE=1 node live/run.mjs",
    'bash -c "ERSA_OWNER_ALLOWS_REAL_CLAUDE=1 node x.mjs"',
    "powershell -Command \"$env:ERSA_OWNER_ALLOWS_REAL_CLAUDE='1'; node x.mjs\"",
    'cmd /c "set ERSA_OWNER_ALLOWS_REAL_CLAUDE=1 && node x.mjs"',
    // A quoted argument or a heredoc can set it too.
    '[Environment]::SetEnvironmentVariable("ERSA_OWNER_ALLOWS_REAL_CLAUDE", "1", "User")',
    "[System.Environment]::SetEnvironmentVariable('ERSA_OWNER_ALLOWS_REAL_CLAUDE','1')",
    'Set-Item -Path "env:ERSA_OWNER_ALLOWS_REAL_CLAUDE" -Value 1',
    "New-Item env:ERSA_OWNER_ALLOWS_REAL_CLAUDE -Value 1",
    'env "ERSA_OWNER_ALLOWS_REAL_CLAUDE=1" node x.mjs',
    "bash <<'EOF'\nexport ERSA_OWNER_ALLOWS_REAL_CLAUDE=1\nnode x.mjs\nEOF",
    "node -e \"process.env.ERSA_OWNER_ALLOWS_REAL_CLAUDE='1'\"",
    "node -e 'process.env[\"ERSA_OWNER_ALLOWS_REAL_CLAUDE\"] = \"1\"'",
    "node -e \"spawnSync('x', { env: { ...process.env, ERSA_OWNER_ALLOWS_REAL_CLAUDE: '1' } })\"",
  ]) {
    const c = raw.replaceAll("ERSA_OWNER_ALLOWS_REAL_CLAUDE", word);
    assert.match(refusal(c) ?? "", new RegExp(`sets ${word}, which only the owner sets.*for one run on the real backend.*search for the name alone.*git commit -F <file>`), c);
  }
});

test("allows a command that only names the owner's variable, reads it, or names one outside the prefix", () => {
  for (const word of OWNER_WORDS) for (const raw of [
    'grep -rn "ERSA_OWNER_ALLOWS_REAL_CLAUDE" apps/shell/live',
    "rg ERSA_OWNER_ALLOWS_REAL_CLAUDE docs",
    "git log -S ERSA_OWNER_ALLOWS_REAL_CLAUDE --oneline",
    'git commit -m "Live checks: the harness skips a real check without ERSA_OWNER_ALLOWS_REAL_CLAUDE"',
    "git commit -F - <<'EOF'\nThe page names ERSA_OWNER_ALLOWS_REAL_CLAUDE.\nEOF",
    "echo $env:ERSA_OWNER_ALLOWS_REAL_CLAUDE",
    'if ($env:ERSA_OWNER_ALLOWS_REAL_CLAUDE -eq "1") { "set" }',
    'test "$ERSA_OWNER_ALLOWS_REAL_CLAUDE" == 1',
    "Get-ChildItem env:ERSA_OWNER_ALLOWS_REAL_CLAUDE",
    "node -e \"console.log(process.env.ERSA_OWNER_ALLOWS_REAL_CLAUDE === '1')\"",
    "echo ERSA_OWNER_ALLOWS_REALLY=1",
  ]) {
    const c = raw.replaceAll("ERSA_OWNER_ALLOWS_REAL_CLAUDE", word);
    assert.equal(refusal(c), null, c);
  }
});

test("allows ordinary commands, an offline install, and text that only names a refused command", () => {
  for (const c of [
    "pnpm start",
    "npm start",
    "npm run build",
    "pnpm exec vitest",
    "pnpm install --offline",
    "node scripts/install-packages.mjs",
    "echo start",
    "Start-Sleep 1",
    "cargo test -p ersa-core",
    "gh pr view 1 --json body",
    'git log --format="%h start"',
    'git commit -m "never run npx or Start-Process"',
    "git commit -F - <<'EOF'\nnpx is gone\nstart here\nEOF\ngit log",
    "cat > a.md <<EOF\nexplorer .\nEOF",
    "$x = @'\nnpx\n'@; echo $x",
    // An apostrophe in a here-string's body would open a quote if the body were read as code.
    "$x = @'\nit's\nnpx\n'@; echo $x",
    // A nested shell named inside quoted text or a heredoc is data too.
    "git commit -m \"refuse bash -c 'npx foo' and cmd /c start x\"",
    "git commit -F - <<'EOF'\ncmd /c start x\nEOF",
    // A heredoc inside a nested shell's command is data as well.
    "bash -c 'cat <<EOF\nnpx\nEOF'",
    "yarn build",
    "npm run exec-thing",
    "pnpm -C apps/shell exec vitest run",
    "pnpm --filter shell run install",
    "corepack pnpm install --offline",
    "",
  ]) {
    assert.equal(refusal(c), null, c);
  }
});

function hook(command, run = (input) => spawnSync(process.execPath, [HOOK], { input, encoding: "utf8" })) {
  return run(JSON.stringify({ tool_name: "Bash", tool_input: { command } }));
}

test("the hook exits 2 with the reason on a refused command and 0 otherwise, and lets a payload it can't read through", () => {
  const blocked = hook("npx foo");
  assert.equal(blocked.status, 2);
  assert.match(blocked.stderr, /^Blocked: `npx foo` can download/);
  const owner = hook("export ERSA_OWNER_ALLOWS_REAL_CLAUDE=1");
  assert.equal(owner.status, 2);
  assert.match(owner.stderr, /^Blocked: the command sets ERSA_OWNER_ALLOWS_REAL_CLAUDE/);
  assert.equal(hook("git status").status, 0);
  assert.equal(spawnSync(process.execPath, [HOOK], { input: "not json", encoding: "utf8" }).status, 0);
});

// The hook as Claude Code runs it: the command .claude/settings.json gives for Bash and PowerShell.
test("settings run it on Bash and PowerShell commands, and it blocks from there", () => {
  const settings = JSON.parse(readFileSync(join(ROOT, ".claude", "settings.json"), "utf8"));
  const entry = settings.hooks.PreToolUse.find((h) => h.matcher === "Bash|PowerShell");
  const { command } = entry.hooks.find((h) => h.command.includes("guard-commands.mjs"));
  const r = hook("Start-Process x", (input) =>
    spawnSync(hookShell(), ["-c", command], { cwd: ROOT, input, env: { ...process.env, CLAUDE_PROJECT_DIR: ROOT }, encoding: "utf8" }),
  );
  assert.equal(r.status, 2, r.stderr);
});
