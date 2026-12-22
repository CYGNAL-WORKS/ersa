// Tests for redact.mjs, and a guard over every committed recording and golden
// file. Run: node --test scripts/redact.test.mjs

import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import {
  CHECKOUT,
  EMAIL_RE,
  HOME_RE,
  MUNGED_HOME_RE,
  PLACEHOLDER_EMAIL,
  PLACEHOLDER_HOME,
  PLACEHOLDER_MUNGED_REPO,
  PLACEHOLDER_ORG,
  PLACEHOLDER_PLAN,
  PLACEHOLDER_REPO,
  PLACEHOLDER_USAGE,
  PLACEHOLDER_UUID,
  REPO,
  accountDetails,
  expandMcpConfig,
  expandRepo,
  nextFixtureNumber,
  redact,
  repoRules,
  scrubUserName,
  secretsIn,
  writeRecording,
} from "./redact.mjs";

const ROOT = join(fileURLToPath(import.meta.url), "..", "..");

test("redacts the account email and organization", () => {
  const line = '{"account":{"email":"jo.doe@mail.com","organization":"jo.doe@mail.com\'s Organization"}}';
  assert.equal(redact(line), `{"account":{"email":"${PLACEHOLDER_EMAIL}","organization":"${PLACEHOLDER_ORG}"}}`);
});

test("redacts the organization id", () => {
  const line = '{"type":"credential_org","organizationUuid":"1b2c3d4e-0000-4000-8000-123456789abc"}';
  assert.equal(redact(line), `{"type":"credential_org","organizationUuid":"${PLACEHOLDER_UUID}"}`);
});

test("redacts the home directory in every spelling", () => {
  for (const [input, rest, expected] of [
    ["C:\\Users\\jo\\AppData", "\\AppData"],
    ["C:/Users/jo/AppData", "/AppData"],
    ["C:\\\\Users\\\\jo\\\\AppData", "\\\\AppData"],
    ["c:\\users\\jo", ""],
    ["/Users/jo/src", "/src"],
    ["/home/jo/src", "", "/home/user/src"],
    ["projects\\C--Users-jo-AppData", "", "projects\\C--Users-user-AppData"],
  ]) {
    assert.equal(redact(input), expected ?? PLACEHOLDER_HOME + rest, input);
  }
});

test("redacts the repository's path in every spelling, plain and munged, and leaves its neighbours", () => {
  assert.ok(REPO.includes("/"), REPO);
  const back = REPO.replace(/\//g, "\\");
  const escaped = REPO.replace(/\//g, "\\\\");
  const munged = REPO.replace(/[^A-Za-z0-9]/g, "-");
  for (const [input, expected] of [
    [`${REPO}/scripts/x.mjs`, `${PLACEHOLDER_REPO}/scripts/x.mjs`],
    [`cwd ${back}\\.claude\\worktrees\\w`, `cwd ${PLACEHOLDER_REPO}\\.claude\\worktrees\\w`],
    [`"${escaped}\\\\a"`, `"${PLACEHOLDER_REPO}\\\\a"`],
    [REPO.toLowerCase(), PLACEHOLDER_REPO],
    [`Temp\\claude\\${munged}\\00000000-0000-0000-0000-000000000000`, `Temp\\claude\\${PLACEHOLDER_MUNGED_REPO}\\00000000-0000-0000-0000-000000000000`],
    [`projects\\${munged}--claude-worktrees-w\\memory`, `projects\\${PLACEHOLDER_MUNGED_REPO}--claude-worktrees-w\\memory`],
    [`(${REPO}) ${REPO}. ${REPO}:12 ${REPO}.git`, `(${PLACEHOLDER_REPO}) ${PLACEHOLDER_REPO}. ${PLACEHOLDER_REPO}:12 ${PLACEHOLDER_REPO}.git`],
  ]) {
    assert.equal(redact(input), expected, input);
    assert.equal(redact(expected), expected, expected);
  }
  // Neighbours are other folders: the repository rule leaves them alone (the
  // home rule may still rewrite them on a runner whose checkout is under /home).
  const neighbours = redact(`${REPO}2/x ${REPO}-x ${munged}2`);
  assert.ok(!neighbours.includes(PLACEHOLDER_REPO) && !neighbours.includes(PLACEHOLDER_MUNGED_REPO), neighbours);
});

test("the repository rules hold for a Unix path, whose munged form starts with a dash", () => {
  const { plain, munged } = repoRules("/home/runner/work/ersa/ersa");
  assert.equal("cwd /home/runner/work/ersa/ersa/x (/home/runner/work/ersa/ersa).".replace(plain, "R"), "cwd R/x (R).");
  assert.equal("/home/runner/work/ersa/ersa2 \\home\\runner\\work\\ersa\\ersa".replace(plain, "R"), "/home/runner/work/ersa/ersa2 R");
  assert.equal("projects\\-home-runner-work-ersa-ersa--claude-w".replace(munged, "M"), "projects\\M--claude-w");
  assert.equal("x-home-runner-work-ersa-ersa".replace(munged, "M"), "x-home-runner-work-ersa-ersa");
});

test("expands the repository placeholder, to this checkout, for a file the CLI reads", () => {
  assert.ok(CHECKOUT === REPO || CHECKOUT.startsWith(REPO + "/"), `${CHECKOUT} under ${REPO}`);
  assert.equal(redact(`${CHECKOUT}/x`), `${PLACEHOLDER_REPO}${CHECKOUT.slice(REPO.length)}/x`);
  assert.equal(expandRepo(`{"args":["${PLACEHOLDER_REPO}/scripts/s.mjs"]}`), `{"args":["${CHECKOUT}/scripts/s.mjs"]}`);
  const dir = mkdtempSync(join(tmpdir(), "ersa-redact-"));
  try {
    const fixture = join(dir, "fixture.json");
    writeFileSync(fixture, `{"cwd":"${PLACEHOLDER_REPO}"}`);
    const args = ["--max-turns", "3", "--mcp-config", fixture, "prompt"];
    const cli = expandMcpConfig(args);
    assert.deepEqual(cli.toSpliced(3, 1), ["--max-turns", "3", "--mcp-config", "prompt"]);
    assert.notEqual(dirname(cli[3]), dir, "the copy lives in a scratch directory of its own");
    assert.deepEqual(args, ["--max-turns", "3", "--mcp-config", fixture, "prompt"], "the recorded arguments keep the file as given");
    assert.equal(readFileSync(cli[3], "utf8"), `{"cwd":"${CHECKOUT}"}`);
    rmSync(dirname(cli[3]), { recursive: true, force: true });
    const none = ["--max-turns", "3"];
    assert.equal(expandMcpConfig(none), none);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("leaves other paths and placeholders alone", () => {
  const text = `C:\\Windows\\System32 C:\\Users\\Public\\x ${PLACEHOLDER_HOME}/x ${PLACEHOLDER_EMAIL} ${PLACEHOLDER_REPO}/y`;
  assert.equal(redact(text), text);
});

test("redacts the plan's name", () => {
  const line = '{"account":{"organization":"Example Org","subscriptionType":"Claude Mega" }}';
  const out = redact(line);
  assert.equal(out, `{"account":{"organization":"Example Org","subscriptionType":"${PLACEHOLDER_PLAN}" }}`);
  assert.equal(redact(out), out);
  assert.equal(redact('{"subscriptionType": null}'), '{"subscriptionType": null}');
});

test("redacts every rate-limit window's utilization, to a share of the same type", () => {
  const line = '{"unifiedWindows":{"seven_day":{"utilization":0.37,"resetsAt":1},"five_hour":{"utilization": 1.2e-1},"opus_week":{"utilization":1}}}';
  const out = redact(line);
  assert.equal(out, `{"unifiedWindows":{"seven_day":{"utilization":${PLACEHOLDER_USAGE},"resetsAt":1},"five_hour":{"utilization": ${PLACEHOLDER_USAGE}},"opus_week":{"utilization":${PLACEHOLDER_USAGE}}}}`);
  assert.equal(typeof JSON.parse(out).unifiedWindows.seven_day.utilization, "number");
  assert.equal(redact('{"utilization":null}'), '{"utilization":null}');
});

test("redacts the pair of ids in a synced plugin's path, in every spelling of its separators", () => {
  const a = "4c1d2e3f-0000-4000-8000-0123456789ab";
  const b = "9a8b7c6d-1111-4111-9111-ba9876543210";
  for (const sep of ["\\", "\\\\", "/"]) {
    const line = `plugins${sep}synced${sep}${a}_${b}${sep}code-review`;
    const out = redact(line);
    assert.equal(out, `plugins${sep}synced${sep}${PLACEHOLDER_UUID}_${PLACEHOLDER_UUID}${sep}code-review`, line);
    assert.equal(redact(out), out);
  }
});

test("names the line and field of each account detail left as recorded, never its value", () => {
  const text = [
    '{"subscriptionType":"Claude Mega","utilization":0.37}',
    `{"subscriptionType":"${PLACEHOLDER_PLAN}","utilization":${PLACEHOLDER_USAGE}}`,
    'plugins\\synced\\4c1d2e3f-0000-4000-8000-0123456789ab_9a8b7c6d-1111-4111-9111-ba9876543210',
  ].join("\n");
  const found = accountDetails(text);
  assert.deepEqual(found, [
    { line: 1, field: "subscriptionType" },
    { line: 1, field: "utilization" },
    { line: 3, field: "synced plugin ids" },
  ]);
  assert.ok(!JSON.stringify(found).includes("Mega") && !JSON.stringify(found).includes("0.37"));
  assert.deepEqual(accountDetails(redact(text)), []);
});

test("a new fixture takes one past the highest number in its folder, whatever the gaps", () => {
  const dir = mkdtempSync(join(tmpdir(), "ersa-number-"));
  try {
    assert.equal(nextFixtureNumber(dir), "00");
    for (const f of ["00-a.jsonl", "00-a.meta.json", "01-b.jsonl", "05-c.jsonl", "notes.txt"]) writeFileSync(join(dir, f), "");
    mkdirSync(join(dir, "record"));
    writeFileSync(join(dir, "record", "40-d.jsonl"), "");
    assert.equal(nextFixtureNumber(dir), "06");
    writeFileSync(join(dir, "99-e.jsonl"), "");
    assert.equal(nextFixtureNumber(dir), "100");
    // A recording of another kind counts only the files of its own
    // extension, which `00-a.meta.json` has too.
    assert.equal(nextFixtureNumber(dir, ".json"), "01");
    writeFileSync(join(dir, "07-f.json"), "");
    assert.equal(nextFixtureNumber(dir, ".json"), "08");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// Values a test invents to look like what a sign-in could leak. None is real.
const FAKE_OAUTH_TOKEN = "sk-ant-oat01-" + "Zq3vXk9TmB2wLp7RcY4nHs8dJf6GaE1u".repeat(3);
const FAKE_JWT = "eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.c2lnbmF0dXJlLXBhcnQ";
const FAKE_CODE = "Xk9TmB2wLp7RcY4nHs8dJf6GaE1uZq3v";

test("a token, a key or an authorization code fails the check, which names its line and kind and never its value", () => {
  for (const [line, kind] of [
    [`{"accessToken":"${FAKE_OAUTH_TOKEN}"}`, "an Anthropic key or token"],
    [`stored ${FAKE_OAUTH_TOKEN} for later`, "an Anthropic key or token"],
    ["ANTHROPIC_API_KEY=sk-ant-api03-abcDEF123456", "an Anthropic key or token"],
    [`{"id":"${FAKE_JWT}"}`, "a JSON web token"],
    ["Authorization: Bearer abcdefghij0123", "a bearer token"],
    [`http://localhost:54545/callback?code=${FAKE_CODE.slice(0, 12)}&state=REDACTED`, "a code or token in an address"],
    ["https://x.example/cb#access_token=abc123def456", "a code or token in an address"],
    ['{"refresh_token":"abc123def"}', "a token, key or code field"],
    ['{"authorizationCode": "short-code"}', "a token, key or code field"],
    ['{\\"apiKey\\":\\"abcdefgh\\"}', "a token, key or code field"],
    [`{"code":"${FAKE_CODE}"}`, "a random-looking string"],
    [`paste this: ${FAKE_CODE}`, "a random-looking string"],
  ]) {
    const found = secretsIn(`{"type":"ok"}\n${line}\n`);
    assert.deepEqual([...new Set(found.map((f) => f.line))], [2], line);
    assert.ok(found.some((f) => f.kind === kind), `${line}: ${JSON.stringify(found)}`);
    const said = JSON.stringify(found);
    assert.ok(!said.includes(FAKE_CODE.slice(0, 12)) && !said.includes("abc123") && !said.includes("abcdefg"), "a finding never carries the value");
  }
});

test("the check passes what a recording carries that is not a secret", () => {
  for (const line of [
    '{"type":"assistant","message":{"id":"msg_01AbCdEfGh1234567890XyZaBc","content":[{"type":"tool_use","id":"toolu_01AbCdEfGh1234567890XyZaBcDe"}]}}',
    '{"error":{"request_id":"req_011CVaBcDeFgHiJkLmNoPq12Rs34"}}',
    '{"type":"thinking","signature":"CAQSzgYKEAgTGAI4AUIIdGhpbmtpbmcSDGhAqBpU9xYz1kT3wQ7Lm2VnR8"}',
    '{"type":"image","source":{"type":"base64","media_type":"image/png","data":"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk"}}',
    "projects\\\\C--Users-user-AppData-Local-Temp-ersa-rec-AbC123xYz9Q8w7",
    '{"session_id":"1b2c3d4e-0000-4000-8000-123456789abc","sha256":"9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08"}',
    '{"code":"ENOENT","subtype":"error_during_execution","tokenSource":"none","apiKeySource":"ANTHROPIC_API_KEY"}',
    '{"usage":{"input_tokens":12,"cache_read_input_tokens":0},"tokens":3}',
    "https://claude.ai/oauth/authorize?code=true&client_id=9d1c250a-e61b-44d9-88ed-5944d1962f5e&response_type=code&code_challenge=REDACTED&state=REDACTED",
    '{"name":"ReadMcpResourceToolWithLongName","description":"ListMcpResourcesTool returns MCP resources"}',
  ]) {
    assert.deepEqual(secretsIn(line), [], line);
  }
});

// A fixed stream of pseudo-random bytes, so the measure below is the same on every run.
function* seededBytes(seed) {
  let x = seed;
  for (;;) {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    x >>>= 0;
    yield x & 0xff;
  }
}

test("the check catches a random token of an unknown kind nearly always", () => {
  const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
  const bytes = seededBytes(633);
  let missed = 0;
  for (let i = 0; i < 2000; i++) {
    let token = "";
    for (let j = 0; j < 32 + (i % 48); j++) token += ALPHABET[bytes.next().value & 63];
    if (secretsIn(`{"value":"${token}"}`).length === 0) missed++;
  }
  assert.ok(missed <= 20, `missed ${missed} of 2000`);
});

test("redacts the one-time values in a sign-in address and keeps its shape", () => {
  const address =
    "https://claude.ai/oauth/authorize?code=true&client_id=9d1c250a-e61b-44d9-88ed-5944d1962f5e&response_type=code&redirect_uri=http%3A%2F%2Flocalhost%3A54545%2Fcallback&scope=user%3Aprofile&code_challenge=Xk9TmB2wLp7RcY4nHs8dJf6GaE1uZq3vAb12Cd34Ef5&code_challenge_method=S256&state=Zq3vXk9TmB2wLp7RcY4nHs8dJf6GaE1uAb12Cd34Ef5&login_hint=jo%40mail.com";
  const out = redact(`{"automaticUrl":"${address}"}`);
  assert.equal(
    out,
    '{"automaticUrl":"https://claude.ai/oauth/authorize?code=true&client_id=9d1c250a-e61b-44d9-88ed-5944d1962f5e&response_type=code&redirect_uri=http%3A%2F%2Flocalhost%3A54545%2Fcallback&scope=user%3Aprofile&code_challenge=REDACTED&code_challenge_method=S256&state=REDACTED&login_hint=REDACTED"}',
  );
  assert.equal(redact(out), out);
  assert.deepEqual(secretsIn(out), []);
  // Before redaction the one-time values look random, so the check fails them.
  assert.notDeepEqual(secretsIn(address), []);
  // A nonce, which an OpenID sign-in address carries, in a fragment too.
  assert.equal(redact("https://x.example/a?nonce=Zq3vXk9TmB2wLp7R#nonce=abc"), "https://x.example/a?nonce=REDACTED#nonce=REDACTED");
});

test("redacts an email address written into an address", () => {
  assert.equal(redact("https://x.example/?email=jo.doe%40mail.com&x=1"), "https://x.example/?email=REDACTED&x=1");
  assert.equal(redact("see jo.doe%40mail.com"), `see ${PLACEHOLDER_EMAIL}`);
});

test("replaces the machine's user name as a word, in any case", () => {
  assert.equal(scrubUserName("C:/x/jodoe/y and JoDoe's", "jodoe"), "C:/x/user/y and user's");
  assert.equal(scrubUserName("jodoesmith", "jodoe"), "jodoesmith");
  assert.equal(scrubUserName("al and al", "al"), "al and al", "a name under three letters is left, since it would match too much");
});

function* recordings() {
  // The protocol fixtures, every adapter's tests, where its goldens live, and
  // the Shell's replays, which Core builds from the fixtures.
  const adapters = readdirSync(join(ROOT, "crates"))
    .filter((name) => name.startsWith("ersa-adapter-"))
    .map((name) => join(ROOT, "crates", name, "tests"))
    .filter((dir) => existsSync(dir));
  const dirs = [join(ROOT, "docs", "briefs", "protocol", "fixtures"), ...adapters, join(ROOT, "apps", "shell", "src", "session", "replays")];
  for (const dir of dirs) {
    for (const entry of readdirSync(dir, { recursive: true, withFileTypes: true })) {
      if (entry.isFile()) yield join(entry.parentPath, entry.name);
    }
  }
}

// Every drive-letter path in a recording or golden, JSON-escaped or with
// forward slashes (a lone backslash would also match `d:\n` in prose), and
// every munged path. Both may start only with the placeholders or Windows
// itself. Test sources use invented paths and are not recordings.
const DRIVE_RE = /\b[A-Za-z]:(?:(?:\\\\|\/)[^\\/"'`\s]+)+/g;
const MUNGED_RE = /\b[A-Za-z]--[A-Za-z0-9][A-Za-z0-9-]*/g;
const allowed = (m) => /^C:(?:\\\\|\/)(?:Users(?:\\\\|\/)user|Windows)\b/i.test(m) || /^C--Users-user\b/.test(m);

// A streamed reply can split a placeholder path across two lines, so one line's
// string ends right after the users folder. That cut passes only when the same
// field on the next line goes on with the placeholder: a delta that starts with
// `user` and a separator, or the joined text (the cut string, then `user` and a
// separator). Any other field on the next line does not count, so a real user
// name where the string goes on still fails.
const ENDS_AT_USERS_RE = /C:[\\/]Users[\\/]$/i;
const PLACEHOLDER_NEXT_RE = /^user[\\/]/;

// Every string in a parsed JSON line, with the path of keys that leads to it.
function* stringsIn(value, path = []) {
  if (typeof value === "string") yield { path, value };
  else if (value && typeof value === "object") {
    for (const [key, inner] of Object.entries(value)) yield* stringsIn(inner, [...path, key]);
  }
}
const valueAt = (value, path) => path.reduce((inner, key) => (inner && typeof inner === "object" ? inner[key] : undefined), value);
const parseLine = (line) => {
  try {
    return JSON.parse(line);
  } catch {
    return undefined;
  }
};

const cutBeforePlaceholder = (text, m) => {
  if (!/^C:(?:\\\\|\/)Users$/i.test(m[0])) return false;
  if (!/^(?:\\\\|\/)"/.test(text.slice(m.index + m[0].length))) return false;
  const lines = text.split("\n");
  const n = lineOf(text, m.index) - 1;
  // A line that is not JSON, or a missing next line, parses to nothing: it
  // has no cuts, or no field to go on in, so it fails below.
  const line = parseLine(lines[n]);
  const next = parseLine(lines[n + 1]);
  // Every string on this line cut at the users folder must go on as the
  // placeholder in its own field; the match is one of them.
  const cuts = [...stringsIn(line)].filter(({ value }) => ENDS_AT_USERS_RE.test(value));
  return (
    cuts.length > 0 &&
    cuts.every(({ path, value }) => {
      const goesOn = valueAt(next, path);
      if (typeof goesOn !== "string") return false;
      const rest = goesOn.startsWith(value) ? goesOn.slice(value.length) : goesOn;
      return PLACEHOLDER_NEXT_RE.test(rest);
    })
  );
};

test("guard: a path cut after the users folder passes only when the next line goes on with the placeholder", () => {
  const passes = (lines) => {
    const text = lines.join("\n");
    return [...text.matchAll(DRIVE_RE)].every((m) => allowed(m[0]) || cutBeforePlaceholder(text, m));
  };
  const cut = String.raw`{"text":"- C:\\Users\\"}`;
  assert.equal(passes([cut, String.raw`{"text":"user\\AppData"}`]), true, "the next delta goes on with the placeholder");
  assert.equal(passes([cut, String.raw`{"text":"- C:\\Users\\user\\AppData"}`]), true, "the next projection joins the path");
  assert.equal(passes([cut, String.raw`{"text":"jodoe\\AppData"}`]), false, "a real name in the next delta");
  assert.equal(passes([cut, String.raw`{"text":"jodoe\\AppData","cwd":"C:\\Users\\user\\x"}`]), false, "the placeholder is in another field");
  assert.equal(passes([cut, String.raw`{"other":"user\\x","text":"jodoe\\AppData"}`]), false, "a placeholder delta in another field");
  assert.equal(passes([cut, String.raw`{"text":"- C:\\Users\\jodoe\\user\\x"}`]), false, "the joined text goes on with a real name");
  const twoCuts = String.raw`{"a":"C:\\Users\\","b":"C:\\Users\\"}`;
  assert.equal(passes([twoCuts, String.raw`{"a":"user\\x","b":"user\\y"}`]), true, "two cuts on one line, each goes on as the placeholder");
  assert.equal(passes([twoCuts, String.raw`{"a":"user\\x","b":"jodoe\\x"}`]), false, "two cuts on one line, one goes on with a real name");
  assert.equal(passes([cut, String.raw`{"text":"username\\AppData"}`]), false, "a real name that starts with the placeholder");
  assert.equal(passes([String.raw`{"text":"- C:\\Users\\"`, String.raw`{"text":"user\\AppData"}`]), false, "the cut line is not JSON");
  const nextOk = String.raw`{"a":"user\\y","b":"user\\z"}`;
  assert.equal(passes([String.raw`{"a":"D:\\x\\","b":"C:\\Users\\"}`, nextOk]), false, "another drive's path cut beside a placeholder cut");
  assert.equal(passes([String.raw`{"a":"C:\\Users","b":"C:\\Users\\"}`, nextOk]), false, "a users folder with no separator beside a placeholder cut");
  assert.equal(passes([cut]), false, "nothing follows the cut");
  assert.equal(passes([String.raw`{"text":"- C:\\Users"}`, String.raw`{"text":"user\\AppData"}`]), false, "the string does not end at a separator");
});

// A finding names the file, the line and the kind of detail, never the value:
// the guard's output reaches CI's public log.
const lineOf = (text, index) => text.slice(0, index).split("\n").length;
// Goldens and replays carry a window's share as Ersa projects it, `used`. A
// `used` followed by `size` is a session's context count in tokens, as an
// Agent Client Protocol server reports it: not a share of the login's usage.
const USED_RE = /"used"\s*:\s*(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)(?![\d.eE])(?!\s*,\s*"size"\s*:)/g;
const usedShares = (text) => [...text.matchAll(USED_RE)].filter((m) => Number(m[1]) !== PLACEHOLDER_USAGE);

test("guard: a used followed by size is a session's context count, and every other used is a share", () => {
  assert.equal(usedShares('{"sessionUpdate":"usage_update","used":15234,"size":1048576}').length, 0);
  assert.equal(usedShares('{"used":0,"size":1000000,"_meta":{}}').length, 0);
  assert.equal(usedShares('{"used":0.37,"resets_at":"2026-01-01T00:00:00Z"}').length, 1, "a share as recorded");
  assert.equal(usedShares('{"used":0.5,"resets_at":"2026-01-01T00:00:00Z"}').length, 0, "the placeholder");
  assert.equal(usedShares('{"used":15234}').length, 1, "no size beside it");
  assert.equal(usedShares('{"size":1048576,"used":15234}').length, 1, "only the order a server sends is let through");
});

test("guard: no recording or golden carries a real email, home path, path on the owner's disk, account detail, token, key or code", () => {
  const found = [];
  for (const file of recordings()) {
    const text = readFileSync(file, "utf8");
    const at = (m, kind) => found.push(`${file}:${lineOf(text, m.index)}: ${kind}`);
    for (const m of text.matchAll(EMAIL_RE)) if (m[0] !== PLACEHOLDER_EMAIL) at(m, "an email address");
    for (const re of [HOME_RE, MUNGED_HOME_RE]) {
      for (const m of text.matchAll(re)) if (m.at(-1) !== "user") at(m, "a home folder's user name");
    }
    // Test sources build their own lines, with invented values.
    if (file.endsWith(".rs")) continue;
    for (const re of [DRIVE_RE, MUNGED_RE]) {
      for (const m of text.matchAll(re)) if (!allowed(m[0]) && !cutBeforePlaceholder(text, m)) at(m, "a path on the recording machine");
    }
    for (const { line, field } of accountDetails(text)) found.push(`${file}:${line}: ${field} as recorded`);
    for (const { line, kind } of secretsIn(text)) found.push(`${file}:${line}: ${kind}`);
    for (const m of usedShares(text)) at(m, "a usage window's share (used) as recorded");
  }
  assert.deepEqual(found, []);
});

// --- Writing a recording (writeRecording), which every recorder writes through.

test("writing: a stream line that is not JSON is written as a JSON string, and every stream ends with a newline", () => {
  const dir = mkdtempSync(join(tmpdir(), "ersa-write-test-"));
  try {
    const result = writeRecording({ streams: [{ path: join(dir, "s.jsonl"), lines: ['{"type":"system"}', "Opening browser to sign in…"] }] });
    assert.equal(result.refused, null);
    assert.equal(readFileSync(join(dir, "s.jsonl"), "utf8"), '{"type":"system"}\n"Opening browser to sign in…"\n');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("writing: a get_context_usage answer keeps only its figures", () => {
  const dir = mkdtempSync(join(tmpdir(), "ersa-write-test-"));
  try {
    const line = JSON.stringify({ type: "control_response", response: { subtype: "success", request_id: "ersa-get_context_usage-1", response: { totalTokens: 9, agents: ["mine"], memoryFiles: ["C:/x"] } } });
    writeRecording({ streams: [{ path: join(dir, "s.jsonl"), lines: [line] }] });
    assert.deepEqual(JSON.parse(readFileSync(join(dir, "s.jsonl"), "utf8")).response.response, { totalTokens: 9, agents: "ersa_elided", memoryFiles: "ersa_elided" });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("writing: a record keeps the entries the adapter reads and cuts every other to its kind and chain links", () => {
  const dir = mkdtempSync(join(tmpdir(), "ersa-write-test-"));
  try {
    const user = JSON.stringify({ type: "user", uuid: "u1", message: { content: "hi" } });
    const system = JSON.stringify({ type: "system", subtype: "informational", uuid: "s1", parentUuid: "u1", content: "the CLI's system prompt" });
    writeRecording({ records: [{ path: join(dir, "record", "r.jsonl"), text: [user, system, "not json"].join("\n") }] });
    assert.deepEqual(readFileSync(join(dir, "record", "r.jsonl"), "utf8").split("\n").map((l) => JSON.parse(l)), [
      { type: "user", uuid: "u1", message: { content: "hi" } },
      { type: "system", subtype: "informational", uuid: "s1", parentUuid: "u1", ersa_elided: true },
      { type: "unparsable", ersa_elided: true },
    ]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("writing: every name of a session outside the pair is replaced, in the stream and the meta file alike", () => {
  const dir = mkdtempSync(join(tmpdir(), "ersa-write-test-"));
  try {
    const call = JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", id: "toolu_1", name: "ListAgents", input: {} }] } });
    const result = JSON.stringify({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "toolu_1", content: "Peer sessions (1):\n  Turnip ledger plan [51cf21]  ·  interactive  ·  idle" }] } });
    const written = writeRecording(
      { streams: [{ path: join(dir, "s.jsonl"), lines: [call, result] }], others: [{ path: join(dir, "m.json"), text: "the agent saw Turnip ledger plan" }] },
      { pair: { names: ["scratch-b-1"], ids: [] } },
    );
    assert.equal(written.peers.blanked_rows, 1);
    for (const name of ["s.jsonl", "m.json"]) {
      const text = readFileSync(join(dir, name), "utf8");
      assert.ok(!text.includes("Turnip ledger plan"), name);
      assert.match(text, /other-session-1/);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("writing: this checkout, this Node, the account's own words and the machine's user name are replaced", () => {
  const dir = mkdtempSync(join(tmpdir(), "ersa-write-test-"));
  try {
    const node = process.execPath.replace(/\\/g, "/");
    const account = JSON.stringify({ type: "control_response", response: { response: { account: { email: "quillon.doe@mail.example", organization: "Quillon Works" } } } });
    writeRecording(
      { streams: [{ path: join(dir, "s.jsonl"), lines: [account] }], others: [{ path: join(dir, "m.json"), text: `"${node}" "${CHECKOUT}/scripts/x.mjs" for quillon.doe of Quillon Works, by Zebulon` }] },
      { user: "zebulon" },
    );
    assert.equal(readFileSync(join(dir, "m.json"), "utf8"), `"node" "${PLACEHOLDER_REPO}/scripts/x.mjs" for redacted of redacted, by user`);
    assert.match(readFileSync(join(dir, "s.jsonl"), "utf8"), new RegExp(`"email":"${PLACEHOLDER_EMAIL}","organization":"${PLACEHOLDER_ORG}"`));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("writing: a file carrying something shaped like a token writes none of the files, and names the file, line and kind", () => {
  const dir = mkdtempSync(join(tmpdir(), "ersa-write-test-"));
  try {
    const token = "sk-ant-oat01-" + "Zq3vXk9TmB2wLp7RcY4nHs8dJf6GaE1u";
    const result = writeRecording({ streams: [{ path: join(dir, "s.jsonl"), lines: ['{"type":"system"}', JSON.stringify({ type: "debug", note: token })] }], others: [{ path: join(dir, "m.json"), text: "{}" }] });
    assert.deepEqual(result.written, []);
    assert.deepEqual(result.findings, ["s.jsonl:2: an Anthropic key or token", "s.jsonl:2: a random-looking string"]);
    assert.ok(!JSON.stringify(result).includes(token));
    assert.deepEqual(readdirSync(dir), []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
