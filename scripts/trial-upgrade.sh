# Sourced by Prepare-Upgrade.command in a freshly extracted trial. All reads
# and the dump are pinned to the original PostgreSQL container. Only the
# newly created database may be the destination of pg_restore and migrate.
trial_pg() {
    docker exec -i "$postgres_id" sh -ec '
        exec psql -XqAt -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "${1:-$POSTGRES_DB}"
    ' sh "$@" 2>/dev/null
}

trial_counts() {
    trial_pg "$@" <<'SQL'
SELECT (SELECT count(*) FROM milo_migrations.__drizzle_migrations),
       (SELECT count(*) FROM milo.mandate_findings),
       (SELECT count(*) FROM milo.investment_mandates),
       (SELECT count(*) FROM milo.ledger_accounts);
SQL
}

trial_check_idle() {
    active=$(trial_pg <<'SQL'
SELECT to_regclass('milo.history_syncs') IS NOT NULL AS has_queue \gset
\if :has_queue
SELECT count(*) FROM milo.history_syncs WHERE status IN ('waiting','running');
\else
SELECT 0;
\endif
SQL
    ) || trial_fail '无法核对原库的月报同步进度，请保留旧版并检查数据库。'
    [ "$active" = 0 ] || trial_fail '仍有月报任务，请先在原版等待完成或确认停止同步。'
}

trial_find_postgres() {
    postgres_id=$(trial_compose ps -q postgres) ||
        trial_fail '无法读取原项目，请检查新目录中的配置。'
    printf '%s\n' "$postgres_id" | grep -Eq '^[0-9a-f]{12,64}$' ||
        trial_fail "未找到运行中的 $project 数据库，请先按升级指南从原目录启动 PostgreSQL。"
    volume=$(docker inspect --format '{{range .Mounts}}{{if eq .Destination "/var/lib/postgresql/data"}}{{.Name}}{{end}}{{end}}' "$postgres_id")
    [ "$volume" = "${project}_postgres_data" ] ||
        trial_fail '数据库卷与试用项目名不一致，已停止。'
    identity=$(docker exec "$postgres_id" sh -ec 'printf "%s\n%s" "$POSTGRES_DB" "$POSTGRES_USER"')
    database=$(trial_setting POSTGRES_DB)
    dbuser=$(trial_setting POSTGRES_USER)
    [ "$identity" = "$(printf '%s\n%s' "${database:-milo}" "${dbuser:-milo}")" ] ||
        trial_fail '原库或用户与新目录配置不一致，请先核对 .env 和终端变量。'
    unset identity database dbuser configuration
    trial_check_idle
    counts=$(trial_counts) || trial_fail '无法核对原库的迁移记录，已停止。'
    printf '%s\n' "$counts" | grep -Eq '^[0-9]+[|][0-9]+[|][0-9]+[|][0-9]+$' ||
        trial_fail '原库记录不完整，已停止。'
    set -- packages/db/drizzle/[0-9][0-9][0-9][0-9]_*.sql
    target_count=$#
    [ -f "$1" ] && [ "${counts%%|*}" -le "$target_count" ] ||
        trial_fail '原库比此包更新或迁移文件缺失，已停止。'
}

trial_migrate_copy() {
    docker exec "$postgres_id" sh -ec '
        exec pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc
    ' > "$backup/milo.dump.part" 2>/dev/null &&
        [ -s "$backup/milo.dump.part" ] &&
        mv "$backup/milo.dump.part" "$backup/milo.dump" ||
        trial_fail '备份未完成，请检查空间和数据库。不要使用残缺文件。'
    docker exec -i "$postgres_id" sh -ec '
        [ "$1" != "$POSTGRES_DB" ]
        createdb -U "$POSTGRES_USER" -T template0 "$1"
        exec pg_restore -U "$POSTGRES_USER" --single-transaction --no-owner --no-privileges -d "$1"
    ' sh "$copy" < "$backup/milo.dump" 2>/dev/null ||
        trial_fail '创建或恢复副本失败。请保留原库和备份，勿切换。'
    restored=$(trial_counts "$copy") || trial_fail '无法读取新副本，请勿切换。'
    [ "$restored" = "$original" ] || trial_fail '还原后的副本计数与原库不符，请勿切换。'
    [ "$(trial_compose ps -q postgres)" = "$postgres_id" ] ||
        trial_fail '原数据库容器发生变化，请勿切换。'
    trial_compose run --rm --no-deps --pull never -T -e "PGDATABASE=$copy" migrate ||
        trial_fail '副本迁移失败。请保留备份，回到原目录启动旧版。'
    upgraded=$(trial_counts "$copy") && source_after=$(trial_counts) ||
        trial_fail '无法重新核对原库和副本，请勿切换。'
    [ "$source_after" = "$original" ] &&
        [ "$upgraded" = "$target_count|${original#*|}" ] ||
        trial_fail '迁移后原库或副本计数异常，请勿切换。'
}

trial_prepare_upgrade() {
    [ "$#" -eq 0 ] || trial_fail '请直接运行 ./Prepare-Upgrade.command，再按提示确认原项目名。'
    trial_local_engine
    trial_require_bundle
    trial_check_files
    [ ! -e .milo ] || trial_fail '请在新解压的目录中准备升级，保留原目录和已有标记。'
    trial_project
    trial_find_postgres
    printf '准备升级项目 %s。请先核对项目名，等待全部导入和回答结束。\n' "$project"
    printf '确认后将暂停该项目的 Web 和 Agent，在主目录备份整库并迁移一个副本。不会自动切换。\n'
    printf '输入完整原项目名以继续，直接回车取消：'
    IFS= read -r confirmation && [ "$confirmation" = "$project" ] ||
        trial_fail '项目名未确认，已取消。'
    [ "$(trial_compose ps -q postgres)" = "$postgres_id" ] ||
        trial_fail '等待期间数据库已变化，已停止。'
    mkdir .milo || trial_fail '目录已有升级记录，请检查是否重复操作。'
    backup=$(mktemp -d "$HOME/milo-backup.XXXXXXXX")
    copy="milo_restore_$(date +%Y%m%d%H%M%S)_$$"
    printf '备份目录 %s\n恢复目标 %s\n' "$backup" "$copy"
    docker load --input images.tar || trial_fail '加载镜像失败，请核对下载文件。'
    trial_check_idle
    printf '正在暂停原服务。如需恢复旧版，请在原目录使用原配置运行 Start-Milo.command。\n'
    trial_compose stop web agent-service || trial_fail '未能暂停原服务，请在原目录核对。'
    trial_check_idle
    original=$(trial_counts) || trial_fail '无法重新读取原库，请在原目录检查。'
    trial_migrate_copy
    (set -C; printf '%s\n%s\n' "$project" "$copy" > .milo/trial-copy)
    printf '核对通过（迁移 | 披露 | 委托 | 账户）\n原库 %s\n副本 %s\n' "$original" "$upgraded"
    printf '请妥善保存备份。按 docs/BACKUP-RESTORE.zh-CN.md 先停止旧版，再在新目录的 .env 设置\n'
    printf 'POSTGRES_DB=%s\n' "$copy"
    printf '核对后在新目录运行 ./Start-Milo.command --use-existing。\n'
}
