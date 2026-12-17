/**
 * Guards the nightly release's macOS split. The Nightly publish gate is Ubuntu-only, so a macOS runner that never
 * arrives (GitHub's macOS pool has timed out) cannot hold back or freeze the rolling `nightly` release that
 * `hui update --nightly` installs; the unsigned IPA, the SideStore source and the macOS installed-package proof run
 * asynchronously in `.github/workflows/nightly-macos.yml` and attach their own assets. These assertions are about the
 * parsed structure of the three workflows rather than their layout, so they fail if macOS moves back into the gate,
 * if the publish starts waiting for an IPA again, or if the async workflow builds or attaches the wrong commit. They
 * also fail if the trigger stops naming the publish workflow that really exists, if the skip guard stops requiring the
 * whole set of assets, or if the need job reads the release listing through a pipe that pipefail turns into a failure.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "vitest";
import { parse } from "yaml";

const workflow = (name) => readFileSync(new URL(`../.github/workflows/${name}`, import.meta.url), "utf8");
const parsed = (name) => parse(workflow(name));
const list = (value) => (Array.isArray(value) ? value : value === undefined || value === null ? [] : [value]);

test("the Nightly publish gate holds no macOS job", () => {
  const source = workflow("nightly.yml");
  const nightly = parsed("nightly.yml");
  assert.deepEqual(
    Object.keys(nightly.jobs).sort(),
    ["android", "checks", "e2e", "package-linux", "smoke"],
    "Nightly gates publish on Ubuntu-only proofs; the macOS jobs live in nightly-macos.yml",
  );
  assert.doesNotMatch(source, /runs-on: macos-latest/u, "a macOS runner outage must not be able to fail or freeze the gate");
  assert.equal(nightly.concurrency.group, "nightly", "a newer main commit still supersedes a nightly being validated");
  assert.equal(nightly.concurrency["cancel-in-progress"], true);
});

test("Nightly publish waits for and attaches no IPA", () => {
  const publish = parsed("nightly-publish.yml");
  const steps = publish.jobs.publish.steps;
  const downloads = steps.filter((step) => typeof step.uses === "string" && step.uses.startsWith("actions/download-artifact@"));
  assert.deepEqual(
    downloads.map((step) => step.with.name).sort(),
    ["nightly-apk", "nightly-package"],
    "publish takes the artifacts the Ubuntu gate produced and nothing a macOS runner made",
  );
  assert.ok(!downloads.some((step) => step.with.name === "nightly-ipa"), "no step downloads nightly-ipa");

  const create = steps.find((step) => typeof step.run === "string" && step.run.includes("gh release create nightly"));
  assert.ok(create, "the publish still recreates the nightly release");
  const script = create.run;
  const command = script.slice(script.indexOf("gh release create nightly"), script.indexOf("--notes-file notes.md"));
  for (const asset of [
    '"hui-$NIGHTLY_VERSION.tgz"',
    '"hui-$NIGHTLY_VERSION.tgz.sha256"',
    '"hui-$NIGHTLY_VERSION.apk"',
    '"hui-$NIGHTLY_VERSION.apk.sha256"',
  ]) {
    assert.ok(command.includes(asset), `the release carries ${asset}`);
  }
  assert.doesNotMatch(command, /\.ipa|sidestore/iu, "an IPA or SideStore source the gate never built cannot be listed");
  assert.doesNotMatch(script, /\.ipa|sidestore/iu, "the publish script never names the async workflow's assets");
  assert.match(script, /--prerelease --latest=false --target "\$NIGHTLY_SHA"/u, "the release still targets the validated commit");
  assert.match(script, /--title "Nightly \$NIGHTLY_VERSION"/u);
  assert.match(script, /gh release delete nightly --cleanup-tag --yes/u, "delete and recreate stay together");
  assert.match(script, /exit 0/u, "the version ordering skip is kept");
});

test("the macOS nightly workflow is asynchronous on all three triggers", () => {
  const macos = parsed("nightly-macos.yml");
  assert.equal(macos.name, "Nightly macOS");
  assert.deepEqual(Object.keys(macos.on).sort(), ["schedule", "workflow_dispatch", "workflow_run"]);
  assert.deepEqual(macos.on.workflow_run.workflows, ["Nightly publish"]);
  assert.deepEqual(macos.on.workflow_run.types, ["completed"]);
  assert.deepEqual(macos.on.schedule, [{ cron: "17,47 * * * *" }], "the cron retries a nightly whose IPA never landed");
  assert.ok("workflow_dispatch" in macos.on, "the macOS work can be dispatched on demand");
  assert.equal(macos.concurrency.group, "nightly-macos");
  assert.equal(macos.concurrency["cancel-in-progress"], true);
  assert.equal(macos.permissions.contents, "read", "only the job that uploads is granted write");
  assert.deepEqual(Object.keys(macos.jobs).sort(), ["ios", "need", "package-macos"]);
  assert.ok(
    macos.on.workflow_run.workflows.includes(parsed("nightly-publish.yml").name),
    "the trigger names the workflow that really exists, so renaming nightly-publish.yml cannot silently disable it",
  );
});

test("the macOS nightly takes its commit from the nightly release, not from the event", () => {
  const macos = parsed("nightly-macos.yml");
  const need = macos.jobs.need;
  assert.equal(need["runs-on"], "ubuntu-latest");
  assert.equal(need["timeout-minutes"], 10);
  assert.deepEqual(Object.keys(need.outputs), ["sha"], "the one thing the other jobs need is the commit to build");
  const script = need.steps.find((step) => typeof step.run === "string" && step.run.includes("gh release view nightly")).run;
  assert.match(script, /--json targetCommitish,assets/u, "the release is read once for both the commit and its assets");
  assert.match(script, /targetCommitish/u, "the release's own targetCommitish is the single source of truth");
  assert.match(script, /\[0-9a-f\]\{40\}/u, "a missing or non-commit targetCommitish skips instead of building");
  const short = script.indexOf('short="${sha:0:7}"');
  assert.notEqual(short, -1, "the short sha the nightly version ends in is computed once");
  assert.ok(script.indexOf(".g${short}") > short, "the asset names are matched after the short sha is known");
  for (const asset of ['*".g${short}.ipa"', '*".g${short}.ipa.sha256"', "hui-sidestore.json", "hui-sidestore.json.sha256"]) {
    assert.ok(script.includes(asset), `only the whole set of ${asset} assets means the macOS work already landed`);
  }
  assert.doesNotMatch(
    script,
    /\|\s*(?:head|grep)\b/u,
    "pipefail turns the writer's SIGPIPE into a failed step once the listing outgrows a pipe buffer, so the listing is read by builtins",
  );
  const written = script.indexOf('echo "sha=$sha" >> "$GITHUB_OUTPUT"');
  assert.notEqual(written, -1, "the commit is handed to the other jobs as the job's sha output");
  for (const { index } of script.matchAll(/exit 0/gu)) {
    assert.ok(index < written, "every skip exits 0 before writing sha, so nothing builds for it");
  }
  assert.ok(!JSON.stringify(need).includes("github.event"), "no trigger payload decides what is built");
  assert.ok(!JSON.stringify(need).includes("github.sha"), "no trigger revision decides what is built");
});

test("the macOS IPA is built from the nightly's commit and attached only while it is still the target", () => {
  const macos = parsed("nightly-macos.yml");
  for (const [name, job] of Object.entries(macos.jobs)) {
    for (const step of job.steps ?? []) {
      for (const [field, value] of [...Object.entries(step.env ?? {}), ...Object.entries(step.with ?? {})]) {
        assert.notEqual(
          String(value),
          "${{ github.sha }}",
          `${name}: ${step.name ?? step.uses} passes github.sha as ${field}, which actions sets to whatever started this run`,
        );
      }
    }
  }
  const ios = macos.jobs.ios;
  assert.equal(ios["runs-on"], "macos-latest");
  assert.equal(ios["timeout-minutes"], 30);
  assert.deepEqual(list(ios.needs), ["need"]);
  assert.equal(ios.if, "needs.need.outputs.sha != ''", "nothing runs for a commit whose IPA already landed");
  assert.equal(ios.permissions.contents, "write", "attaching assets to the nightly release needs write");
  assert.equal(ios.permissions.actions, undefined, "nothing downloads another run's artifacts");

  const checkout = ios.steps.find((step) => String(step.uses).startsWith("actions/checkout@"));
  assert.equal(checkout.with.ref, "${{ needs.need.outputs.sha }}", "the workflow checks out the commit the nightly targets");
  assert.equal(checkout.with["fetch-depth"], 1, "the commit time lives in the commit object");

  const version = ios.steps.find((step) => step.id === "version");
  assert.match(
    version.run,
    /env -u GITHUB_SHA node scripts\/nightly-version\.mjs/u,
    "a step env cannot override the default GITHUB_SHA, so it is unset and the script reads the checked-out commit",
  );
  assert.equal(version.env.TARGET_SHA, "${{ needs.need.outputs.sha }}", "the computed version is checked against the target");
  assert.match(version.run, /test "\$\{version##\*g\}" = "\$\{TARGET_SHA:0:7\}"/u, "the version names the commit the release targets");
  assert.match(version.run, /git log -1 --format=%ct/u, "the build number is still the commit time in minutes");

  const notes = ios.steps.find((step) => step.name === "Write the nightly notes");
  assert.equal(notes.env.NIGHTLY_SHA, "${{ needs.need.outputs.sha }}", "the notes name the commit that was built");

  const upload = ios.steps.find((step) => typeof step.run === "string" && step.run.includes("gh release upload nightly"));
  assert.ok(upload, "the IPA reaches the nightly release from this workflow");
  assert.equal(upload.env.TARGET_SHA, "${{ needs.need.outputs.sha }}");
  assert.equal(upload.env.GH_TOKEN, "${{ github.token }}");
  assert.equal(upload.env.GH_REPO, "${{ github.repository }}");
  const script = upload.run;
  assert.match(
    script,
    /current="\$\(gh release view nightly --json targetCommitish --jq \.targetCommitish 2>\/dev\/null \|\| true\)"/u,
    "a failed read counts as a moved-on target instead of failing the job",
  );
  const recheck = script.indexOf('if [ "$current" != "$TARGET_SHA" ]');
  const attach = script.indexOf("gh release upload nightly");
  assert.match(script, /gh release view nightly --json targetCommitish/u, "the target is read again before attaching");
  assert.ok(recheck !== -1, "a nightly that moved on is detected");
  assert.ok(recheck < attach, "and detected before the IPA is attached, never after");
  assert.ok(script.indexOf("exit 0") > recheck && script.indexOf("exit 0") < attach, "a stale IPA is dropped instead of attached");
  for (const asset of ['"hui-$VERSION.ipa"', '"hui-$VERSION.ipa.sha256"', "hui-sidestore.json", "hui-sidestore.json.sha256"]) {
    assert.ok(script.slice(attach).includes(asset), `the upload carries ${asset}`);
  }
  assert.match(script.slice(attach), /--clobber/u, "a re-run replaces its own assets instead of failing on them");

  const ipa = ios.steps.find((step) => typeof step.run === "string" && step.run.includes("CODE_SIGNING_ALLOWED=NO"));
  assert.ok(ipa, "the archive stays unsigned for SideStore");
  const packageStep = ios.steps.find((step) => step.name === "Package the unsigned IPA and check its version");
  assert.match(packageStep.run, /shasum -a 256 "hui-\$VERSION\.ipa"/u, "macOS has no sha256sum");
  const source = ios.steps.find((step) => step.name === "Write the SideStore source");
  assert.match(source.run, /scripts\/sidestore-source\.mjs/u);
  assert.match(source.run, /--beta/u, "the nightly source is the beta channel");
});

test("the macOS installed-package proof is asynchronous and never a publish gate", () => {
  const macos = parsed("nightly-macos.yml");
  const job = macos.jobs["package-macos"];
  assert.equal(job["runs-on"], "macos-latest");
  assert.equal(job["timeout-minutes"], 30);
  assert.deepEqual(list(job.needs), ["need"]);
  assert.equal(job.if, "needs.need.outputs.sha != ''", "the twice-hourly cron spends no macOS minutes when nothing is pending");
  assert.ok(job.steps.some((step) => step.run === "npm run test:package"), "it runs the same proof the Linux job runs");
  assert.equal(job.permissions, undefined, "the proof writes nothing of its own, so it inherits the read-only default");
});

test("the macOS nightly reuses only the workflows' existing action pins", () => {
  const macos = parsed("nightly-macos.yml");
  const allowed = new Set([
    "actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1",
    "actions/setup-node@949feb2413d6458794dcd2491c4babbbce0c15c1",
  ]);
  for (const [name, job] of Object.entries(macos.jobs)) {
    for (const step of job.steps ?? []) {
      if (step.uses === undefined) continue;
      assert.ok(allowed.has(step.uses), `${name}: ${step.uses} is one of the two actions the workflows already pin`);
    }
  }
});
