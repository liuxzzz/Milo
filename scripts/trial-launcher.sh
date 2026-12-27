# Sourced by the two .command files in an extracted Apple Silicon trial.
trial_fail() {
    printf '%s\n' "$1" >&2
    exit 1
}

trial_compose() {
    docker compose -p "$project" -f compose.yaml -f compose.override.yaml "$@"
}

# Compose parse errors can echo a whole line from .env, including a secret.
trial_read_config() {
    configuration=$(trial_compose config --environment 2>/dev/null) ||
        trial_fail '无法读取配置，请检查 .env 语法和 Docker Compose 版本。'
}

# Parse .env with Compose. Never evaluate shell code from an operator's file.
trial_project() {
    project=milo-trial
    trial_read_config
    project=$(printf '%s\n' "$configuration" | sed -n 's/^MILO_TRIAL_PROJECT=//p')
    project=${project:-milo-trial}
    case "$project" in
        *[!a-z0-9_-]*|milo-trial-) valid=no ;;
        milo-trial|milo-trial-?*) valid=yes ;;
        *) valid=no ;;
    esac
    [ "$valid" = yes ] || trial_fail 'MILO_TRIAL_PROJECT 应为 milo-trial 或 milo-trial- 加小写字母、数字、连字符或下划线。'
}

trial_check_directory() {
    command -v docker >/dev/null || trial_fail '请先安装并启动 Docker Desktop。'
    [ ! -L .env ] && [ ! -L .milo ] && [ ! -L .milo/trial-project ] && [ ! -L .milo/trial-copy ] &&
        { [ ! -e .env ] || [ -f .env ]; } ||
        trial_fail '请使用解压目录中的普通配置文件，不能使用符号链接。'
    trial_project
    marker=.milo/trial-project
    if [ -f "$marker" ] && [ "$(head -n 1 "$marker")" != "$project" ]; then
        trial_fail '项目名与本目录上次启动的项目不一致。请恢复原配置，另一个项目请解压到新目录。'
    fi
    dirs=$(docker ps -a --filter "label=com.docker.compose.project=$project" \
        --format '{{.Label "com.docker.compose.project.working_dir"}}') ||
        trial_fail '无法连接 Docker，请先启动 Docker Desktop。'
    while IFS= read -r dir; do
        [ -z "$dir" ] && continue
        [ "$dir" = "$PWD" ] || [ "$dir" = "$(pwd -P)" ] ||
            trial_fail "项目 $project 正由其他目录管理。请在原目录停止，或使用不同的试用项目名和端口。"
    done <<EOF
$dirs
EOF
}

# Bind an upgrade to the copy created by the backup procedure. Without this
# check, a missing POSTGRES_DB would run the new migrations on the original.
trial_check_copy() {
    if [ -f "$marker" ]; then
        target=$(cat "$marker")
        [ "$target" != "$project" ] || return 0
    elif [ -f .milo/trial-copy ]; then
        target=$(cat .milo/trial-copy)
    else
        trial_fail '请先按 docs/BACKUP-RESTORE.zh-CN.md 备份并迁移副本。'
    fi
    database=$(printf '%s\n' "$configuration" | sed -n 's/^POSTGRES_DB=//p')
    printf '%s\n' "$database" | grep -Eq '^milo_restore_[0-9]{14}_[0-9]+$' &&
        [ "$target" = "$(printf '%s\n%s' "$project" "$database")" ] ||
        trial_fail '项目名或 POSTGRES_DB 与已迁移的副本不一致，请核对 .env 和终端环境变量。'
}

trial_has_setting() {
    printf '%s\n' "$configuration" | grep -Eq "^$1=.*[^[:space:]]"
}

trial_configure() {
    # Adding a password to a previously initialized volume would lock Milo out.
    if [ -f .env ]; then
        chmod 600 .env
    fi
    new_settings=
    if ! trial_has_setting MILO_CHAT_TOKEN; then
        [ "${MILO_CHAT_TOKEN+x}" != x ] || trial_fail '请取消终端导出的空 MILO_CHAT_TOKEN 后重试。'
        token=$(openssl rand -hex 32)
        new_settings="MILO_CHAT_TOKEN=$token"
        unset token
    fi
    if [ -z "$database_volume" ] && ! trial_has_setting POSTGRES_PASSWORD; then
        [ "${POSTGRES_PASSWORD+x}" != x ] || trial_fail '请取消终端导出的空 POSTGRES_PASSWORD 后重试。'
        password=$(openssl rand -hex 24)
        new_settings="${new_settings}${new_settings:+
}POSTGRES_PASSWORD=$password"
        unset password
    fi
    if [ -n "$new_settings" ]; then
        if [ -f .env ]; then
            printf '\n%s\n' "$new_settings" >> .env
        else
            (set -C; printf '%s\n' "$new_settings" > .env)
        fi
        unset new_settings
        trial_read_config
    fi
    trial_has_setting MILO_CHAT_TOKEN || trial_fail '未能设置连接密钥，请检查 .env。'
    port=$(printf '%s\n' "$configuration" | sed -n 's/^PORT=//p')
    port=${port:-3330}
    unset configuration
}

trial_start() {
    [ "$#" -eq 0 ] || { [ "$#" -eq 1 ] && [ "$1" = --use-existing ]; } ||
        trial_fail '用法 ./Start-Milo.command [--use-existing]'
    trial_check_directory
    database_volume=$(docker volume ls -q --filter "name=^${project}_postgres_data$")
    target=$project
    if [ -n "$database_volume" ]; then
        if [ ! -f "$marker" ] && [ "$#" -eq 0 ]; then
            trial_fail "发现已有项目 $project 的数据库。请先按 docs/BACKUP-RESTORE.zh-CN.md 备份和迁移副本，再用 ./Start-Milo.command --use-existing 接管。"
        fi
        if [ -f "$marker" ] && [ ! -f .env ] && ! trial_has_setting POSTGRES_PASSWORD; then
            trial_fail '原 .env 文件缺失，请恢复原来的数据库配置再启动。'
        fi
        trial_check_copy
    elif [ "$#" -ne 0 ] || [ -f "$marker" ] || [ -f .milo/trial-copy ]; then
        trial_fail "找不到项目 $project 的数据库卷，请核对 Docker 和项目名。"
    fi
    trial_configure
    printf '正在启动 %s …\n' "$project"
    docker load --input images.tar
    mkdir -p .milo
    if [ ! -f "$marker" ]; then
        pending=$(mktemp .milo/trial-project.XXXXXXXX)
        printf '%s\n' "$target" > "$pending"
        mv "$pending" "$marker"
    fi
    trial_compose up --no-build --pull never -d --wait
    curl --noproxy '*' -fsS --max-time 25 "http://127.0.0.1:$port/api/model" >/dev/null ||
        trial_fail 'Web 与 Agent 未能正常通信，请检查本机服务与 MILO_CHAT_TOKEN。'
    printf 'Milo 已就绪，请打开 http://localhost:%s\n' "$port"
}

trial_stop() {
    [ "$#" -eq 0 ] || trial_fail '用法 ./Stop-Milo.command'
    trial_check_directory
    [ -f "$marker" ] || trial_fail '本目录没有启动记录，请在原启动目录停止 Milo。'
    trial_compose down
    printf '%s 已停止，本机数据已保留。\n' "$project"
}
