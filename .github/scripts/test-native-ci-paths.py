import json
import os
import pathlib
import re
import subprocess
import tempfile
import textwrap
import unittest


SCRIPT = pathlib.Path(__file__).with_name("native-ci-paths.sh")
WORKFLOWS_DIR = SCRIPT.parents[1] / "workflows"
WORKFLOW = WORKFLOWS_DIR / "ci.yml"
HIGHLIGHT_WORKFLOW = WORKFLOWS_DIR / "highlight-compat.yml"
REPO_ROOT = SCRIPT.parents[2]


def workflow_script(job):
    source = WORKFLOW.read_text().split(f"  {job}:\n", 1)[1]
    source = re.split(r"^  \S+:\n", source, maxsplit=1, flags=re.MULTILINE)[0]
    return textwrap.dedent(source.rsplit("        run: |\n", 1)[1])


def step_script(workflow_path, step_name):
    pattern = rf"^      - name: {re.escape(step_name)}\n(?:        .+\n)*?        run: \|\n((?:          .*\n)+)"
    match = re.search(pattern, workflow_path.read_text(), flags=re.MULTILINE)
    if match is None:
        raise AssertionError(f"Step {step_name!r} not found in {workflow_path.name}")
    return textwrap.dedent(match.group(1))


def origin_head_init_snippet(script):
    lines = script.splitlines()
    start = next(
        (i for i, line in enumerate(lines) if "refs/remotes/origin/HEAD" in line),
        None,
    )
    dupes_idx = next(
        (i for i, line in enumerate(lines) if "check:duplicates" in line),
        None,
    )
    if start is None or dupes_idx is None or start >= dupes_idx:
        raise AssertionError(f"Expected origin/HEAD init before check:duplicates in:\n{script}")
    return "\n".join(lines[start:dupes_idx]) + "\n"


def run_git(cwd, *args):
    return subprocess.run(
        ["git", *args],
        cwd=cwd,
        check=True,
        capture_output=True,
        text=True,
    )


def create_fresh_master_checkout(tmp_path):
    origin = tmp_path / "origin.git"
    seed = tmp_path / "seed"
    checkout = tmp_path / "checkout"
    run_git(tmp_path, "init", "--bare", "--initial-branch=master", str(origin))
    run_git(tmp_path, "init", "--initial-branch=master", str(seed))
    run_git(seed, "config", "user.email", "ci@example.com")
    run_git(seed, "config", "user.name", "CI")
    (seed / ".jscpd.json").write_text(
        json.dumps(
            {"path": ["."], "format": ["typescript"], "minLines": 5, "minTokens": 10}
        )
        + "\n"
    )
    baselines = seed / ".baselines"
    baselines.mkdir()
    (baselines / "dupes.json").write_text(json.dumps({"entries": []}) + "\n")
    src = seed / "src"
    src.mkdir()
    (src / "sample.ts").write_text(
        "\n".join(f"export const value{i} = {i};" for i in range(15)) + "\n"
    )
    run_git(seed, "add", ".")
    run_git(seed, "commit", "-m", "initial")
    run_git(seed, "remote", "add", "origin", str(origin))
    run_git(seed, "push", "origin", "master")

    checkout.mkdir()
    run_git(checkout, "init")
    run_git(checkout, "remote", "add", "origin", str(origin))
    run_git(
        checkout,
        "fetch",
        "--no-tags",
        "origin",
        "+refs/heads/master:refs/remotes/origin/master",
    )
    run_git(checkout, "checkout", "--detach", "FETCH_HEAD")
    return checkout


class NativeCIPathsTest(unittest.TestCase):
    def classify(self, paths):
        changed = b"".join(path.encode() + b"\0" for path in paths)
        result = subprocess.run(
            ["bash", str(SCRIPT)], input=changed, capture_output=True, check=True
        )
        return result.stdout.decode().strip()

    def test_unrelated_paths(self):
        paths = [
            "test/highlight-compat/src/comparator.ts",
            "test/highlight-compat/bun.lock",
            "test/highlight-compat/README.md",
            ".github/workflows/highlight-compat.yml",
            "docs/plans/textmate-scope-compatibility.md",
            "docs/src/cli/build.md",
            "docs/src/assets/css/playground.css",
            "docs/src/assets/schemas/grammar.schema.json",
            "docs/theme/favicon.png",
            "README.md",
            "CONTRIBUTING.md",
            "CHANGELOG.md",
            "LICENSE",
            "FUNDING.json",
            ".github/FUNDING.yml",
            ".github/ISSUE_TEMPLATE/bug_report.yml",
            ".github/pull_request_template.md",
        ]
        for path in paths:
            with self.subTest(path=path):
                self.assertEqual(self.classify([path]), "false")
        self.assertEqual(self.classify(paths), "false")
        self.assertEqual(self.classify([]), "false")

    def test_native_inputs(self):
        paths = [
            "lib/src/parser.c",
            "lib/binding_rust/README.md",
            "lib/binding_web/bun.lock",
            "crates/cli/src/main.rs",
            "crates/highlight/README.md",
            "crates/xtask/src/test.rs",
            "cli/src/main.rs",
            "xtask/src/test.rs",
            "test/fixtures/fixtures.json",
            "test/fixtures/rust_wasm_web/Cargo.toml",
            "test/new-native-fixture.txt",
            "Cargo.toml",
            "Cargo.lock",
            ".cargo/config.toml",
            "Makefile",
            "CMakeLists.txt",
            "build.zig",
            "build.zig.zon",
            ".taplo.toml",
            ".baselines/dupes.json",
            ".standards.json",
            "cccc.toml",
            ".editorconfig",
            ".gitattributes",
            ".gitignore",
            ".github/actions/cache/action.yml",
            ".github/scripts/qemu-maps.c",
            ".github/scripts/native-ci-paths.sh",
            ".github/scripts/record-gate.sh",
            ".github/workflows/ci.yml",
            ".github/workflows/build.yml",
            ".github/workflows/sanitize.yml",
            ".github/workflows/wasm_stdlib.yml",
            ".github/workflows/package.yml",
            "docs/src/assets/js/playground.js",
            "docs/src/assets/js/helper.js",
            "docs/src/assets/js/helper.es",
            "docs/src/assets/js/helper.es6",
            "docs/src/assets/components/widget.jsx",
            "docs/src/example.ts",
            "docs/src/example.rs",
            "root-widget.jsx",
            "root-helper.es",
            "root-helper.es6",
            "docs/book.toml",
            "docs/new-config.toml",
            "future-build-input",
        ]
        for path in paths:
            with self.subTest(path=path):
                self.assertEqual(self.classify([path]), "true")
                self.assertEqual(
                    self.classify(["README.md", path, "docs/src/index.md"]), "true"
                )

    def test_toml_precedes_directory_exemptions(self):
        paths = [
            "test/highlight-compat/config.toml",
            "test/highlight-compat/nested/config.toml",
            "docs/book.toml",
            "docs/nested/config.toml",
            ".github/ISSUE_TEMPLATE/config.toml",
        ]
        for path in paths:
            with self.subTest(path=path):
                self.assertEqual(self.classify([path]), "true")

    def test_nul_delimited_paths(self):
        self.assertEqual(self.classify(["docs/line\nlib/src/parser.c.md"]), "false")
        self.assertEqual(self.classify(["lib/file with spaces\nand tabs\t.c"]), "true")


class NativeCIWorkflowTest(unittest.TestCase):
    def aggregate(self, native, **overrides):
        result = "success" if native == "true" else "skipped"
        env = dict(
            os.environ,
            CHANGES="success",
            NATIVE=native,
            CHECKS=result,
            SANITIZE=result,
            BUILD=result,
            WASM_STDLIB=result,
        )
        env.update(overrides)
        return subprocess.run(
            ["bash", "-e", "-o", "pipefail", "-c", workflow_script("native-ci")],
            env=env,
            capture_output=True,
        ).returncode

    def test_aggregate_accepts_success_and_intentional_skip(self):
        self.assertEqual(self.aggregate("true"), 0)
        self.assertEqual(self.aggregate("false"), 0)

    def test_aggregate_rejects_missing_or_invalid_output(self):
        for native in ["", "invalid", "TRUE", " true ", "true\n", "False"]:
            with self.subTest(native=native):
                self.assertNotEqual(self.aggregate(native), 0)

    def test_aggregate_rejects_dependency_failures(self):
        cases = [
            (job, status)
            for job in ["CHANGES", "CHECKS", "SANITIZE", "BUILD", "WASM_STDLIB"]
            for status in ["failure", "cancelled"]
        ]
        for job, status in cases:
            with self.subTest(job=job, status=status):
                self.assertNotEqual(self.aggregate("true", **{job: status}), 0)
                self.assertNotEqual(self.aggregate("false", **{job: status}), 0)
        for job in ["CHECKS", "SANITIZE", "BUILD", "WASM_STDLIB"]:
            with self.subTest(job=job):
                self.assertNotEqual(self.aggregate("true", **{job: "skipped"}), 0)

    def test_workflow_declares_manual_dispatch(self):
        self.assertRegex(WORKFLOW.read_text(), r"(?m)^  workflow_dispatch:")

    def test_push_and_dispatch_bypass_pr_diff(self):
        for event in ["push", "workflow_dispatch"]:
            env = dict(
                os.environ,
                EVENT_NAME=event,
                BASE_SHA="",
                HEAD_SHA="",
                GITHUB_OUTPUT="/dev/stdout",
                GITHUB_STEP_SUMMARY="/dev/null",
            )
            result = subprocess.run(
                ["bash", "-e", "-o", "pipefail", "-c", workflow_script("changes")],
                cwd=SCRIPT.parents[2],
                env=env,
                capture_output=True,
            )
            with self.subTest(event=event):
                self.assertEqual(result.returncode, 0, result.stderr.decode())
                self.assertEqual(result.stdout, b"native=true\n")


class StandardsDispatchIntegrationTest(unittest.TestCase):
    def test_workflow_dispatch_initializes_origin_head_before_dupes(self):
        standards_bin = REPO_ROOT / "node_modules" / ".bin" / "standards"
        self.assertTrue(
            standards_bin.is_file() and os.access(standards_bin, os.X_OK),
            f"Expected executable standards CLI at {standards_bin}; run `bun install --frozen-lockfile` first.",
        )
        for workflow_path in [WORKFLOW, HIGHLIGHT_WORKFLOW]:
            with self.subTest(workflow=workflow_path.name):
                script = step_script(
                    workflow_path, "Check unused code and copy-paste duplication"
                )
                init_snippet = origin_head_init_snippet(script)
                self._verify_origin_head_init(init_snippet, standards_bin)

    def _verify_origin_head_init(self, init_snippet, standards_bin):
        with tempfile.TemporaryDirectory(prefix="ts-x-dispatch-") as tmp:
            checkout = create_fresh_master_checkout(pathlib.Path(tmp))
            before = subprocess.run(
                ["git", "show-ref", "--verify", "--quiet", "refs/remotes/origin/HEAD"],
                cwd=checkout,
            )
            self.assertNotEqual(before.returncode, 0)

            dispatch_env = {
                key: value
                for key, value in os.environ.items()
                if not key.startswith(("GITHUB_", "STANDARDS_"))
            }
            dispatch_env["GITHUB_ACTIONS"] = "true"
            dispatch_env["GITHUB_EVENT_NAME"] = "workflow_dispatch"

            uninit = subprocess.run(
                [str(standards_bin), "dupes"],
                cwd=checkout,
                env=dispatch_env,
                capture_output=True,
                text=True,
            )
            self.assertEqual(uninit.returncode, 2)
            self.assertIn("origin/main", uninit.stderr)

            subprocess.run(
                ["bash", "-e", "-o", "pipefail", "-c", init_snippet],
                cwd=checkout,
                check=True,
            )
            resolved = run_git(
                checkout, "symbolic-ref", "refs/remotes/origin/HEAD"
            ).stdout.strip()
            self.assertEqual(resolved, "refs/remotes/origin/master")

            after = subprocess.run(
                [str(standards_bin), "dupes"],
                cwd=checkout,
                env=dispatch_env,
                capture_output=True,
                text=True,
            )
            self.assertEqual(
                after.returncode, 0, f"{after.stdout}\n{after.stderr}"
            )


if __name__ == "__main__":
    unittest.main()
