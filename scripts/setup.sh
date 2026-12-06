#!/usr/bin/env bash
set -euo pipefail
trap 'echo "❌ EchoLearning setup failed at line $LINENO (command: $BASH_COMMAND)." >&2' ERR

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"

usage() {
  cat <<'EOF'
EchoLearning Automated Environment Setup

Usage:
  ./setup.sh [OPTIONS]
  ./scripts/setup.sh [OPTIONS]

Options:
  -h, --help                    Show this help message and exit
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    -h|--help)
      usage
      exit 0
      ;;
    --non-interactive|--default)
      # Accepted for backward compatibility with older automation invocations
      shift
      ;;
    *)
      echo "Error: Unknown option '$1'. Run with --help for usage." >&2
      exit 1
      ;;
  esac
done

echo "================================================================================"
echo "  EchoLearning — Automated Environment Setup"
echo "  Google ADK 2.x + Gemini Cloud Architecture"
echo "================================================================================"

ARCH="$(uname -m)"
echo "✓ System Architecture: $ARCH"

echo "Checking required system dependencies..."

if ! command -v ffmpeg >/dev/null 2>&1; then
  if command -v brew >/dev/null 2>&1; then
    echo "Installing ffmpeg via brew..."
    brew install ffmpeg
  else
    echo "⚠️  ffmpeg not found. Please install ffmpeg for audio format conversion." >&2
  fi
else
  echo "✓ ffmpeg is installed"
fi

if ! command -v python3 >/dev/null 2>&1; then
  if command -v brew >/dev/null 2>&1; then
    echo "Installing python3 via brew..."
    brew install python@3.12
  else
    echo "❌ Python 3.11+ is required." >&2
    exit 1
  fi
else
  PY_VER="$(python3 -c 'import sys; print(f"{sys.version_info.major}.{sys.version_info.minor}")')"
  echo "✓ Python $PY_VER is installed"
fi

if ! command -v node >/dev/null 2>&1; then
  if command -v brew >/dev/null 2>&1; then
    echo "Installing node via brew..."
    brew install node
  else
    echo "❌ Node.js >= 20.19.0 is required." >&2
    exit 1
  fi
else
  NODE_VER="$(node -v)"
  echo "✓ Node $NODE_VER is installed"
fi

if ! node -e '
  const [maj, min] = process.versions.node.split(".").map(Number);
  if (maj < 20 || (maj === 20 && min < 19)) process.exit(1);
'; then
  echo "❌ Node.js $(node -v) is too old. Vite requires Node >= 20.19.0." >&2
  exit 1
fi

# Setup Python Virtual Environment
VENV_DIR="$PROJECT_ROOT/adk_backend/.venv"
echo ""
echo "Configuring Python virtual environment at $VENV_DIR..."
if [[ ! -x "$VENV_DIR/bin/python" || "$(cat "$VENV_DIR/.echo-location" 2>/dev/null || true)" != "$PROJECT_ROOT" ]]; then
  rm -rf "$VENV_DIR"
  python3 -m venv "$VENV_DIR"
  echo "✓ Virtual environment created."
fi

echo "Updating pip and installing certifi Root CA certificates..."
"$VENV_DIR/bin/python" -m pip install --upgrade pip setuptools wheel certifi

echo "Installing backend requirements..."
"$VENV_DIR/bin/python" -m pip install -r "$PROJECT_ROOT/adk_backend/requirements.txt"
printf '%s\n' "$PROJECT_ROOT" > "$VENV_DIR/.echo-location"
echo "✓ Python backend dependencies installed."

# Setup Frontend Dependencies
echo ""
echo "Installing Node.js frontend dependencies..."
cd "$PROJECT_ROOT"
npm ci
npm run build
echo "✓ Frontend packages installed."

chmod +x "$PROJECT_ROOT/scripts/"*.sh

# Setup runtime & durable data directories
mkdir -p "$PROJECT_ROOT/.pids" "$PROJECT_ROOT/logs" "$PROJECT_ROOT/data/audio"

if [[ ! -f "$PROJECT_ROOT/.env" ]]; then
  cp "$PROJECT_ROOT/.env.example" "$PROJECT_ROOT/.env"
  echo "✓ Created .env from .env.example — please add your GEMINI_API_KEY before launching."
fi

echo ""
echo "================================================================================"
echo "🎉 Setup Complete!"
echo ""
echo "1. Add your free Google AI Studio key to .env:"
echo "     GEMINI_API_KEY=your_api_key_here"
echo "   (Get a free key at https://aistudio.google.com/apikey)"
echo ""
echo "2. Launch EchoLearning:"
echo "     ./scripts/start_all.sh"
echo "================================================================================"
