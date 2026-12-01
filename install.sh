#!/bin/sh
# Portable entry point; installation logic lives in scripts/install.mjs.
set -u
script_dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd) || exit 1
help=0
host_arg=${PAYGO_HOST:-}
prev_is_host=0
for arg do
    if [ "$prev_is_host" -eq 1 ]; then
        host_arg=$arg
        prev_is_host=0
    fi
    case "$arg" in
        --help|-h) help=1 ;;
        --host) prev_is_host=1 ;;
    esac
done
node_bin=
electron_node=0
if command -v node >/dev/null 2>&1 &&
    node -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 20 ? 0 : 1)' </dev/null >/dev/null 2>&1; then
    node_bin=node
else
    for cand in \
        ${host_arg:+"$host_arg/Contents/MacOS/Luker"} \
        ${host_arg:+"$host_arg/../../MacOS/Luker"} \
        ${host_arg:+"$host_arg/luker-desktop"} \
        ${host_arg:+"$host_arg/Luker"} \
        ${host_arg:+"$host_arg/../../luker-desktop"} \
        ${host_arg:+"$host_arg/../../Luker"} \
        "${HOME:-}/Applications/Luker.app/Contents/MacOS/Luker" \
        "/Applications/Luker.app/Contents/MacOS/Luker" \
        "/opt/Luker/luker-desktop" \
        "/opt/Luker/Luker" \
        "/opt/luker-desktop/luker-desktop" \
        "/usr/lib/luker-desktop/luker-desktop"; do
        [ -n "$cand" ] && [ -x "$cand" ] || continue
        if ELECTRON_RUN_AS_NODE=1 "$cand" -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 20 ? 0 : 1)' </dev/null >/dev/null 2>&1; then
            node_bin=$cand
            electron_node=1
            break
        fi
    done
fi
if [ -z "$node_bin" ]; then
    if [ "$help" -eq 1 ]; then
        cat <<'EOF'
Usage: sh install.sh --host PATH [options]
Requires an existing host environment and Node.js 20 or newer.
Options: --host PATH, --branch NAME, --local-source PATH, --config PATH,
         --data-root PATH, --plugins-path PATH, --extensions-path PATH,
         --update, --replace-modified, --dry-run, --help
EOF
        exit 0
    fi
    printf '%s\n' 'Node.js 20 or newer is required; use the existing host environment.' >&2
    exit 1
fi
if [ "$electron_node" -eq 1 ]; then
    ELECTRON_RUN_AS_NODE=1 exec "$node_bin" "$script_dir/scripts/install.mjs" "$@"
fi
exec "$node_bin" "$script_dir/scripts/install.mjs" "$@"
