#!/usr/bin/env python3
"""Build and verify an Apple Silicon Docker Compose trial from a local Git commit."""

import argparse
import gzip
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import re
import shutil
import subprocess
import sys
import tarfile
import tempfile

PLATFORM = "linux/arm64"
ROLES = ("web", "agent", "postgres")
SERVICES = {"web": "web", "agent-service": "agent", "migrate": "agent", "postgres": "postgres"}
EXTRAS = {
    "compose.override.yaml",
    "Start-Milo.command",
    "Stop-Milo.command",
    "Prepare-Upgrade.command",
    "TRIAL.zh-CN.md",
    "trial.json",
    "images.tar",
}
LAUNCHER = "scripts/trial-launcher.sh"
UPGRADE_HELPER = "scripts/trial-upgrade.sh"
LAUNCH = """#!/bin/sh
set -eu
umask 077
cd "$(dirname "$0")"
. ./scripts/trial-launcher.sh
"""
START = LAUNCH + 'trial_start "$@"\n'
STOP = LAUNCH + 'trial_stop "$@"\n'
UPGRADE = LAUNCH + '. ./scripts/trial-upgrade.sh\ntrial_prepare_upgrade "$@"\n'
COMMANDS = {"Start-Milo.command": START, "Stop-Milo.command": STOP, "Prepare-Upgrade.command": UPGRADE}
PORTS = {
    "web": ("PORT", 3330, 3000),
    "agent-service": ("AGENT_PORT", 4412, 4111),
    "postgres": ("POSTGRES_PORT", 55432, 5432),
}
GUIDE = """# Milo 本地试用包 · Apple Silicon

适用于配备 Apple 芯片的 Mac。只需本机 Docker Desktop（Compose 2.24.4 及以上），无需安装 Node.js 或 Python。把下载的压缩包和 `SHA256SUMS.txt` 放在同一目录，在该目录运行 `shasum -a 256 -c SHA256SUMS.txt`，显示 OK 后再完整解压。

启动 Docker Desktop，等待引擎就绪。**已有 Milo 试用数据**时请按 [备份与升级](docs/BACKUP-RESTORE.zh-CN.md#apple-silicon-试用包升级) 迁移副本，保留原版目录和配置。不要用新包覆盖原目录。新目录的 `Prepare-Upgrade.command` 会在确认项目名后暂停旧 Web 和 Agent、备份原库并迁移副本。核对成功后再按指南手动切换。

首次安装双击 `Start-Milo.command`，也可在本目录的终端运行 `./Start-Milo.command`。脚本会加载包内镜像，首次启动时自动生成缺少的 Web 与 Agent 连接密钥，为新库生成随机密码，写入仅本人可读的 `.env`。保留本目录及隐藏的 `.env`、`.milo` 文件。不要分享用过的解压目录。

等终端显示「Milo 已就绪」，打开它给出的网址，默认是 http://localhost:3330 。首次新装时，若 3330、4412 或 55432 已占用，脚本会尝试后面 20 个端口，并把选中的替代端口写入 `.env`。已有数据库或明确指定端口时不会自动改动。默认项目名为 `milo-trial`。三个服务只映射到本机回环地址。源码、AGPL 许可证和产品说明随包提供。

## 选择使用方式

1. **不连接账户也能先试**。点「仅使用本机复盘」，在「个人记忆」里保存一条目标、风险偏好或投资原则，刷新后再查看。也可以从铃铛设置日报、周报或月报。无需模型密钥。
2. **复盘交易**。在主机连接同花顺，只读授权和同步需要联网。点「单独同步月报」同步一个月，或选「按区间补齐月报」核对本机缺少的月份再确认。关闭页面后主机会继续补齐。无需替换持仓。选择已保存的月份，试问「帮我全面分析最近两个月的亏损原因」或「我的交易风格怎样」，点击依据核对明细。月报复盘留在本机。
3. **查看持仓**。点「同步持仓」后，可在本机查看分布、做调仓试算或核对财报。需要时从铃铛开启持仓变化提醒，下次手动导入后比较相邻快照。Milo 不会下单，也不提供实时行情。
4. **可选的持仓问答**。在主机上填入自己的 DeepSeek API Key，点击「继续」获取可用模型，选中模型后点击「开始对话」。之后可点击当前模型名称切换模型或更换密钥，保存后下次提问立即生效。在对话框中点击「连接同花顺」，授权后自动将当前持仓只读同步到本机。验证和保存时，Agent 向 DeepSeek 官方模型列表接口核验密钥。提问时，DeepSeek 会收到近期持仓问答与所需的持仓数据。

数据库、账本授权和模型设置分别保存在试用项目的独立数据卷中。密钥保存在仅由 Agent 挂载的 `model_settings` 卷内，文件为 `/home/node/model/deepseek.json`，仅容器内的文件所有者有读写权限。未在界面保存过设置时，仍可在 `.env` 中使用 `DEEPSEEK_API_KEY` 和 `DEEPSEEK_MODEL`。请勿分享 `.env` 或私人数据卷。

双击 `Stop-Milo.command` 或在终端运行 `./Stop-Milo.command` 可停止试用并保留数据。下次启动会在相同项目中使用原有数据卷。

## 启动遇到问题

- 看不到脚本或提示缺少镜像时，请确认下载的是带 Apple Silicon 标识的压缩包，完整解压到可写目录。GitHub 自动生成的源码压缩包不含镜像。脚本未经过 Apple 签名或公证，运行前请核实下载来源和校验值。
- 如果 Docker 环境不符，请检查当前连接的是本机 Docker Desktop、引擎已启动，且支持 Linux ARM64。远程 Docker 不适用于本机试用。
- 发现已有试用项目时，先用原目录的脚本管理它。需要保留数据时按升级指南操作。端口冲突请核对终端与 `.env`。修改前先在原目录停机，不要删卷。
- 若网页未能打开，核对终端最后显示的端口，再检查 Docker Desktop 中该项目的状态。请勿公开日志中的个人数据、密钥或数据库地址。

## 自定义宿主机端口和试用项目名

如需独立试用，在新的解压目录中、首次启动前创建 `.env` 并设置不同的项目名和三个空闲端口。已有配置请逐行修改，保留密钥和密码。

```dotenv
MILO_TRIAL_PROJECT=milo-trial-second
PORT=3331
AGENT_PORT=4413
POSTGRES_PORT=55433
```

上述配置下打开 http://localhost:3331 。Compose 会优先使用当前终端显式导出的同名变量。要从 Finder 启停，请将自定义值保存在本目录的 `.env`，保证每次读取相同配置。自定义项目名使用 `milo-trial-` 前缀和独立的后缀。同名项目共享数据卷。更换端口前先按原配置运行停止脚本。每个解压目录只管理首次启动的项目。遇到项目名或目录冲突时，请回到原目录检查配置。

容器间的内部端口遵循原项目设置，其他变量参见 .env.example。若仅需修改一个端口，可只在 .env 中写下对应的一行。镜像及版本记录见 trial.json，源码版说明见 README.zh-CN.md。
"""


def require(condition, message):
    if not condition:
        raise ValueError(message)


def output(args):
    return subprocess.check_output(args)


def git(repo, *args):
    return output(["git", "-C", str(repo), *args])


def stream_digest(source):
    h = hashlib.sha256()
    while buf := source.read(4 * 1024 * 1024):
        h.update(buf)
    return h.hexdigest()


def digest(file):
    with file.open("rb") as source:
        return stream_digest(source)


def product_version(root):
    package = json.loads((root / "package.json").read_text())
    version = package.get("version")
    require(
        package.get("name") == "milo"
        and isinstance(version, str)
        and re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+(?:-[A-Za-z0-9.-]+)?", version),
        "Invalid Milo product version.",
    )
    return version


def trial_guide(version):
    return GUIDE.replace("Milo 本地试用包", f"Milo v{version} 本地试用包", 1)


def source_files(repo, rev):
    commit = (
        git(repo, "rev-parse", "--verify", "--end-of-options", rev + "^{commit}").decode().strip()
    )
    tree = {}
    for row in git(repo, "ls-tree", "-rz", commit).split(b"\0"):
        if not row:
            continue
        meta, raw_path = row.split(b"\t", 1)
        mode, kind, oid = meta.decode().split()
        path = raw_path.decode()
        parts = PurePosixPath(path).parts
        require(kind == "blob" and mode in ("100644", "100755"), "Unsupported Git entry: " + path)
        require(
            path not in EXTRAS and not path.startswith("/") and ".." not in parts,
            "Reserved source path: " + path,
        )
        require(
            not any(
                n == ".env"
                or n.startswith(".env.")
                and n != ".env.example"
                or n in (
                    ".git", "node_modules", ".next", ".milo", "ledger-auth",
                    "postgres_data", "model_settings", "deepseek.json",
                )
                for n in parts
            ),
            "Private/runtime path in source: " + path,
        )
        tree[path] = (oid, int(mode, 8) & 0o111 != 0)
    require(
        {"compose.yaml", "LICENSE", "Dockerfile", ".env.example", "package.json",
         LAUNCHER, UPGRADE_HELPER} <= tree.keys(),
        "This commit has no complete Milo source tree.",
    )
    return commit, tree


def validate_config(config, role, commit):
    commands = {
        "web": ["node", "apps/web/server.js"],
        "agent": ["node", "dist/main.js"],
        "postgres": ["postgres"],
    }
    require(config.get("Cmd") == commands[role], "Unexpected image command: " + role)
    env = dict(s.split("=", 1) for s in config.get("Env") or () if "=" in s)
    require(
        not any(
            env.get(k)
            for k in (
                "DATABASE_URL",
                "PGPASSWORD",
                "POSTGRES_PASSWORD",
                "SEC_USER_AGENT",
                "MILO_MOBILE_OWNER",
                "OPENAI_API_KEY",
                "ANTHROPIC_API_KEY",
                "DEEPSEEK_API_KEY",
                "MILO_CHAT_TOKEN",
                "MILO_LEDGER_ACCESS_TOKEN",
            )
        ),
        "Image carries nonempty operator configuration: " + role,
    )
    if role == "agent":
        require(config.get("User") == "node", "The agent image must run as node.")
    if role == "postgres":
        require(env.get("PG_MAJOR") == "17", "Expected PostgreSQL 17.")
    else:
        revision = (config.get("Labels") or {}).get("org.opencontainers.image.revision")
        require(revision == commit, "Missing or incorrect OCI source revision: " + role)


def inspect_image(ref, role, commit):
    require(ref and not ref.startswith("-"), "Invalid image reference.")
    result = json.loads(output(["docker", "image", "inspect", "--platform", PLATFORM, ref]))[0]
    require(
        result.get("Os") == "linux" and result.get("Architecture") == "arm64",
        "Wrong architecture: " + role,
    )
    validate_config(result["Config"], role, commit)
    identity = result["Id"]
    require(re.fullmatch(r"sha256:[0-9a-f]{64}", identity), "Invalid image identity: " + role)
    return {
        "id": identity,
        "layers": result["RootFS"]["Layers"],
        "tag": "milo-trial-local/" + role + ":" + commit[:12] + "-arm64-" + identity[7:19],
    }


def override(images):
    parts = ["name: milo-trial", "services:"]
    for service, role in SERVICES.items():
        parts.extend(
            ["  " + service + ":", "    image: " + images[role]["tag"], "    platform: linux/arm64"]
        )
        if service in PORTS:
            variable, host, container = PORTS[service]
            published = "${" + variable + ":-" + str(host) + "}"
            parts.extend(["    ports: !override", f'      - "127.0.0.1:{published}:{container}"'])
            if service == "web":
                parts.extend(
                    ["    environment:", '      MILO_LOOPBACK_PUBLISHED_PORT: "' + published + '"']
                )
    return "\n".join(parts) + "\n"


def read_source(repo, commit, tree, root):
    # Stream Git's archive of this commit, independent of the working directory and its local settings.
    with tempfile.TemporaryFile() as git_archive:
        subprocess.run(
            ["git", "-C", str(repo), "archive", "--format=tar", commit],
            stdout=git_archive,
            check=True,
        )
        git_archive.seek(0)
        seen = set()
        with tarfile.open(fileobj=git_archive, mode="r:") as tar:
            for member in tar:
                if member.isdir():
                    continue
                path = member.name
                require(
                    path in tree and path not in seen and member.isfile(),
                    "Unexpected git archive member: " + path,
                )
                target = root / path
                target.parent.mkdir(parents=True, exist_ok=True)
                with target.open("xb") as dest:
                    shutil.copyfileobj(tar.extractfile(member), dest)
                target.chmod(0o755 if tree[path][1] else 0o644)
                seen.add(path)
        require(seen == tree.keys(), "git archive omitted tracked files.")


def check_docker_archive(path, images, commit):
    # Match Docker's RepoTags to the config and actual layer chain for each verified local image.
    # Docker Desktop may report an OCI manifest as the image ID; classic Docker reports the config ID.
    with tarfile.open(path, "r:") as tar:
        files = {}
        for member in tar:
            if member.isfile():
                require(member.name not in files, "Duplicate image archive member: " + member.name)
                files[member.name] = member

        def payload(name):
            return tar.extractfile(files[name]).read()

        manifest = json.loads(payload("manifest.json"))
        tags = {image["tag"]: role for role, image in images.items()}
        oci = {}
        if "index.json" in files:
            for descriptor in json.loads(payload("index.json"))["manifests"]:
                annotations = descriptor.get("annotations") or {}
                tag = annotations.get("io.containerd.image.name") or annotations.get(
                    "org.opencontainers.image.ref.name", ""
                )
                if tag.startswith("docker.io/"):
                    tag = tag[len("docker.io/") :]
                require(tag in tags and tag not in oci, "Unexpected or duplicate OCI image: " + tag)
                oid = descriptor["digest"]
                require(re.fullmatch(r"sha256:[0-9a-f]{64}", oid), "Invalid OCI manifest digest.")
                raw = payload("blobs/sha256/" + oid[7:])
                require(hashlib.sha256(raw).hexdigest() == oid[7:], "Damaged OCI manifest: " + tag)
                oci[tag] = (oid, json.loads(raw))
            require(oci.keys() == tags.keys(), "Missing image from OCI index.")
        seen = set()
        layer_hashes = {}
        for entry in manifest:
            tagged = entry.get("RepoTags") or []
            require(
                len(tagged) == 1 and tagged[0] in tags and tagged[0] not in seen,
                "Unexpected or duplicate Docker image tag in images.tar.",
            )
            tag = tagged[0]
            image = images[tags[tag]]
            config_raw = payload(entry["Config"])
            config = json.loads(config_raw)
            cfg_hash = hashlib.sha256(config_raw).hexdigest()
            require(
                config.get("architecture") == "arm64" and config.get("os") == "linux",
                "Saved platform mismatch: " + tag,
            )
            require(
                config["rootfs"]["diff_ids"] == image["layers"], "Saved layers mismatch: " + tag
            )
            validate_config(config["config"], tags[tag], commit)
            require(
                len(entry["Layers"]) == len(image["layers"]), "Saved layer count mismatch: " + tag
            )
            for layer, expected in zip(entry["Layers"], image["layers"]):
                if layer not in layer_hashes:
                    with tar.extractfile(files[layer]) as stream:
                        # Docker save can carry either plain tar layers or gzip-compressed OCI blobs.
                        compressed = stream.read(2) == b"\x1f\x8b"
                        stream.seek(0)
                        raw_hash = stream_digest(stream)
                        if layer.startswith("blobs/sha256/"):
                            require(
                                layer == "blobs/sha256/" + raw_hash, "Damaged OCI layer: " + layer
                            )
                        if compressed:
                            stream.seek(0)
                            with gzip.GzipFile(fileobj=stream) as contents:
                                raw_hash = stream_digest(contents)
                        layer_hashes[layer] = "sha256:" + raw_hash
                require(layer_hashes[layer] == expected, "Damaged layer content: " + layer)
            if tag in oci:
                manifest_id, obj = oci[tag]
                require(
                    obj["config"]["digest"] == "sha256:" + cfg_hash, "OCI config mismatch: " + tag
                )
                layer_names = [
                    "blobs/" + layer["digest"].replace(":", "/") for layer in obj["layers"]
                ]
                require(layer_names == entry["Layers"], "OCI layer list mismatch: " + tag)
                require(
                    image["id"] in (manifest_id, "sha256:" + cfg_hash),
                    "Saved image ID mismatch: " + tag,
                )
            else:
                require(image["id"] == "sha256:" + cfg_hash, "Saved image ID mismatch: " + tag)
            seen.add(tag)
        require(seen == tags.keys(), "Missing role from saved image archive.")


def compose_check(root, images):
    # Compare the merged trial config to the official Compose model with the same explicit choices.
    # Use a disposable directory to exercise Compose's automatic .env without writing an operator's file.
    trusted = Path(__file__).resolve().with_name("trial-launcher.sh")
    for name in (LAUNCHER, UPGRADE_HELPER):
        require(
            (root / name).read_bytes() == trusted.with_name(Path(name).name).read_bytes(),
            "Trial helper changed: " + name,
        )
    keys = ("MILO_TRIAL_PROJECT", "PORT", "AGENT_PORT", "POSTGRES_PORT")
    neutral = {
        k: v for k, v in os.environ.items() if k not in keys and not k.startswith("COMPOSE_")
    }
    defaults = {
        "MILO_TRIAL_PROJECT": "milo-trial",
        **{var: str(port) for var, port, _ in PORTS.values()},
    }
    explicit = dict(zip(keys, ("milo-trial-config-check", "3350", "4450", "55550")))
    shell = {"PORT": "3351", "MILO_TRIAL_PROJECT": "milo-trial-shell-check"}
    with tempfile.TemporaryDirectory(prefix="milo-compose-check-") as temp:
        check = Path(temp)
        for filename in ("compose.yaml", "compose.override.yaml"):
            shutil.copyfile(root / filename, check / filename)
        for dotenv, exported in (({}, {}), (explicit, {}), (explicit, shell)):
            if dotenv:
                (check / ".env").write_text(
                    "".join(f"{key}={val}\n" for key, val in dotenv.items())
                )
            expected = {**defaults, **dotenv, **exported}
            project = expected["MILO_TRIAL_PROJECT"]
            base = json.loads(
                subprocess.check_output(
                    [
                        "docker",
                        "compose",
                        "-p",
                        project,
                        "-f",
                        "compose.yaml",
                        "config",
                        "--format",
                        "json",
                    ],
                    cwd=check,
                    env={**neutral, **expected},
                )
            )
            merged = json.loads(
                subprocess.check_output(
                    [
                        "sh", "-ec", '. "$1"; trial_project; trial_compose config --format json',
                        "sh", str(trusted),
                    ],
                    cwd=check,
                    env={**neutral, "COMPOSE_PROJECT_NAME": "milo", **exported},
                )
            )
            require(merged["name"] == project, "Trial project name mismatch.")
            require(
                set(base["services"]) == SERVICES.keys(),
                "Review this commit's Compose service layout.",
            )
            for name, role in SERVICES.items():
                require(
                    merged["services"][name].pop("image") == images[role]["tag"],
                    "Trial image mismatch: " + name,
                )
                require(
                    merged["services"][name].pop("platform") == PLATFORM,
                    "Trial platform mismatch: " + name,
                )
                base["services"][name].pop("image", None)
                base["services"][name].pop("platform", None)
            for name, (var, _, inner) in PORTS.items():
                ports = merged["services"][name]["ports"]
                require(
                    len(ports) == 1
                    and ports[0]["host_ip"] == "127.0.0.1"
                    and ports[0]["published"] == expected[var]
                    and ports[0]["target"] == inner,
                    "Trial port mismatch: " + name,
                )
            require(
                merged["services"]["web"]["environment"]["MILO_LOOPBACK_PUBLISHED_PORT"]
                == expected["PORT"],
                "Web callback port mismatch.",
            )
            require(
                all(
                    spec["name"] == project + "_" + volume
                    for volume, spec in merged["volumes"].items()
                ),
                "Trial volume name mismatch.",
            )
            # The trial inherits the model volume from compose.yaml. The Web
            # service may proxy requests but must not mount the credentials.
            mounts = [
                (name, volume.get("target"))
                for name, service in merged["services"].items()
                for volume in service.get("volumes", [])
                if volume.get("source") == "model_settings"
            ]
            require(
                mounts == [("agent-service", "/home/node/model")]
                and merged["services"]["agent-service"]["environment"].get("MILO_MODEL_DIR")
                == "/home/node/model",
                "Model settings require a private Agent volume.",
            )
            require(base == merged, "Trial configuration changed unrelated Compose settings.")


def build_images(root, temp, commit):
    # Both targets share one BuildKit solve against the clean, exported Git tree.
    tags = {
        role: f"milo-trial-build/{role}:{commit[:12]}-{temp.name.lstrip('.')}"
        for role in ("web", "agent")
    }
    bake = {
        "target": {
            role: {
                "context": str(root),
                "dockerfile": "Dockerfile",
                "target": role,
                "platforms": [PLATFORM],
                "labels": {"org.opencontainers.image.revision": commit},
                "tags": [tag],
                "output": ["type=docker"],
            }
            for role, tag in tags.items()
        }
    }
    definition = temp / "build.json"
    definition.write_text(json.dumps(bake))
    subprocess.run(
        ["docker", "buildx", "bake", "-f", str(definition), "web", "agent"], check=True, cwd=temp
    )
    return tags


def postgres_image(root):
    config = json.loads(
        output(
            ["docker", "compose", "-f", str(root / "compose.yaml"), "config", "--format", "json"]
        )
    )
    ref = config["services"]["postgres"]["image"]
    local = subprocess.run(
        ["docker", "image", "inspect", "--platform", PLATFORM, ref],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    if local.returncode:
        subprocess.run(["docker", "pull", "--platform", PLATFORM, ref], check=True)
    return ref


def pack(args, commit, tree):
    target = Path(args.output).expanduser().resolve()
    require(target.suffixes[-2:] == [".tar", ".gz"], "Output filename must end in .tar.gz")
    require(
        target.parent.is_dir() and not target.exists(),
        "Output directory must exist and destination must be new.",
    )
    root_name = "Milo-" + commit[:12] + "-linux-arm64"
    with tempfile.TemporaryDirectory(prefix=".milo-trial-", dir=target.parent) as tmp:
        root = Path(tmp) / root_name
        root.mkdir()
        read_source(args.repo, commit, tree, root)
        version = product_version(root)
        app_refs = build_images(root, Path(tmp), commit)
        try:
            refs = {**app_refs, "postgres": postgres_image(root)}
            images = {role: inspect_image(refs[role], role, commit) for role in ROLES}
            require(
                len({v["id"] for v in images.values()}) == len(ROLES),
                "Expected three separate role images.",
            )
            for role, entry in images.items():
                subprocess.run(["docker", "image", "tag", refs[role], entry["tag"]], check=True)
                require(
                    inspect_image(entry["tag"], role, commit)["id"] == entry["id"],
                    "Image changed while assigning bundle tag: " + role,
                )
        finally:
            subprocess.run(["docker", "image", "rm", *app_refs.values()], check=False)
        (root / "compose.override.yaml").write_text(override(images))
        for name, contents in COMMANDS.items():
            (root / name).write_text(contents)
            (root / name).chmod(0o755)
        (root / "TRIAL.zh-CN.md").write_text(trial_guide(version))
        compose_check(root, images)
        image_tar = root / "images.tar"
        subprocess.run(
            [
                "docker",
                "image",
                "save",
                "--platform",
                PLATFORM,
                "-o",
                str(image_tar),
                *(v["tag"] for v in images.values()),
            ],
            check=True,
        )
        check_docker_archive(image_tar, images, commit)
        info = {
            "version": 3,
            "productVersion": version,
            "commit": commit,
            "platform": PLATFORM,
            "images": images,
            "imagesTarSha256": digest(image_tar),
        }
        (root / "trial.json").write_text(json.dumps(info, ensure_ascii=False, indent=2) + "\n")
        def release_metadata(member):
            # Archive members represent a Git tree and generated trial files.
            # Filesystem ownership belongs to the build host.
            member.uid = member.gid = 0
            member.uname = member.gname = ""
            member.pax_headers = {}
            return member

        packed = Path(tmp) / "bundle.tar.gz"
        with tarfile.open(packed, "w:gz", compresslevel=3) as archive:
            archive.add(root, arcname=root_name, filter=release_metadata)
        # Publish the finished file atomically, refusing to replace a concurrent pack's output.
        os.link(packed, target)
    print("Bundle:", target)
    print("SHA-256:", digest(target))


def verify(args, commit, tree):
    path = Path(args.archive).expanduser().resolve()
    prefix = "Milo-" + commit[:12] + "-linux-arm64"
    seen = set()
    with tempfile.TemporaryDirectory(prefix="milo-trial-verify-") as temp:
        root = Path(temp)
        with tarfile.open(path, "r|gz") as archive:
            for m in archive:
                require(
                    m.uid == m.gid == 0
                    and not (m.uname or m.gname)
                    and set(m.pax_headers) <= {"path", "size", "mtime"},
                    "Host metadata found in trial archive.",
                )
                name = PurePosixPath(m.name)
                require(
                    name.parts and name.parts[0] == prefix and ".." not in name.parts,
                    "Unexpected archive path.",
                )
                rel = str(name.relative_to(prefix))
                if m.isdir():
                    continue
                require(
                    m.isfile() and rel in tree.keys() | EXTRAS and rel not in seen,
                    "Unexpected bundle entry: " + rel,
                )
                seen.add(rel)
                data = archive.extractfile(m)
                if rel in tree:
                    buf = data.read()
                    oid = hashlib.new(
                        "sha1" if len(tree[rel][0]) == 40 else "sha256",
                        b"blob " + str(len(buf)).encode() + b"\0" + buf,
                    ).hexdigest()
                    require(
                        oid == tree[rel][0] and bool(m.mode & 0o111) == tree[rel][1],
                        "Source mismatch: " + rel,
                    )
                    if rel in ("compose.yaml", "package.json", LAUNCHER, UPGRADE_HELPER):
                        (root / rel).parent.mkdir(exist_ok=True)
                        (root / rel).write_bytes(buf)
                else:
                    require(
                        bool(m.mode & 0o111) == (rel in COMMANDS),
                        "Unexpected execute bit: " + rel,
                    )
                    with (root / rel).open("xb") as dest:
                        shutil.copyfileobj(data, dest, 1024 * 1024)
        require(seen == tree.keys() | EXTRAS, "Bundle member missing.")
        info = json.loads((root / "trial.json").read_text())
        version = product_version(root)
        require(
            info["version"] == 3
            and info["productVersion"] == version
            and info["commit"] == commit
            and info["platform"] == PLATFORM
            and set(info["images"]) == set(ROLES),
            "Release manifest mismatch.",
        )
        for role, img in info["images"].items():
            require(
                re.fullmatch(r"sha256:[0-9a-f]{64}", img["id"])
                and img["tag"]
                == "milo-trial-local/" + role + ":" + commit[:12] + "-arm64-" + img["id"][7:19],
                "Unpinned image tag.",
            )
        require(
            all((root / k).read_text() == v for k, v in COMMANDS.items())
            and (root / "TRIAL.zh-CN.md").read_text() == trial_guide(version),
            "Launcher or usage guide changed.",
        )
        require(
            (root / "compose.override.yaml").read_text() == override(info["images"]),
            "Override differs from pinned images.",
        )
        require(
            digest(root / "images.tar") == info["imagesTarSha256"], "Image tar digest mismatch."
        )
        check_docker_archive(root / "images.tar", info["images"], commit)
        compose_check(root, info["images"])
    print(
        "Verified source tree, trial launcher, Compose configuration and archived arm64 images for",
        commit,
    )
    print("SHA-256:", digest(path))


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    subs = ap.add_subparsers(dest="action", required=True)
    for action in ("build", "verify"):
        sub = subs.add_parser(action)
        sub.add_argument(
            "--repo",
            type=Path,
            default=Path(__file__).resolve().parents[1],
            help="Local Git repository (defaults to this script’s checkout)",
        )
        sub.add_argument(
            "--rev", required=True, help="Source Git revision, resolved once to a full commit ID"
        )
        if action == "build":
            sub.add_argument("--output", required=True, help="New .tar.gz in an existing directory")
        else:
            sub.add_argument(
                "--archive", required=True, help="Trial bundle to inspect without loading images"
            )
    args = ap.parse_args()
    commit, tree = source_files(args.repo, args.rev)
    (pack if args.action == "build" else verify)(args, commit, tree)


if __name__ == "__main__":
    try:
        main()
    except (ValueError, OSError, KeyError, tarfile.TarError, subprocess.CalledProcessError) as exc:
        print("Trial bundle failed:", str(exc), file=sys.stderr)
        sys.exit(1)
