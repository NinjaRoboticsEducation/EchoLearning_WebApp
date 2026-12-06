#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DEFAULT_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
RAW_PROJECT_ROOT="${ECHO_UNINSTALL_ROOT:-$DEFAULT_ROOT}"

DRY_RUN=false
NON_INTERACTIVE=false
AUTO_YES=false
MODE="" # "all" | "deps-only" | ""
KEEP_DATA=false
REMOVE_APP_DIR=false
BACKUP_DIR=""

usage() {
  cat <<'EOF'
EchoLearning Uninstaller & Disk Cleanup

Usage:
  ./uninstall.sh [OPTIONS]
  ./scripts/uninstall.sh [OPTIONS]

Options:
  -h, --help                 Show this help message and exit
  --dry-run                  Preview every action without stopping services or deleting files
  -y, --yes                  Skip confirmation prompts
  --non-interactive          Run without interactive prompts (requires --all or --deps-only)
  --deps-only                Remove Python .venv, node_modules, dist, logs, .pids, .pytest_cache
                             (preserves data/)
  --all                      Remove dependencies, build caches, and data/
                             (respects --keep-data)
  --keep-data                Preserve data/ (echolearning.sqlite3 and data/audio/)
  --backup-dir <dir>         Archive data/ to <dir>/echolearning-study-backup-<timestamp>.tar.gz
                             before removing data/
  --remove-app-dir           Remove the EchoLearning project directory itself after cleanup
  --project-root <dir>       Target EchoLearning directory (or set ECHO_UNINSTALL_ROOT)
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    -h|--help)
      usage
      exit 0
      ;;
    --dry-run)
      DRY_RUN=true
      shift
      ;;
    -y|--yes)
      AUTO_YES=true
      shift
      ;;
    --non-interactive)
      NON_INTERACTIVE=true
      shift
      ;;
    --deps-only)
      MODE="deps-only"
      shift
      ;;
    --all)
      MODE="all"
      shift
      ;;
    --keep-data)
      KEEP_DATA=true
      shift
      ;;
    --remove-app-dir)
      REMOVE_APP_DIR=true
      shift
      ;;
    --backup-dir)
      if [[ $# -lt 2 || -z "${2:-}" ]]; then
        echo "Error: --backup-dir requires a directory path." >&2
        exit 1
      fi
      BACKUP_DIR="$2"
      shift 2
      ;;
    --project-root)
      if [[ $# -lt 2 || -z "${2:-}" ]]; then
        echo "Error: --project-root requires a directory path." >&2
        exit 1
      fi
      RAW_PROJECT_ROOT="$2"
      shift 2
      ;;
    *)
      echo "Error: Unknown option '$1'. Run with --help for usage." >&2
      exit 1
      ;;
  esac
done

if [[ -z "$RAW_PROJECT_ROOT" || ! -d "$RAW_PROJECT_ROOT" ]]; then
  echo "Error: Target project root does not exist: ${RAW_PROJECT_ROOT:-<empty>}" >&2
  exit 1
fi

PROJECT_ROOT="$(cd "$RAW_PROJECT_ROOT" && pwd -P)"
RESOLVED_HOME=""
if [[ -n "${HOME:-}" && -d "${HOME:-}" ]]; then
  RESOLVED_HOME="$(cd "$HOME" && pwd -P)"
fi

for forbidden in "/" "/System" "/usr" "/bin" "/sbin" "/etc" "/var" "/Applications" "/Volumes"; do
  if [[ "$PROJECT_ROOT" == "$forbidden" ]]; then
    echo "Safety Error: Refusing to operate on protected system path '$PROJECT_ROOT'." >&2
    exit 1
  fi
done

if [[ -n "$RESOLVED_HOME" && "$PROJECT_ROOT" == "$RESOLVED_HOME" ]]; then
  echo "Safety Error: Refusing to operate directly on HOME directory '$PROJECT_ROOT'." >&2
  exit 1
fi

if [[ ! -d "$PROJECT_ROOT/adk_backend" && ! -f "$PROJECT_ROOT/scripts/start.sh" && ! -f "$PROJECT_ROOT/package.json" ]]; then
  echo "Safety Error: '$PROJECT_ROOT' does not look like an EchoLearning directory." >&2
  exit 1
fi

measure_paths_usage() {
  local existing=()
  local p
  for p in "$@"; do
    if [[ -e "$p" ]]; then
      existing+=("$p")
    fi
  done
  if [[ ${#existing[@]} -eq 0 ]]; then
    echo "0B (not present)"
    return 0
  fi
  if [[ ${#existing[@]} -eq 1 ]]; then
    du -sh "${existing[0]}" 2>/dev/null | awk '{print $1}'
  else
    du -shc "${existing[@]}" 2>/dev/null | tail -n 1 | awk '{print $1}'
  fi
}

print_disk_usage_summary() {
  local runtime_usage deps_usage data_usage
  runtime_usage="$(measure_paths_usage "$PROJECT_ROOT/.pids" "$PROJECT_ROOT/logs")"
  deps_usage="$(measure_paths_usage \
    "$PROJECT_ROOT/adk_backend/.venv" \
    "$PROJECT_ROOT/node_modules" \
    "$PROJECT_ROOT/dist" \
    "$PROJECT_ROOT/.pytest_cache")"
  data_usage="$(measure_paths_usage "$PROJECT_ROOT/data")"

  echo ""
  echo "================================================================================"
  echo "  EchoLearning — Disk Usage & Uninstall Summary"
  echo "  Target: $PROJECT_ROOT"
  echo "================================================================================"
  printf "  %-42s %s\n" "Running services & PIDs (.pids/, logs/):" "$runtime_usage"
  printf "  %-42s %s\n" "Python/Node Deps & Build (.venv, dist):" "$deps_usage"
  printf "  %-42s %s\n" "Study Data & Recordings (data/):" "$data_usage"
  echo "================================================================================"
}

REMOVE_DEPS=false
REMOVE_DATA=false

if [[ -n "$MODE" ]]; then
  if [[ "$MODE" == "deps-only" ]]; then
    REMOVE_DEPS=true
  elif [[ "$MODE" == "all" ]]; then
    REMOVE_DEPS=true
    [[ "$KEEP_DATA" == false ]] && REMOVE_DATA=true
  fi
else
  if [[ "$NON_INTERACTIVE" == true || "$AUTO_YES" == true ]]; then
    echo "Error: Non-interactive mode requires either --all or --deps-only." >&2
    exit 1
  fi

  print_disk_usage_summary
  echo ""
  echo "Select an uninstall option:"
  echo "  [1] Clean Dependencies & Build Caches (Keep Study Data in data/)"
  echo "  [2] Full Application Reset (Remove Dependencies & Study Data)"
  echo "  [3] Complete Uninstall (Remove Everything + Optional App Folder)"
  echo "  [4] Cancel"
  echo ""
  read -r -p "Enter choice [1-4]: " menu_choice

  case "$menu_choice" in
    1)
      REMOVE_DEPS=true
      REMOVE_DATA=false
      ;;
    2)
      REMOVE_DEPS=true
      [[ "$KEEP_DATA" == false ]] && REMOVE_DATA=true
      ;;
    3)
      REMOVE_DEPS=true
      [[ "$KEEP_DATA" == false ]] && REMOVE_DATA=true
      if [[ "$REMOVE_APP_DIR" == false ]]; then
        read -r -p "Also delete the entire EchoLearning folder ($PROJECT_ROOT)? [y/N]: " ans_app
        if [[ "$ans_app" =~ ^[Yy]$ ]]; then
          REMOVE_APP_DIR=true
        fi
      fi
      ;;
    4|"")
      echo "Uninstall cancelled."
      exit 0
      ;;
    *)
      echo "Invalid selection '$menu_choice'. Uninstall cancelled." >&2
      exit 1
      ;;
  esac
fi

if [[ -n "$MODE" ]]; then
  print_disk_usage_summary
fi

echo ""
if [[ "$DRY_RUN" == true ]]; then
  echo "[DRY-RUN] Previewing uninstall actions (no files or services will be modified):"
else
  echo "Planned actions:"
fi
echo "  • Stop running EchoLearning services (.pids/ & scripts/stop.sh)"
echo "  • Remove dependencies & caches (.venv, node_modules, dist, logs, .pids, .pytest_cache): $REMOVE_DEPS"
echo "  • Remove study data (data/): $REMOVE_DATA"
if [[ -n "$BACKUP_DIR" && "$REMOVE_DATA" == true ]]; then
  echo "  • Back up data/ before removal into: $BACKUP_DIR"
fi
echo "  • Remove EchoLearning directory ($PROJECT_ROOT): $REMOVE_APP_DIR"

if [[ "$DRY_RUN" == false && "$AUTO_YES" == false && "$NON_INTERACTIVE" == false ]]; then
  echo ""
  read -r -p "Proceed with these actions? [y/N]: " confirm
  if [[ ! "$confirm" =~ ^[Yy]$ ]]; then
    echo "Uninstall cancelled."
    exit 0
  fi
fi

stop_running_services() {
  local owner_file="$PROJECT_ROOT/.pids/launcher.lock/owner"
  if [[ "$DRY_RUN" == true ]]; then
    if [[ -x "$PROJECT_ROOT/scripts/stop.sh" && -f "$owner_file" ]]; then
      echo "[DRY-RUN] Would run: $PROJECT_ROOT/scripts/stop.sh"
    fi
    return 0
  fi
  if [[ -x "$PROJECT_ROOT/scripts/stop.sh" && -f "$owner_file" ]]; then
    "$PROJECT_ROOT/scripts/stop.sh" || true
  fi
  rm -rf "$PROJECT_ROOT/.pids/launcher.lock"
}

stop_running_services

if [[ "$REMOVE_DATA" == true && -n "$BACKUP_DIR" ]]; then
  if [[ -d "$PROJECT_ROOT/data" && -n "$(ls -A "$PROJECT_ROOT/data" 2>/dev/null || true)" ]]; then
    timestamp="$(date +%Y%m%d-%H%M%S)"
    archive_path="$BACKUP_DIR/echolearning-study-backup-${timestamp}.tar.gz"
    if [[ "$DRY_RUN" == true ]]; then
      echo "[DRY-RUN] Would archive $PROJECT_ROOT/data to $archive_path"
    else
      mkdir -p "$BACKUP_DIR"
      tar -czf "$archive_path" -C "$PROJECT_ROOT" data
      echo "✓ Backup saved: $archive_path"
    fi
  fi
fi

remove_target() {
  local target="$1"
  if [[ ! -e "$target" && ! -L "$target" ]]; then
    return 0
  fi
  if [[ "$DRY_RUN" == true ]]; then
    echo "[DRY-RUN] Would remove: $target"
  else
    echo "Removing: $target"
    rm -rf "$target"
  fi
}

if [[ "$REMOVE_DEPS" == true ]]; then
  remove_target "$PROJECT_ROOT/.pids"
  remove_target "$PROJECT_ROOT/logs"
  remove_target "$PROJECT_ROOT/adk_backend/.venv"
  remove_target "$PROJECT_ROOT/node_modules"
  remove_target "$PROJECT_ROOT/dist"
  remove_target "$PROJECT_ROOT/.pytest_cache"
fi

if [[ "$REMOVE_DATA" == true ]]; then
  remove_target "$PROJECT_ROOT/data"
fi

if [[ "$REMOVE_APP_DIR" == true ]]; then
  if [[ "$DRY_RUN" == true ]]; then
    echo "[DRY-RUN] Would remove EchoLearning directory: $PROJECT_ROOT"
  else
    parent_dir="$(dirname "$PROJECT_ROOT")"
    cd "$parent_dir"
    rm -rf "$PROJECT_ROOT"
  fi
fi

echo ""
if [[ "$DRY_RUN" == true ]]; then
  echo "✓ Dry-run complete. No files were modified."
else
  echo "✓ EchoLearning uninstall/cleanup complete."
fi
