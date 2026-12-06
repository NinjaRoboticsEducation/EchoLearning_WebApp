#!/usr/bin/env bash
set -euo pipefail
trap 'echo "❌ EchoLearning installation failed at line $LINENO (command: $BASH_COMMAND)." >&2' ERR

repo="${ECHO_REPO_URL:-https://github.com/NinjaRoboticsEducation/EchoLearning.git}"
BRANCH_NAME="${ECHO_REPO_BRANCH:-}"
SETUP_ARGS=()
DEST_ARG=""

usage() {
  cat <<'EOF'
EchoLearning Automated Installer

Usage:
  ./scripts/install.sh [OPTIONS] [DESTINATION]
  curl -fsSL https://raw.githubusercontent.com/NinjaRoboticsEducation/EchoLearning/HEAD/scripts/install.sh | bash -s -- [OPTIONS] [DESTINATION]

Options:
  --branch <branch>             Git branch to clone (or set ECHO_REPO_BRANCH)
  --non-interactive, --default  Run setup non-interactively
  -h, --help                    Show this help message and exit

Arguments:
  DESTINATION                   Target directory (default: ./EchoLearning, or current directory if already inside EchoLearning)
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    -h|--help)
      usage
      exit 0
      ;;
    --branch)
      if [[ $# -lt 2 || -z "${2:-}" ]]; then
        echo "❌ Error: --branch requires a branch name." >&2
        exit 1
      fi
      BRANCH_NAME="$2"
      shift 2
      ;;
    --non-interactive|--default)
      SETUP_ARGS+=("--non-interactive")
      shift
      ;;
    -*)
      echo "❌ Error: Unknown option '$1'. Run with --help for usage." >&2
      exit 1
      ;;
    *)
      if [[ -z "$DEST_ARG" ]]; then
        DEST_ARG="$1"
        shift
      else
        echo "❌ Error: Unexpected positional argument '$1'." >&2
        exit 1
      fi
      ;;
  esac
done

if ! pwd -P >/dev/null 2>&1; then
  if [[ -n "$DEST_ARG" && "$DEST_ARG" == /* ]]; then
    cd "$HOME"
  else
    echo "❌ Your current terminal directory no longer exists." >&2
    echo "   Please run 'cd ..' (or 'cd ~') first, then re-run the installer." >&2
    exit 1
  fi
fi

if [[ -n "$DEST_ARG" ]]; then
  destination="$DEST_ARG"
elif [[ -d "$PWD/adk_backend" && -f "$PWD/scripts/setup.sh" ]]; then
  destination="$PWD"
else
  destination="$PWD/EchoLearning"
fi

parent_raw="$(dirname "$destination")"
mkdir -p "$parent_raw"
parent="$(cd "$parent_raw" && pwd -P)"
destination="$parent/$(basename "$destination")"

echo "================================================================================"
echo "  EchoLearning — Automated Installer (Gemini Cloud Edition)"
echo "  Repository : $repo${BRANCH_NAME:+ (branch: $BRANCH_NAME)}"
echo "  Destination: $destination"
echo "================================================================================"

if ! command -v git >/dev/null 2>&1; then
  echo "❌ 'git' is required but not installed." >&2
  exit 1
fi

BRANCH_ARGS=()
if [[ -n "$BRANCH_NAME" ]]; then
  BRANCH_ARGS=("--branch" "$BRANCH_NAME")
fi

if [[ -f "$destination/scripts/setup.sh" ]]; then
  echo "✓ Found existing EchoLearning directory at $destination — continuing with setup..."
elif [[ -e "$destination" || -L "$destination" ]]; then
  if [[ -d "$destination" && ! -L "$destination" && -z "$(ls -A "$destination" 2>/dev/null || true)" ]]; then
    echo "Cloning EchoLearning into empty directory $destination..."
    git clone --depth 1 ${BRANCH_ARGS[@]+"${BRANCH_ARGS[@]}"} "$repo" "$destination"
  else
    echo "❌ Destination already exists and is not an EchoLearning repository: $destination" >&2
    exit 1
  fi
else
  echo "Cloning EchoLearning into $destination..."
  git clone --depth 1 ${BRANCH_ARGS[@]+"${BRANCH_ARGS[@]}"} "$repo" "$destination"
fi

cd "$destination"
"$destination/scripts/setup.sh" ${SETUP_ARGS[@]+"${SETUP_ARGS[@]}"}

git -C "$destination" rev-parse HEAD > "$destination/.installed-commit" 2>/dev/null || true

echo ""
echo "================================================================================"
echo "🎉 EchoLearning Installation Complete!"
echo "  Location: $destination"
echo "  1. Add GEMINI_API_KEY to \"$destination/.env\""
echo "  2. Launch: cd \"$destination\" && ./scripts/start_all.sh"
echo "================================================================================"
