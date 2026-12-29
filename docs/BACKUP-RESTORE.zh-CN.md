# Milo 数据库备份与升级

更新前保留旧版代码或安装包、Compose 项目名、配置和整库备份。先在副本试迁移，原库留作回退。新版本写入的持仓财报卡片会让 `abd40aa` 的前端无法读取整页会话。升级后刷新所有已打开的页面，回退时要同时使用旧版程序和升级前的数据。

支持[按区间补齐月报](DEVELOPMENT.zh-CN.md#按区间补齐月报)的版本会将进度写入整库。备份前先确认任务已完成，或在页面点「停止同步」并确认，重新读取进度。关闭页面或仅停服务不会撤销任务。如果恢复了仍有任务的备份，Web 和 Agent 启动后可能继续用主机授权读取剩余月份。演练时请使用独立项目，避免复制实际授权。

## 哪些内容需要保留

- **整库**包含持仓、月报、个人记忆、委托、判断、对话、迁移记录和 Mastra 运行数据。不要只导出 `milo` 业务 schema。备份含个人数据，放在仓库外的加密存储中。
- **本机配置与授权**单独保管。数据库备份不包含 `.env`、模型密钥和账本授权。停稳 Web 与 Agent 后再复制下列目录，保留所有者及权限。也可以在新环境重新设置模型并重新授权。不要把这些文件放进试用包。

| 内容 | Compose 卷和容器内路径 | 原生默认路径 |
| --- | --- | --- |
| 账本授权及 SQLite 配套文件 | `ledger_auth`，Web 的 `/home/node/ledger-auth` | `~/.milo/ledger-auth`，可用 `MILO_LEDGER_AUTH_DIR` 修改 |
| 模型设置及明文密钥 | `model_settings`，Agent 的 `/home/node/model` | `~/.milo/model`，可用 `MILO_MODEL_DIR` 修改 |

## 源码版 Compose 演练

适用于 [compose.yaml](../compose.yaml) 的 PostgreSQL 17 单用户部署。先确认当前项目和 `postgres` 容器属于需要备份的安装，容器的 `POSTGRES_DB` 就是应用现用库。试用包请跳到[试用包升级](#apple-silicon-试用包升级)。仅恢复自己信任的备份。

在新版源码根目录、原 Compose 项目和原配置下执行。保持原 PostgreSQL 运行，等待导入、检查和回答结束。以下命令会停止 Web 与 Agent，导出整库，创建新库并只迁移副本。记下开头输出的备份目录和恢复目标。任何一步失败都先保留原库，排查后另建空库重试。

```sh
(
  set -eu
  umask 077
  dir=$(mktemp -d "$HOME/milo-backup.XXXXXXXX")
  copy="milo_restore_$(date +%Y%m%d%H%M%S)_$$"
  printf '备份目录 %s\n恢复目标 %s\n' "$dir" "$copy"
  docker compose stop web agent-service
  docker compose exec -T postgres sh -ec \
    'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc' > "$dir/milo.dump"
  docker compose exec -T postgres sh -ec \
    'psql -X -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "
      SELECT current_database(), count(*) FROM milo_migrations.__drizzle_migrations;
      SELECT count(*) FROM milo.mandate_findings;
      SELECT count(*) FROM milo.investment_mandates;"'
  docker compose exec -T postgres sh -ec \
    'createdb -U "$POSTGRES_USER" -T template0 "$1" &&
     pg_restore -U "$POSTGRES_USER" --single-transaction --no-owner --no-privileges -d "$1"' \
    sh "$copy" < "$dir/milo.dump"
  docker compose build migrate
  docker compose run --rm --no-deps -T -e PGDATABASE="$copy" migrate
  docker compose exec -T postgres sh -ec \
    'psql -X -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$1" -c "
      SELECT current_database(), count(*) FROM milo_migrations.__drizzle_migrations;
      SELECT count(*) FROM milo.mandate_findings;
      SELECT count(*) FROM milo.investment_mandates;"' sh "$copy"
)
```

核对两次查询的库名、迁移数、披露数和委托数。升级 `0019` 到 `0020` 时迁移记录从 20 条变为 21 条，原有业务行数应不变。迁移命令只运行一次性服务，避免副本自动处理真实委托或定期计划。仅演练时，用原版本和原配置重新启动原服务。

## Apple Silicon 试用包升级

1. 将新包解压到单独目录，保留旧目录。把旧包的 `.env` 复制到新目录，旧包没有该文件时可跳过。核对原项目名、端口和数据库配置。自定义密码须沿用，旧版使用缺省密码的卷不必另设新密码。不要用 `source` 加载配置。终端中已导出的变量会覆盖 `.env`。
2. 保持原 PostgreSQL 运行，等待导入、检查和回答结束。自定义项目请在新包 `.env` 保留 `MILO_TRIAL_PROJECT`，将下方的 `project=milo-trial` 改为原项目名。如旧包已停止，在**旧包目录**先用 `docker volume inspect milo-trial_postgres_data` 确认原卷存在。如果镜像已清理，先执行 `docker load --input images.tar` 恢复旧包镜像。再用 `docker compose -p milo-trial -f compose.yaml -f compose.override.yaml up --no-build --pull never -d --wait postgres` 只启动数据库。检查卷和启动数据库时也要替换项目名。
3. 在**新包目录**执行以下命令。先停止原 Web 与 Agent，备份原库，再在原卷中创建空库。只用新包镜像迁移副本。记下备份目录和副本名，任何一步失败都不要启动新版。

```sh
(
  set -eu
  umask 077
  project=milo-trial
  if [ -L .milo ] || [ -e .milo/trial-project ] || [ -e .milo/trial-copy ]; then
    echo '请在全新解压的新包目录执行升级。' >&2
    exit 1
  fi
  trial_compose() {
    docker compose -p "$project" -f compose.yaml -f compose.override.yaml "$@"
  }
  config=$(trial_compose config --environment 2>/dev/null) || {
    echo '无法读取配置，请检查 .env 语法和 Docker Compose 版本。' >&2
    exit 1
  }
  configured=$(printf '%s\n' "$config" | sed -n 's/^MILO_TRIAL_PROJECT=//p')
  unset config
  if [ "${configured:-milo-trial}" != "$project" ]; then
    echo '项目名与新包配置不一致，已停止。' >&2
    exit 1
  fi
  docker volume inspect "${project}_postgres_data" >/dev/null
  dir=$(mktemp -d "$HOME/milo-backup.XXXXXXXX")
  copy="milo_restore_$(date +%Y%m%d%H%M%S)_$$"
  printf '项目 %s\n备份目录 %s\n恢复目标 %s\n' "$project" "$dir" "$copy"
  trial_compose stop web agent-service
  trial_compose exec -T postgres sh -ec \
    'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc' > "$dir/milo.dump"
  trial_compose exec -T postgres sh -ec \
    'createdb -U "$POSTGRES_USER" -T template0 "$1" &&
     pg_restore -U "$POSTGRES_USER" --single-transaction --no-owner --no-privileges -d "$1"' \
    sh "$copy" < "$dir/milo.dump"
  docker load --input images.tar
  trial_compose run --rm --no-deps --pull never -T -e PGDATABASE="$copy" migrate
  trial_compose exec -T postgres sh -ec '
    for db in "$POSTGRES_DB" "$1"; do
      psql -X -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$db" -c "
        SELECT current_database(), count(*) AS migrations FROM milo_migrations.__drizzle_migrations;
        SELECT count(*) AS filings FROM milo.mandate_findings;
        SELECT count(*) AS mandates FROM milo.investment_mandates;"
    done' sh "$copy"
  mkdir -p .milo
  (set -C; printf '%s\n%s\n' "$project" "$copy" > .milo/trial-copy)
)
```

核对原库和副本的库名、迁移数、披露数和委托数。`v0.1.0` 只迁移到 `0007`，当时还没有会话表。仅演练时，回到旧包目录用原配置运行 `./Start-Milo.command`。

**切换到副本**时，按以下顺序交接同名项目。

1. 在**旧包目录**执行 `docker compose -p milo-trial -f compose.yaml -f compose.override.yaml down`，自定义项目换成原项目名。不要加 `-v`。旧目录的容器仍在运行时，新包会拒绝接管。
2. 在**新包目录**的 `.env` 中将 `POSTGRES_DB` 设为刚核对过的副本名，保留原项目名、数据库用户和原有密码配置。`v0.1.0` 默认没有 `.env`，此时可用 `(umask 077 && touch .env)` 新建文件后再填写。检查终端中没有覆盖这些设置的同名变量。
3. 执行 `./Start-Milo.command --use-existing` 接管已有卷。脚本将实际项目和库名与上一步生成的 `.milo/trial-copy` 核对。若提示不一致，检查 `.env` 和终端变量，保留原标记。以后在同一目录直接双击启动即可。刷新页面并核对持仓、委托和原有判断。相同项目仍共用账本授权和模型设置卷。

**切回旧包**时，先保存升级后新增的数据，在新包目录执行 `./Stop-Milo.command`，再回到旧包目录用原配置运行 `./Start-Milo.command`。停止不会删除数据卷，副本中的新记录也不会自动写回原库。

## 源码版切换和回退

1. 确认副本可用后，保留原库和原配置。选择正式切换时，在同一 PostgreSQL 实例上将 Compose 的 `POSTGRES_DB` 改为刚验证过的副本名。使用原生脚本时也要同步修改本地 `DATABASE_URL` 的库名。只改 `PGDATABASE` 无法切换 `pnpm db:migrate` 的目标。
2. 只启动一套 Web 和 Agent。源码版运行 `docker compose up --build -d --wait` 和 `pnpm smoke`。核对最新持仓的导入时间、旧对话、委托和定期复盘。切勿用 `docker compose down -v` 清理原安装。
3. 如果要回退，先停止新版并单独保存切换后产生的数据。恢复旧版程序、原配置和未改动的原库。若只能从备份恢复，用上面的 `createdb` 和 `pg_restore` 步骤恢复到另一个空库，跳过新版迁移，改用与备份匹配的版本。升级后的新增记录不会自动同步到旧库。

原生 PostgreSQL 部署也可以用 PostgreSQL 17 的 `pg_dump -Fc`、`createdb -T template0` 和 `pg_restore --single-transaction --no-owner --no-privileges`。确认连接的是预期实例，先用副本测试。这里的命令假设使用同一个数据库用户，跨主机迁移还需单独准备数据库角色和权限。

[查看隔离验证记录](DEVELOPMENT.zh-CN.md#空库启动备份恢复与升级验收--2026-12-28)
