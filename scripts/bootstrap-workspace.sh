#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"

CONFIG_PATH=""
BASE_URL_OVERRIDE=""
TARGET_DIR_OVERRIDE=""
BRANCH=""

usage() {
  cat <<EOF
Usage: $(basename "$0") [options]

Options:
  --config <path>       Path to repos JSON config (default: ./repos.local.json if present, else ./repos.example.json)
  --base-url <url>      Override baseUrl from config
  --target-dir <dir>    Override targetDir from config (default: repo)
  --branch <name>       Optional branch to clone/checkout
  -h, --help            Show this help message
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --config)
      CONFIG_PATH="$2"
      shift 2
      ;;
    --base-url)
      BASE_URL_OVERRIDE="$2"
      shift 2
      ;;
    --target-dir)
      TARGET_DIR_OVERRIDE="$2"
      shift 2
      ;;
    --branch)
      BRANCH="$2"
      shift 2
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "ERROR: Unknown option: $1" >&2
      usage
      exit 1
      ;;
  esac
done

if [[ -z "$CONFIG_PATH" ]]; then
  if [[ -f "${ROOT_DIR}/repos.local.json" ]]; then
    CONFIG_PATH="${ROOT_DIR}/repos.local.json"
  else
    CONFIG_PATH="${ROOT_DIR}/repos.example.json"
  fi
elif [[ "$CONFIG_PATH" != /* ]]; then
  CONFIG_PATH="${ROOT_DIR}/${CONFIG_PATH}"
fi

if [[ ! -f "$CONFIG_PATH" ]]; then
  echo "ERROR: Config file not found: $CONFIG_PATH" >&2
  exit 1
fi

if ! command -v git >/dev/null 2>&1; then
  echo "ERROR: 'git' is required but was not found in PATH." >&2
  exit 1
fi

# Colors
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
CYAN='\033[0;36m'
GRAY='\033[0;90m'
NC='\033[0m'

read_config() {
  if command -v jq >/dev/null 2>&1; then
    WORKSPACE_NAME=$(jq -r '.workspaceName // "federated-ai-workspace"' "$CONFIG_PATH")
    CFG_BASE_URL=$(jq -r '.baseUrl // ""' "$CONFIG_PATH")
    CFG_TARGET_DIR=$(jq -r '.targetDir // "repo"' "$CONFIG_PATH")
    URL_SUFFIX=$(jq -r '.urlSuffix // ""' "$CONFIG_PATH")
    REPO_NAMES=$(jq -r '.repositories | sort_by(.order) | .[].name' "$CONFIG_PATH")
  elif command -v python3 >/dev/null 2>&1; then
    eval "$(python3 - "$CONFIG_PATH" <<'PY'
import json, shlex, sys
with open(sys.argv[1], "r", encoding="utf-8") as f:
    cfg = json.load(f)
print(f"WORKSPACE_NAME={shlex.quote(cfg.get('workspaceName') or 'federated-ai-workspace')}")
print(f"CFG_BASE_URL={shlex.quote(cfg.get('baseUrl') or '')}")
print(f"CFG_TARGET_DIR={shlex.quote(cfg.get('targetDir') or 'repo')}")
print(f"URL_SUFFIX={shlex.quote(cfg.get('urlSuffix') or '')}")
names = [r["name"] for r in sorted(cfg.get("repositories", []), key=lambda x: x.get("order", 0)) if r.get("name")]
print("REPO_NAMES=" + shlex.quote("\n".join(names)))
PY
)"
  else
    echo "ERROR: Either 'jq' or 'python3' is required to parse $CONFIG_PATH." >&2
    exit 1
  fi
}

read_config

EFFECTIVE_BASE_URL="${BASE_URL_OVERRIDE:-$CFG_BASE_URL}"
EFFECTIVE_TARGET_DIR="${TARGET_DIR_OVERRIDE:-$CFG_TARGET_DIR}"

if [[ -z "$EFFECTIVE_BASE_URL" ]]; then
  echo "ERROR: baseUrl must be set in config or via --base-url." >&2
  exit 1
fi

if [[ "$EFFECTIVE_TARGET_DIR" = /* ]]; then
  TARGET_PATH="$EFFECTIVE_TARGET_DIR"
else
  TARGET_PATH="${ROOT_DIR}/${EFFECTIVE_TARGET_DIR}"
fi

mkdir -p "$TARGET_PATH"

CLONED=0
UPDATED=0
SKIPPED=0
ERRORS=0

echo ""
echo -e "${CYAN}=== Federated AI Workspace Bootstrap (${WORKSPACE_NAME}) ===${NC}"
echo "Config    : $CONFIG_PATH"
echo "Base URL  : $EFFECTIVE_BASE_URL"
echo "Target    : $TARGET_PATH"
if [[ -n "$BRANCH" ]]; then
  echo "Branch    : $BRANCH"
fi
echo ""

while IFS= read -r name; do
  [[ -z "$name" ]] && continue

  if [[ "$EFFECTIVE_BASE_URL" == *: ]]; then
    repo_url="${EFFECTIVE_BASE_URL}${name}${URL_SUFFIX}"
  else
    repo_url="${EFFECTIVE_BASE_URL%/}/${name}${URL_SUFFIX}"
  fi

  repo_dir="${TARGET_PATH}/${name}"

  if [[ ! -d "$repo_dir" ]]; then
    echo -e "${YELLOW}[CLONE] ${name} <- ${repo_url}${NC}"
    if [[ -n "$BRANCH" ]]; then
      if git clone --branch "$BRANCH" "$repo_url" "$repo_dir"; then
        CLONED=$((CLONED + 1))
        echo -e "  ${GREEN}OK: Cloned ${name}${NC}"
      else
        ERRORS=$((ERRORS + 1))
        echo -e "  ${RED}ERROR: Failed to clone ${name}${NC}"
      fi
    else
      if git clone "$repo_url" "$repo_dir"; then
        CLONED=$((CLONED + 1))
        echo -e "  ${GREEN}OK: Cloned ${name}${NC}"
      else
        ERRORS=$((ERRORS + 1))
        echo -e "  ${RED}ERROR: Failed to clone ${name}${NC}"
      fi
    fi
    continue
  fi

  if [[ ! -d "${repo_dir}/.git" ]]; then
    SKIPPED=$((SKIPPED + 1))
    echo -e "${YELLOW}[SKIP] ${name} exists but is not a git repository.${NC}"
    continue
  fi

  if [[ -n "$(git -C "$repo_dir" status --porcelain)" ]]; then
    SKIPPED=$((SKIPPED + 1))
    echo -e "${YELLOW}[SKIP] ${name} has uncommitted local changes. Skipping pull to avoid overwrite.${NC}"
    continue
  fi

  echo -e "${CYAN}[UPDATE] ${name} (fetch --all --prune && pull --ff-only)${NC}"
  if ! git -C "$repo_dir" fetch --all --prune; then
    ERRORS=$((ERRORS + 1))
    echo -e "  ${RED}ERROR: git fetch failed for ${name}${NC}"
    continue
  fi

  if [[ -n "$BRANCH" ]]; then
    if ! git -C "$repo_dir" checkout "$BRANCH"; then
      ERRORS=$((ERRORS + 1))
      echo -e "  ${RED}ERROR: git checkout ${BRANCH} failed for ${name}${NC}"
      continue
    fi
  fi

  if git -C "$repo_dir" pull --ff-only; then
    UPDATED=$((UPDATED + 1))
    echo -e "  ${GREEN}OK: ${name} is up to date${NC}"
  else
    ERRORS=$((ERRORS + 1))
    echo -e "  ${RED}ERROR: git pull --ff-only failed for ${name}${NC}"
  fi
done <<< "$REPO_NAMES"

# Generate workspace.code-workspace
WORKSPACE_FILE="${ROOT_DIR}/workspace.code-workspace"
{
  echo "{"
  echo "  \"folders\": ["
  echo "    {"
  echo "      \"name\": \"${WORKSPACE_NAME} (Architecture Brain)\","
  echo "      \"path\": \".\""
  echo "    }"
  while IFS= read -r name; do
    [[ -z "$name" ]] && continue
    if [[ -d "${TARGET_PATH}/${name}" ]]; then
      if [[ "$EFFECTIVE_TARGET_DIR" = /* ]]; then
        folder_path="${TARGET_PATH}/${name}"
      else
        folder_path="${EFFECTIVE_TARGET_DIR%/}/${name}"
      fi
      echo "    ,{"
      echo "      \"name\": \"${name}\","
      echo "      \"path\": \"${folder_path}\""
      echo "    }"
    fi
  done <<< "$REPO_NAMES"
  echo "  ],"
  echo "  \"settings\": {"
  echo "    \"files.exclude\": {"
  echo "      \"**/.git\": true"
  echo "    }"
  echo "  }"
  echo "}"
} > "$WORKSPACE_FILE"

echo ""
echo -e "${CYAN}=== Bootstrap Summary ===${NC}"
echo -e "  ${GREEN}Cloned  : ${CLONED}${NC}"
echo -e "  ${CYAN}Updated : ${UPDATED}${NC}"
echo -e "  ${YELLOW}Skipped : ${SKIPPED}${NC}"
if [[ $ERRORS -gt 0 ]]; then
  echo -e "  ${RED}Errors  : ${ERRORS}${NC}"
else
  echo -e "  ${GREEN}Errors  : ${ERRORS}${NC}"
fi
echo -e "  ${GRAY}Workspace file: ${WORKSPACE_FILE}${NC}"

if [[ $ERRORS -gt 0 ]]; then
  exit 1
fi
