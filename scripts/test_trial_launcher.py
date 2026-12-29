"""Run the packaged .command entry points against isolated Compose configuration."""

import json
import re
import runpy
import shutil
import stat
import subprocess
import tempfile
import unittest
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
TRIAL = runpy.run_path(str(ROOT / "scripts/apple-silicon-trial.py"))

# Reconstruct the one permitted invocation. No other arguments reach Docker.
DOCKER = r"""#!/bin/sh
set -eu
if [ "$#" = 9 ] && [ "$*" = "compose -p $3 -f compose.yaml -f compose.override.yaml config --environment" ]; then
    exec "$REAL_DOCKER" compose -p "$3" -f compose.yaml -f compose.override.yaml config --environment
fi
printf '%s\n' "$*" >> "$CALLS"
case "$*" in
    "compose version --short") printf '%s\n' "${COMPOSE_TEST_VERSION:-2.24.4}" ;;
    "version --format "*) printf '%s\n' "${TEST_SERVER:-linux/arm64}" ;;
    "context inspect --format "*) printf '%s\n' "${TEST_CONTEXT:-unix:///var/run/docker.sock}" ;;
    "ps -a "*) printf '%s\n' "${MANAGER:-}" ;;
    "volume ls -q "*) printf '%s\n' "${VOLUME:-}" ;;
    compose*" ps -q postgres") printf '%s\n' "${TEST_ID-abcdef012345}" ;;
    "inspect --format "*) printf '%s\n' "${VOLUME:-milo-trial_postgres_data}" ;;
    "exec "*'printf '*'POSTGRES_DB'*'POSTGRES_USER'*)
        printf '%s\n%s' "${TEST_DB:-milo}" "${TEST_USER:-milo}" ;;
    "exec -i "*'psql -XqAt'*)
        sql=$(cat)
        case "$sql" in
            *to_regclass*) printf '%s\n' "${PENDING:-0}" ;;
            *drizzle_migrations*)
                if [ ! -f "$CALLS.migrated" ]; then echo "${BEFORE:-8|1|2|3}"
                elif [ "$#" = 8 ]; then echo "${AFTER:-25|1|2|3}"
                else echo "${ORIGINAL:-8|1|2|3}"
                fi ;;
            *) exit 96 ;;
        esac ;;
    "exec "*'pg_dump '*)
        printf 'fake backup'
        [ "${FAIL_AT:-}" != dump ] ;;
    "exec -i "*'pg_restore '*)
        [ "$(cat)" = 'fake backup' ] && [ "${FAIL_AT:-}" != restore ] || exit 95 ;;
    compose*" stop web agent-service") [ "${FAIL_AT:-}" != stop ] ;;
    compose*" run --rm --no-deps --pull never -T -e PGDATABASE=milo_restore_"*" migrate")
        [ "${FAIL_AT:-}" != migrate ] || exit 94
        touch "$CALLS.migrated" ;;
    "load --input images.tar"|compose*" up --no-build --pull never -d --wait"|compose*" down") ;;
    *) exit 97 ;;
esac
"""
LSOF = r"""#!/bin/sh
case " ${BUSY_PORTS:-} " in
    *" ${1#-iTCP:} "*) exit 0 ;;
    *) exit 1 ;;
esac
"""
CURL = r"""#!/bin/sh
printf 'curl %s\n' "$*" >> "$CALLS"
exit "${CURL_STATUS:-0}"
"""


def executable(path, text):
    path.write_text(text)
    path.chmod(0o700)


class TrialPackageTest(unittest.TestCase):
    def test_guide_uses_version_from_the_exported_tree(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            package = root / "package.json"
            package.write_text(json.dumps({"name": "milo", "version": "1.2.3"}))
            version = TRIAL["product_version"](root)
            self.assertEqual(version, "1.2.3")
            self.assertIn("Milo v1.2.3", TRIAL["trial_guide"](version).splitlines()[0])
            for bad in (None, 3, "1.2.3\n", "v1.2.3", "1.2.3 **untrusted**"):
                package.write_text(json.dumps({"name": "milo", "version": bad}))
                with self.assertRaises(ValueError):
                    TRIAL["product_version"](root)

    def test_rejects_ledger_token_in_a_packaged_image(self):
        config = {
            "Cmd": ["node", "apps/web/server.js"],
            "Labels": {"org.opencontainers.image.revision": "example"},
            "Env": ["MILO_LEDGER_ACCESS_TOKEN=sample"],
        }
        with self.assertRaisesRegex(ValueError, "operator configuration"):
            TRIAL["validate_config"](config, "web", "example")
        config["Env"] = []
        TRIAL["validate_config"](config, "web", "example")


class TrialLauncherTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        home = Path(tmp.name).resolve()
        self.app = home / "Milo trial"
        (self.app / "scripts").mkdir(parents=True)
        self.dotenv = self.app / ".env"
        self.marker = self.app / ".milo/trial-project"
        self.calls = home / "calls"
        (self.app / "images.tar").write_bytes(b"test bundle")
        for name in ("compose.yaml", TRIAL["LAUNCHER"], TRIAL["UPGRADE_HELPER"]):
            shutil.copyfile(ROOT / name, self.app / name)
        images = {role: {"tag": "trial/" + role + ":test"} for role in TRIAL["ROLES"]}
        (self.app / "compose.override.yaml").write_text(TRIAL["override"](images))
        for name, command in TRIAL["COMMANDS"].items():
            executable(self.app / name, command)
        executable(home / "docker", DOCKER)
        executable(home / "curl", CURL)
        executable(home / "lsof", LSOF)
        # Docker Desktop normally finds Compose via the operator's own home.
        plugins = home / ".docker/cli-plugins"
        plugins.mkdir(parents=True)
        desktop = Path("/Applications/Docker.app/Contents/Resources/cli-plugins/docker-compose")
        if desktop.is_file():
            (plugins / "docker-compose").symlink_to(desktop)
        self.env = {
            "HOME": str(home),
            "PATH": str(home) + ":/usr/bin:/bin",
            "DOCKER_CONFIG": str(plugins.parent),
            "DOCKER_HOST": "unix://" + str(home / "absent.sock"),
            "REAL_DOCKER": shutil.which("docker") or "missing-docker-cli",
            "CALLS": str(self.calls),
        }

    def launch(self, command="Start", *args, fail=False, **env):
        self.calls.write_text("")
        result = subprocess.run(
            [self.app / (command + "-Milo.command"), *args],
            cwd=self.app.parent,
            env={**self.env, **env},
            capture_output=True,
            text=True,
            timeout=30,
        )
        output = result.stdout + result.stderr
        calls = self.calls.read_text()
        if self.dotenv.is_file():
            for value in re.findall(
                r"^(?:MILO_CHAT_TOKEN|POSTGRES_PASSWORD|DEEPSEEK_API_KEY)=(.*)$",
                self.dotenv.read_text(),
                re.M,
            ):
                secret = value.strip(" '\"")
                self.assertFalse(secret and secret in output + calls, "credential leaked")
        if fail:
            self.assertNotEqual(result.returncode, 0)
            self.assertNotRegex(calls, r"(?m)^load |^compose -p |^curl ")
        elif env.get("CURL_STATUS"):
            self.assertNotEqual(result.returncode, 0)
            self.assertIn("/api/model", calls)
            self.assertNotIn("已就绪", output)
        else:
            self.assertEqual(result.returncode, 0, output)
        return calls

    def test_preflight_requires_local_compatible_engine_and_complete_bundle(self):
        for flags in [
            {"COMPOSE_TEST_VERSION": "v2.24.3"},
            {"COMPOSE_TEST_VERSION": "2.9.5"},
            {"TEST_SERVER": "linux/amd64"},
            {"TEST_CONTEXT": "tcp://remote:2375"},
            {"DOCKER_HOST": "ssh://remote"},
        ]:
            with self.subTest(flags=flags):
                self.launch(fail=True, **flags)
                self.assertFalse(self.dotenv.exists())
                self.assertFalse(self.marker.exists())
        (self.app / "images.tar").unlink()
        self.launch(fail=True)
        self.assertFalse(self.dotenv.exists())

    def test_first_start_chooses_free_ports_and_preserves_them(self):
        calls = self.launch(
            COMPOSE_TEST_VERSION="v2.39.2-desktop.1",
            BUSY_PORTS="3330 3331 4412 55432",
        )
        self.assertIn("http://127.0.0.1:3332/api/model", calls)
        saved = self.dotenv.read_text()
        for setting in ("PORT=3332", "AGENT_PORT=4413", "POSTGRES_PORT=55433"):
            self.assertIn(setting, saved.splitlines())
        flags = {"VOLUME": "milo-trial_postgres_data", "BUSY_PORTS": "3332"}
        self.launch(fail=True, **flags)
        self.assertIn("3332/api/model", self.launch(MANAGER=str(self.app), **flags))
        self.assertEqual(self.dotenv.read_text(), saved)

    def test_reserves_custom_ports_and_never_replaces_them(self):
        self.dotenv.write_text("AGENT_PORT=3331\n")
        self.launch(fail=True, BUSY_PORTS="3331")
        self.launch(fail=True, PORT="3331")
        self.launch(fail=True, PORT="65536")
        self.launch(fail=True, BUSY_PORTS="3330", PORT="3330")
        self.launch(fail=True, BUSY_PORTS=" ".join(str(i) for i in range(3330, 3365)))
        self.assertEqual(self.dotenv.read_text(), "AGENT_PORT=3331\n")
        self.assertIn("3332/api/model", self.launch(BUSY_PORTS="3330"))
        self.assertIn("AGENT_PORT=3331", self.dotenv.read_text().splitlines())

    def test_existing_volume_keeps_default_ports(self):
        self.dotenv.write_text("POSTGRES_DB=" + self.record_copy() + "\n")
        self.launch("Start", "--use-existing", fail=True,
                    VOLUME="milo-trial_postgres_data", BUSY_PORTS="3330")
        self.assertNotIn("PORT=", self.dotenv.read_text())

    def prepare(self, confirmation="milo-trial", success=False, **env):
        folder = self.app / "packages/db/drizzle"
        folder.mkdir(parents=True, exist_ok=True)
        for n in range(25):
            (folder / f"{n:04d}_test.sql").touch()
        self.calls.write_text("")
        migrated = self.calls.with_suffix(".migrated")
        if migrated.exists():
            migrated.unlink()
        result = subprocess.run(
            [self.app / "Prepare-Upgrade.command"],
            cwd=self.app.parent,
            env={**self.env, **env},
            input=confirmation + "\n",
            capture_output=True,
            text=True,
            timeout=30,
        )
        calls = self.calls.read_text()
        output = result.stdout + result.stderr
        self.assertNotIn("private-password", output + calls)
        self.assertNotIn(" down", calls)
        self.assertNotIn(" up ", calls)
        self.assertNotIn("dropdb", calls)
        self.assertEqual(result.returncode == 0, success, output)
        self.assertEqual((self.marker.parent / "trial-copy").exists(), success)
        self.assertFalse(self.marker.exists())
        return calls

    def test_upgrade_requires_original_volume_user_project_and_idle_queue(self):
        for options in [
            {"confirmation": ""},
            {"confirmation": "milo-trial-other"},
            {"TEST_ID": ""},
            {"TEST_USER": "another"},
            {"TEST_DB": "another"},
            {"VOLUME": "milo_postgres_data"},
            {"PENDING": "1"},
            {"BEFORE": "26|1|2|3"},
        ]:
            with self.subTest(options=options):
                calls = self.prepare(**options)
                self.assertNotIn(" stop ", calls)
                self.assertNotIn("pg_dump", calls)
                self.assertNotIn("load --input", calls)
        self.marker.parent.mkdir()
        self.assertNotIn(" stop ", self.prepare())

    def test_upgrade_never_authorizes_switch_on_failure(self):
        for options in [
            {"FAIL_AT": "stop"},
            {"FAIL_AT": "dump"},
            {"FAIL_AT": "restore"},
            {"FAIL_AT": "migrate"},
            {"AFTER": "24|1|2|3"},
            {"AFTER": "25|1|0|3"},
            {"ORIGINAL": "25|1|2|3"},
        ]:
            with self.subTest(options=options):
                if self.marker.parent.exists():
                    self.marker.parent.rmdir()
                calls = self.prepare(**options)
                self.assertIn(" stop web agent-service", calls)
                if options.get("FAIL_AT") in ("stop", "dump", "restore"):
                    self.assertNotIn(" run ", calls)

    def test_upgrade_restores_only_a_copy_and_preserves_configuration(self):
        settings = (
            "MILO_TRIAL_PROJECT=milo-trial-blue\nPOSTGRES_DB=other_db\n"
            "POSTGRES_USER=other_user\nPOSTGRES_PASSWORD=private-password\n"
        )
        self.dotenv.write_text(settings)
        calls = self.prepare(
            confirmation="milo-trial-blue", success=True, TEST_USER="other_user",
            TEST_DB="other_db", VOLUME="milo-trial-blue_postgres_data",
        )
        self.assertEqual(self.dotenv.read_text(), settings)
        project, copy = (self.marker.parent / "trial-copy").read_text().splitlines()
        self.assertEqual(project, "milo-trial-blue")
        self.assertRegex(copy, r"^milo_restore_[0-9]{14}_[0-9]+$")
        self.assertIn(f"-e PGDATABASE={copy} migrate", calls)
        self.assertLess(calls.index(" stop "), calls.index("pg_dump"))
        self.assertLess(calls.index("pg_dump"), calls.index("pg_restore"))
        self.assertLess(calls.index("pg_restore"), calls.index(" run "))
        backup, = self.app.parent.glob("milo-backup.*/milo.dump")
        self.assertEqual(backup.read_bytes(), b"fake backup")
        self.assertEqual(stat.S_IMODE(backup.stat().st_mode), 0o600)

    def test_first_start_and_restart(self):
        calls = self.launch()
        self.assertIn("load --input images.tar", calls)
        self.assertIn("up --no-build --pull never -d --wait", calls)
        self.assertIn("http://127.0.0.1:3330/api/model", calls)
        self.assertEqual(self.marker.read_text(), "milo-trial\n")
        self.assertEqual(stat.S_IMODE(self.dotenv.stat().st_mode), 0o600)
        settings = self.dotenv.read_text()
        self.assertRegex(settings, r"(?m)^MILO_CHAT_TOKEN=[a-f0-9]{64}$")
        self.assertRegex(settings, r"(?m)^POSTGRES_PASSWORD=[a-f0-9]{48}$")
        self.launch(VOLUME="milo-trial_postgres_data", MANAGER=str(self.app))
        self.assertEqual(self.dotenv.read_text(), settings)
        self.assertIn(
            "compose -p milo-trial -f compose.yaml -f compose.override.yaml down\n",
            self.launch("Stop"),
        )
        self.dotenv.unlink()
        self.marker.unlink()
        self.launch()
        for line in settings.splitlines():
            self.assertNotIn(line, self.dotenv.read_text())

    def test_custom_project_and_existing_credentials(self):
        settings = (
            "MILO_TRIAL_PROJECT=milo-trial-blue\nPORT=3366\n"
            "POSTGRES_PASSWORD=keep-db-secret\nMILO_CHAT_TOKEN=keep-token\n"
            "DEEPSEEK_API_KEY=keep-api-secret\n"
        )
        self.dotenv.write_text(settings)
        self.dotenv.chmod(0o644)
        calls = self.launch()
        self.assertIn("compose -p milo-trial-blue ", calls)
        self.assertIn("http://127.0.0.1:3366/api/model", calls)
        self.assertEqual(self.marker.read_text(), "milo-trial-blue\n")
        self.assertEqual(self.dotenv.read_text(), settings)
        self.assertEqual(stat.S_IMODE(self.dotenv.stat().st_mode), 0o600)
        for action in ("Start", "Stop"):
            self.launch(action, fail=True, MILO_TRIAL_PROJECT="milo-trial-other")

    def test_wrong_directory_and_unmarked_stop(self):
        self.launch("Stop", fail=True)
        self.launch(fail=True, MILO_TRIAL_PROJECT="milo")
        self.launch(fail=True, MANAGER="/another/trial")
        self.assertFalse(self.dotenv.exists())
        self.launch()
        self.launch("Stop", fail=True, MANAGER="/another/trial")

    def test_refuses_linked_configuration(self):
        target = self.app.parent / "private-settings"
        target.write_text("PORT=3355\n")
        self.dotenv.symlink_to(target)
        self.launch(fail=True)
        self.assertEqual(target.read_text(), "PORT=3355\n")

    def test_invalid_dotenv_does_not_echo_the_offending_secret(self):
        for key, quote in (("MILO_CHAT_TOKEN", "'"), ("POSTGRES_PASSWORD", '"')):
            with self.subTest(key=key):
                self.dotenv.write_text(key + "=" + quote + "unclosed-secret\n")
                self.launch(fail=True)

    def test_failed_model_probe_can_still_stop(self):
        self.launch(CURL_STATUS="22")
        self.assertIn(" down\n", self.launch("Stop"))

    def record_copy(self):
        self.marker.parent.mkdir()
        database = "milo_restore_20261228124500_1234"
        (self.marker.parent / "trial-copy").write_text("milo-trial\n" + database + "\n")
        return database

    def test_existing_volume_needs_consent_and_original_configuration(self):
        self.launch("Start", "--use-existing", fail=True)
        self.env["VOLUME"] = "milo-trial_postgres_data"
        self.launch(fail=True)
        self.launch("Start", "--use-existing", fail=True)
        self.assertFalse(self.dotenv.exists())
        self.dotenv.write_text("POSTGRES_DB=" + self.record_copy() + "\n")
        self.launch("Start", "--use-existing")
        self.assertIn("MILO_CHAT_TOKEN=", self.dotenv.read_text())
        self.assertNotIn("POSTGRES_PASSWORD=", self.dotenv.read_text())
        self.dotenv.unlink()
        self.launch(fail=True)
        self.assertFalse(self.dotenv.exists())

    def test_upgrade_and_restart_require_the_migrated_copy(self):
        database = self.record_copy()
        self.env["VOLUME"] = "milo-trial_postgres_data"
        self.launch("Start", "--use-existing", fail=True)
        self.assertFalse(self.dotenv.exists())
        self.dotenv.write_text("POSTGRES_DB=" + database + "\n")
        self.launch("Start", "--use-existing", POSTGRES_DB="milo", fail=True)
        self.launch("Start", "--use-existing", POSTGRES_DB=database + "1", fail=True)
        self.launch("Start", "--use-existing", MILO_TRIAL_PROJECT="milo-trial-other", fail=True)
        self.assertFalse(self.marker.exists())
        self.launch("Start", "--use-existing")
        self.assertEqual(self.marker.read_text(), "milo-trial\n" + database + "\n")
        self.launch(POSTGRES_DB="", fail=True)
        self.launch(POSTGRES_DB="milo", fail=True)
        self.launch(VOLUME="", fail=True)
        self.launch()
        self.launch("Stop")

    def test_existing_password_and_missing_token(self):
        previous = "POSTGRES_DB=" + self.record_copy() + "\nPOSTGRES_PASSWORD=custom-old-password"
        self.dotenv.write_text(previous)
        self.launch("Start", "--use-existing", VOLUME="milo-trial_postgres_data")
        self.assertRegex(
            self.dotenv.read_text(), "^" + previous + r"\nMILO_CHAT_TOKEN=[a-f0-9]{64}\n$"
        )

    def test_blank_settings(self):
        self.launch(fail=True, MILO_CHAT_TOKEN="   ")
        self.launch(fail=True, POSTGRES_PASSWORD="")
        self.dotenv.write_text("MILO_CHAT_TOKEN=\nPOSTGRES_PASSWORD='   '\n")
        self.launch()
        settings = self.dotenv.read_text()
        self.assertRegex(settings, r"(?m)^MILO_CHAT_TOKEN=[a-f0-9]{64}$")
        self.assertRegex(settings, r"(?m)^POSTGRES_PASSWORD=[a-f0-9]{48}$")


if __name__ == "__main__":
    unittest.main()
