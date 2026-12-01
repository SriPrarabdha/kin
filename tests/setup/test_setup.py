"""Exercise installer decisions without downloading images or touching the real deployment.

Compose configuration is rendered by the real Docker CLI; daemon/build/run commands
are recorded by a stub. These tests do not assert container runtime success.
"""
import json
import os
from pathlib import Path
import shutil
import stat
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[2]
DOCKER = shutil.which("docker")


@unittest.skipUnless(DOCKER, "Docker Compose CLI required (daemon not needed)")
class SetupTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix="kin-setup-test-")
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        for name in ("setup.sh", "compose.local.yaml", "compose.local.phone.yaml", ".env.phone.example"):
            shutil.copy2(ROOT / name, self.root / name)
        self.bin = self.root / "bin"
        self.bin.mkdir()
        stub = self.bin / "docker"
        stub.write_text("""#!/usr/bin/env bash
set -eu
printf '%s\\n' "$*" >> "$TEST_DOCKER_LOG"
if [[ "$*" == 'compose version --short' ]]; then echo "${TEST_COMPOSE_VERSION:-2.24.0}"; exit 0; fi
if [[ "${1:-}" == info ]]; then exit "${TEST_DOCKER_UNAVAILABLE:-0}"; fi
for arg in "$@"; do
  if [[ "$arg" == config ]]; then exec "$TEST_REAL_DOCKER" "$@"; fi
  if [[ "$arg" == up && "${TEST_FAIL_UP:-0}" == 1 ]]; then echo 'simulated startup failure' >&2; exit 19; fi
done
exit 0
""")
        stub.chmod(0o755)
        self.env = {k: v for k, v in os.environ.items() if not k.startswith(("COMPOSE_", "KIN_", "TEST_"))}
        self.env.update(PATH=f"{self.bin}:{os.environ['PATH']}", TEST_REAL_DOCKER=DOCKER,
                        TEST_DOCKER_LOG=str(self.root / "docker.log"))

    def run_setup(self, *args, input="", ok=True):
        result = subprocess.run(["bash", "setup.sh", *args], input=input, text=True,
                                capture_output=True, cwd=self.root, env=self.env, timeout=30)
        if ok:
            self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        else:
            self.assertNotEqual(result.returncode, 0, result.stdout + result.stderr)
        return result

    def config(self):
        return json.loads(self.run_setup("compose", "config", "--format", "json").stdout)

    def saved(self):
        return (self.root / ".env.docker.local").read_text()

    def test_demo_is_keyless_and_has_no_model_download_service(self):
        (self.root / ".env").write_text("DEPLOYMENT=untouched\n")
        self.run_setup("demo")
        cfg = self.config()
        self.assertEqual(set(cfg["services"]), {"db", "migrate", "seed", "web", "worker"})
        app = cfg["services"]["web"]["environment"]
        self.assertEqual(app["TTS_MODE"], "browser")
        self.assertEqual(app["DEV_LOGIN_ENABLED"], "true")
        self.assertEqual(app["CALLS_ENABLED"], "false")
        self.assertNotEqual(app["BETTER_AUTH_SECRET"], app["TOKEN_ENCRYPTION_KEY"])
        self.assertGreaterEqual(len(app["TOKEN_ENCRYPTION_KEY"]), 32)
        self.assertEqual(cfg["services"]["web"]["ports"][0]["host_ip"], "127.0.0.1")
        self.assertNotIn("ports", cfg["services"]["db"])
        self.assertEqual((self.root / ".env").read_text(), "DEPLOYMENT=untouched\n")
        self.assertEqual(stat.S_IMODE((self.root / ".env.docker.local").stat().st_mode), 0o600)

    def test_full_adds_cpu_voices_and_reconfiguration_preserves_secrets(self):
        self.run_setup("demo")
        before = self.config()["services"]["web"]["environment"]
        self.run_setup("full")
        cfg = self.config()
        self.assertIn("voices", cfg["services"])
        app = cfg["services"]["web"]["environment"]
        self.assertEqual(app["TTS_MODE"], "server")
        self.assertEqual(app["TTS_ENGINE"], "piper")
        for key in ("BETTER_AUTH_SECRET", "TOKEN_ENCRYPTION_KEY", "POSTGRES_PASSWORD"):
            self.assertEqual(before[key], app[key])

    def test_custom_can_skip_database_and_models(self):
        self.run_setup("configure", input="3\nn\npostgres://kin:password@host.docker.internal:5432/kin\nn\nn\nn\n3101\n")
        cfg = self.config()
        self.assertNotIn("db", cfg["services"])
        self.assertNotIn("voices", cfg["services"])
        self.assertEqual(cfg["services"]["web"]["ports"][0]["published"], "3101")
        self.assertIn("host.docker.internal", cfg["services"]["web"]["environment"]["DATABASE_URL"])

    def test_credential_text_is_never_executed_or_interpolated(self):
        key = "gsk_literal'$(touch SHOULD_NOT_EXIST)$HOME#tail"
        self.run_setup("configure", input=f"3\ny\nn\ny\n{key}\n\nn\n3000\n")
        app = self.config()["services"]["web"]["environment"]
        # `compose config` escapes literal dollars for round-tripping its output.
        self.assertEqual(app["GROQ_API_KEY"].replace("$$", "$"), key)
        self.assertFalse((self.root / "SHOULD_NOT_EXIST").exists())

    def test_deployment_shell_variables_cannot_select_another_project(self):
        self.run_setup("demo")
        self.env.update(COMPOSE_FILE="compose.yaml", COMPOSE_PROJECT_NAME="production",
                        COMPOSE_PROFILES="phone", POSTGRES_PASSWORD="wrong", KIN_PORT="9999")
        cfg = self.config()
        self.assertEqual(cfg["name"], "kin-local")
        self.assertIn("db", cfg["services"])
        self.assertEqual(cfg["services"]["web"]["ports"][0]["published"], "3000")
        self.assertNotEqual(cfg["services"]["db"]["environment"]["POSTGRES_PASSWORD"], "wrong")

    def test_rejects_old_compose_and_unavailable_daemon_before_writing(self):
        self.env["TEST_COMPOSE_VERSION"] = "2.23.0"
        self.assertIn("2.24+", self.run_setup("demo", ok=False).stderr)
        self.env["TEST_COMPOSE_VERSION"] = "5.5.1"
        self.env["TEST_DOCKER_UNAVAILABLE"] = "1"
        self.assertIn("daemon is unavailable", self.run_setup("demo", ok=False).stderr)
        self.assertFalse((self.root / ".env.docker.local").exists())

    def test_rejects_invalid_port_and_container_localhost_database(self):
        self.run_setup("configure", input="3\ny\nn\nn\nn\n99999\n", ok=False)
        self.assertFalse((self.root / ".env.docker.local").exists())
        result = self.run_setup("configure", input="3\nn\npostgres://kin:pw@localhost:5432/kin\n", ok=False)
        self.assertIn("host.docker.internal", result.stderr)

    def test_phone_must_be_prepared_before_any_build(self):
        result = self.run_setup("custom", input="y\nn\nn\ny\n", ok=False)
        self.assertIn(".env.phone.local", result.stderr)
        self.assertNotIn(" build", (self.root / "docker.log").read_text())

    def prepare_phone(self):
        ref = self.root / "voices/ref"
        ref.mkdir(parents=True)
        (ref / "developer.wav").write_bytes(b"RIFF-test-reference")
        (self.root / ".env.phone.local").write_text("""CALLS_ENABLED=true
TTS_ENGINE=drama3
TTS_MODE=server
DRAMA3_URL=http://host.docker.internal:8091
DRAMA3_MODEL=models/drama-3
TTS_REF_AUDIO=/voices-ref/developer.wav
TTS_REF_TEXT=This is the reference transcript.
GROQ_API_KEY=test-key
PUBLIC_BASE_URL=https://kin-test.invalid
TELEPHONY_PROVIDER=twilio
TWILIO_SID=test-sid
TWILIO_TOKEN=test-token
TWILIO_FROM_NUMBER=+919876543210
""")

    def test_phone_overlay_and_unused_phone_file_isolation(self):
        self.prepare_phone()
        self.run_setup("demo")
        self.assertEqual(self.config()["services"]["web"]["environment"]["CALLS_ENABLED"], "false")
        self.run_setup("configure", input="3\ny\nn\nn\ny\n3000\n")
        cfg = self.config()
        self.assertIn("voice", cfg["services"])
        self.assertIn("proxy", cfg["services"])
        self.assertEqual(cfg["services"]["web"]["environment"]["TTS_ENGINE"], "drama3")
        self.assertEqual(cfg["services"]["web"]["environment"]["CALLS_ENABLED"], "true")

    def test_failed_start_retains_config_and_provides_recovery(self):
        self.env["TEST_FAIL_UP"] = "1"
        result = self.run_setup("demo", ok=False)
        self.assertIn("./setup.sh start", result.stderr)
        self.assertTrue((self.root / ".env.docker.local").exists())
        self.assertFalse((self.root / ".kin-local.lock").exists())
        self.env["TEST_FAIL_UP"] = "0"
        self.run_setup("start")
        log = (self.root / "docker.log").read_text()
        self.assertIn("--remove-orphans --wait", log)
        self.assertNotIn("down --volumes", log)

    def test_interrupted_input_and_concurrent_setup_fail_cleanly(self):
        result = self.run_setup("configure", ok=False)
        self.assertIn("Input closed", result.stderr)
        self.assertIn("Input closed", self.run_setup("configure", input="3\n", ok=False).stderr)
        (self.root / ".kin-local.lock").mkdir()
        self.assertIn("Another setup", self.run_setup("configure", ok=False).stderr)
        self.assertTrue((self.root / ".kin-local.lock").exists())


if __name__ == "__main__":
    unittest.main()
