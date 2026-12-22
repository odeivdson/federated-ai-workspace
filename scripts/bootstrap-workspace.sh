#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"

CONFIG_PATH=""
BASE_URL_OVERRIDE=""
TARGET_DIR_OVERRIDE=""
BRANCH=""
ONLY=""
SHALLOW=0
INIT_AGENTS=0
FORCE_CHECKOUT=0
STATUS_MODE=0
CHECK_CONFIG=0

usage() {
  cat <<EOF
Usage: $(basename "$0") [options]

Options:
  --config <path>       Path to repos JSON config (default: ./repos.local.json if present, else ./repos.example.json)
  --base-url <url>      Override baseUrl from config
  --target-dir <dir>    Override targetDir from config (default: repo)
  --branch <name>       Optional branch to clone/checkout (overrides per-repo branch)
  --only <csv>          Comma-separated repository names to sync
  --shallow             Use --depth 1 when cloning missing repositories
  --init-agents         Copy templates/service-AGENTS.md.example to repo/<svc>/AGENTS.md if missing
  --force-checkout      Switch branches even when a clean repo is currently on a different branch
  --status              Print consolidated branch/sync/dirty status without modifying files
  --check-config        Validate config JSON, repo names, URL schemes, and branch names without cloning
  -h, --help            Show this help message
EOF
}

require_arg() {
  if [[ $# -lt 2 || -z "${2:-}" ]]; then
    echo "ERROR: Option $1 requires a value." >&2
    exit 1
  fi
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --config)
      require_arg "$@"
      CONFIG_PATH="$2"
      shift 2
      ;;
    --base-url)
      require_arg "$@"
      BASE_URL_OVERRIDE="$2"
      shift 2
      ;;
    --target-dir)
      require_arg "$@"
      TARGET_DIR_OVERRIDE="$2"
      shift 2
      ;;
    --branch)
      require_arg "$@"
      BRANCH="$2"
      shift 2
      ;;
    --only)
      require_arg "$@"
      ONLY="$2"
      shift 2
      ;;
    --shallow)
      SHALLOW=1
      shift
      ;;
    --init-agents)
      INIT_AGENTS=1
      shift
      ;;
    --force-checkout)
      FORCE_CHECKOUT=1
      shift
      ;;
    --status)
      STATUS_MODE=1
      shift
      ;;
    --check-config)
      CHECK_CONFIG=1
      shift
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

# Colors
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
CYAN='\033[0;36m'
GRAY='\033[0;90m'
NC='\033[0m'

if [[ -z "$CONFIG_PATH" ]]; then
  if [[ -f "${ROOT_DIR}/repos.local.json" ]]; then
    CONFIG_PATH="${ROOT_DIR}/repos.local.json"
  else
    CONFIG_PATH="${ROOT_DIR}/repos.example.json"
    echo -e "${YELLOW}WARN: repos.local.json not found; falling back to repos.example.json.${NC}" >&2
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

redact_url() {
  local s="$1"
  echo "$s" | sed -E 's#://[^/@[:space:]]+@#://***@#g'
}

is_safe_repo_name() {
  local name="$1"
  [[ -n "$name" && "$name" != "." && "$name" != ".." && "$name" =~ ^[A-Za-z0-9._-]+$ ]]
}

is_safe_repo_url() {
  local url="$1"
  [[ -n "$url" && "$url" != -* && "$url" =~ ^(https?://|ssh://|file://|git@) ]]
}

is_safe_branch_name() {
  local br="$1"
  [[ -z "$br" ]] && return 0
  [[ "$br" == -* ]] && return 1
  git check-ref-format --branch "$br" >/dev/null 2>&1
}

read_config() {
  if command -v node >/dev/null 2>&1; then
    local fields=()
    while IFS= read -r -d '' val; do
      fields+=("$val")
    done < <(node -e '
      const fs = require("node:fs");
      const cfg = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
      const clean = (s) => String(s ?? "").replace(/[\r\n\t\0]/g, "");
      const lines = (cfg.repositories || [])
        .slice()
        .sort((a, b) => (a.order || 0) - (b.order || 0))
        .filter((r) => r && r.name)
        .map((r) => `${clean(r.name)}\x1f${clean(r.url)}\x1f${clean(r.branch)}`);
      const out = [
        clean(cfg.workspaceName || "federated-ai-workspace"),
        clean(cfg.baseUrl || ""),
        clean(cfg.targetDir || "repo"),
        clean(cfg.urlSuffix || ""),
        lines.join("\n"),
      ];
      process.stdout.write(out.join("\0") + "\0");
    ' "$CONFIG_PATH")
    WORKSPACE_NAME="${fields[0]:-federated-ai-workspace}"
    CFG_BASE_URL="${fields[1]:-}"
    CFG_TARGET_DIR="${fields[2]:-repo}"
    URL_SUFFIX="${fields[3]:-}"
    REPO_LINES="${fields[4]:-}"
  elif command -v jq >/dev/null 2>&1; then
    WORKSPACE_NAME=$(jq -r '(.workspaceName // "federated-ai-workspace") | gsub("[\r\n\t]"; "")' "$CONFIG_PATH")
    CFG_BASE_URL=$(jq -r '(.baseUrl // "") | gsub("[\r\n\t]"; "")' "$CONFIG_PATH")
    CFG_TARGET_DIR=$(jq -r '(.targetDir // "repo") | gsub("[\r\n\t]"; "")' "$CONFIG_PATH")
    URL_SUFFIX=$(jq -r '(.urlSuffix // "") | gsub("[\r\n\t]"; "")' "$CONFIG_PATH")
    REPO_LINES=$(jq -r '.repositories | sort_by(.order) | .[] | "\((.name // "") | gsub("[\r\n\t]"; ""))\u001f\((.url // "") | gsub("[\r\n\t]"; ""))\u001f\((.branch // "") | gsub("[\r\n\t]"; ""))"' "$CONFIG_PATH")
  else
    echo "ERROR: Either 'node' or 'jq' is required to parse $CONFIG_PATH." >&2
    exit 1
  fi
}

read_config

EFFECTIVE_BASE_URL="${BASE_URL_OVERRIDE:-$CFG_BASE_URL}"
EFFECTIVE_TARGET_DIR="${TARGET_DIR_OVERRIDE:-$CFG_TARGET_DIR}"
TEMPLATE_AGENTS="${ROOT_DIR}/templates/service-AGENTS.md.example"

is_selected() {
  local candidate="$1"
  [[ -z "$ONLY" ]] && return 0
  local IFS=','
  for item in $ONLY; do
    item="${item#"${item%%[![:space:]]*}"}"
    item="${item%"${item##*[![:space:]]}"}"
    if [[ "$item" == "$candidate" ]]; then
      return 0
    fi
  done
  return 1
}

NEEDS_BASE_URL=0
while IFS=$'\x1f' read -r name repo_url_override _repo_branch; do
  [[ -z "$name" ]] && continue
  is_selected "$name" || continue
  if [[ -z "$repo_url_override" ]]; then
    NEEDS_BASE_URL=1
    break
  fi
done <<< "$REPO_LINES"

if [[ $STATUS_MODE -eq 0 && $CHECK_CONFIG -eq 0 && $NEEDS_BASE_URL -eq 1 && -z "$EFFECTIVE_BASE_URL" ]]; then
  echo "ERROR: baseUrl must be set in config or via --base-url when a repository has no explicit 'url'." >&2
  exit 1
fi

if [[ $STATUS_MODE -eq 0 && $CHECK_CONFIG -eq 0 && "$EFFECTIVE_BASE_URL" == *example-org* ]]; then
  echo -e "${RED}ERROR: Placeholder baseUrl detected ($(redact_url "$EFFECTIVE_BASE_URL")).${NC}" >&2
  echo -e "${YELLOW}       Copy repos.example.json to repos.local.json and set your squad's real Git baseUrl (or pass --base-url).${NC}" >&2
  exit 1
fi

if [[ $CHECK_CONFIG -eq 1 ]]; then
  cfg_errors=0
  repo_count=0
  seen_names="|"
  echo ""
  echo -e "${CYAN}=== Federated Workspace Config Check (${WORKSPACE_NAME}) ===${NC}"
  echo "Config    : $CONFIG_PATH"
  echo "Base URL  : $(redact_url "$EFFECTIVE_BASE_URL")"
  while IFS=$'\x1f' read -r name repo_url_override repo_branch_override; do
    [[ -z "$name" ]] && continue
    is_selected "$name" || continue
    repo_count=$((repo_count + 1))
    if ! is_safe_repo_name "$name"; then
      cfg_errors=$((cfg_errors + 1))
      echo -e "  ${RED}[ERROR] Invalid repo name: '${name}'${NC}"
      continue
    fi
    if [[ "$seen_names" == *"|${name}|"* ]]; then
      cfg_errors=$((cfg_errors + 1))
      echo -e "  ${RED}[ERROR] Duplicate repo name: '${name}'${NC}"
    fi
    seen_names="${seen_names}${name}|"

    if [[ -n "$repo_url_override" ]]; then
      check_url="$repo_url_override"
    elif [[ "$EFFECTIVE_BASE_URL" == *: ]]; then
      check_url="${EFFECTIVE_BASE_URL}${name}${URL_SUFFIX}"
    elif [[ -n "$EFFECTIVE_BASE_URL" ]]; then
      check_url="${EFFECTIVE_BASE_URL%/}/${name}${URL_SUFFIX}"
    else
      check_url=""
    fi
    if ! is_safe_repo_url "$check_url"; then
      cfg_errors=$((cfg_errors + 1))
      echo -e "  ${RED}[ERROR] Invalid URL for '${name}': $(redact_url "$check_url")${NC}"
    fi

    check_branch="${BRANCH:-$repo_branch_override}"
    if ! is_safe_branch_name "$check_branch"; then
      cfg_errors=$((cfg_errors + 1))
      echo -e "  ${RED}[ERROR] Invalid branch '${check_branch}' for '${name}'${NC}"
    fi
  done <<< "$REPO_LINES"
  echo "Repos     : $repo_count"
  if [[ $cfg_errors -gt 0 ]]; then
    echo -e "${RED}FAIL: Config check failed with ${cfg_errors} error(s).${NC}"
    exit 1
  fi
  echo -e "${GREEN}OK: Config is valid and safe for bootstrap.${NC}"
  exit 0
fi

if [[ "$EFFECTIVE_TARGET_DIR" = /* ]]; then
  TARGET_PATH="$EFFECTIVE_TARGET_DIR"
else
  TARGET_PATH="${ROOT_DIR}/${EFFECTIVE_TARGET_DIR}"
fi

if [[ $STATUS_MODE -eq 1 ]]; then
  echo ""
  echo -e "${CYAN}=== Federated Workspace Morning Status (${WORKSPACE_NAME}) ===${NC}"
  printf "%-24s %-22s %-16s %s\n" "Repository" "Branch" "Remote Sync" "Working Tree"
  printf "%-24s %-22s %-16s %s\n" "------------------------" "----------------------" "----------------" "------------------"
  while IFS=$'\x1f' read -r name _url _branch; do
    [[ -z "$name" ]] && continue
    is_selected "$name" || continue
    if ! is_safe_repo_name "$name"; then
      printf "${RED}%-24s %-22s %-16s %s${NC}\n" "$name" "-" "-" "invalid repo name"
      continue
    fi
    repo_dir="${TARGET_PATH}/${name}"

    if [[ ! -d "$repo_dir" ]]; then
      printf "${GRAY}%-24s %-22s %-16s %s${NC}\n" "$name" "-" "-" "not cloned"
      continue
    fi
    if [[ ! -d "${repo_dir}/.git" ]]; then
      printf "${YELLOW}%-24s %-22s %-16s %s${NC}\n" "$name" "-" "-" "not a git repo"
      continue
    fi

    cur_branch=$(git -C "$repo_dir" rev-parse --abbrev-ref HEAD 2>/dev/null || echo "detached")
    sync_text="no upstream"
    if counts=$(git -C "$repo_dir" rev-list --left-right --count HEAD...@{upstream} 2>/dev/null); then
      ahead=$(echo "$counts" | awk '{print $1}')
      behind=$(echo "$counts" | awk '{print $2}')
      if [[ "$ahead" == "0" && "$behind" == "0" ]]; then
        sync_text="in sync"
      else
        sync_text="+${ahead} / -${behind}"
      fi
    fi

    dirty_count=$(git -C "$repo_dir" status --porcelain | wc -l | tr -d ' ')
    if [[ "$dirty_count" == "0" ]]; then
      dirty_text="clean"
      color="$GREEN"
      [[ "$sync_text" != "in sync" ]] && color="$CYAN"
    else
      dirty_text="${dirty_count} dirty file(s)"
      color="$YELLOW"
    fi
    printf "${color}%-24s %-22s %-16s %s${NC}\n" "$name" "$cur_branch" "$sync_text" "$dirty_text"
  done <<< "$REPO_LINES"
  echo ""
  exit 0
fi

mkdir -p "$TARGET_PATH"

CLONED=0
UPDATED=0
SKIPPED=0
ERRORS=0

echo ""
echo -e "${CYAN}=== Federated AI Workspace Bootstrap (${WORKSPACE_NAME}) ===${NC}"
echo "Config    : $CONFIG_PATH"
echo "Base URL  : $(redact_url "$EFFECTIVE_BASE_URL")"
echo "Target    : $TARGET_PATH"
if [[ -n "$BRANCH" ]]; then
  echo "Branch    : $BRANCH"
fi
echo ""

while IFS=$'\x1f' read -r name repo_url_override repo_branch_override; do
  [[ -z "$name" ]] && continue
  is_selected "$name" || continue

  if [[ -n "$repo_url_override" ]]; then
    repo_url="$repo_url_override"
  elif [[ "$EFFECTIVE_BASE_URL" == *: ]]; then
    repo_url="${EFFECTIVE_BASE_URL}${name}${URL_SUFFIX}"
  else
    repo_url="${EFFECTIVE_BASE_URL%/}/${name}${URL_SUFFIX}"
  fi

  effective_repo_branch="${BRANCH:-$repo_branch_override}"
  if ! is_safe_repo_name "$name"; then
    ERRORS=$((ERRORS + 1))
    echo -e "${RED}[ERROR] Invalid repository name '${name}' (path traversal or unsupported characters).${NC}"
    continue
  fi
  if ! is_safe_repo_url "$repo_url"; then
    ERRORS=$((ERRORS + 1))
    echo -e "${RED}[ERROR] Invalid repository URL scheme for '${name}': $(redact_url "$repo_url")${NC}"
    continue
  fi
  if ! is_safe_branch_name "$effective_repo_branch"; then
    ERRORS=$((ERRORS + 1))
    echo -e "${RED}[ERROR] Invalid branch name '${effective_repo_branch}' for '${name}'.${NC}"
    continue
  fi
  repo_dir="${TARGET_PATH}/${name}"

  if [[ ! -d "$repo_dir" ]]; then
    echo -e "${YELLOW}[CLONE] ${name} <- $(redact_url "$repo_url")${NC}"
    clone_args=(clone)
    if [[ $SHALLOW -eq 1 ]]; then
      clone_args+=(--depth 1)
    fi
    if [[ -n "$effective_repo_branch" ]]; then
      clone_args+=(--branch "$effective_repo_branch")
    fi
    clone_args+=(-- "$repo_url" "$repo_dir")
    if git "${clone_args[@]}"; then
      CLONED=$((CLONED + 1))
      echo -e "  ${GREEN}OK: Cloned ${name}${NC}"
      if [[ $INIT_AGENTS -eq 1 && -f "$TEMPLATE_AGENTS" && ! -f "${repo_dir}/AGENTS.md" ]]; then
        cp "$TEMPLATE_AGENTS" "${repo_dir}/AGENTS.md"
        echo -e "  ${CYAN}INIT: Copied service AGENTS.md to ${name}${NC}"
      fi
    else
      ERRORS=$((ERRORS + 1))
      echo -e "  ${RED}ERROR: Failed to clone ${name}${NC}"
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

  cur_branch=$(git -C "$repo_dir" rev-parse --abbrev-ref HEAD 2>/dev/null || echo "detached")

  if [[ -n "$effective_repo_branch" ]]; then
    if [[ "$cur_branch" != "$effective_repo_branch" && $FORCE_CHECKOUT -eq 0 ]]; then
      SKIPPED=$((SKIPPED + 1))
      echo -e "${YELLOW}[SKIP] ${name} is on branch '${cur_branch}' (configured: '${effective_repo_branch}'). Pass --force-checkout to switch.${NC}"
      continue
    fi
    if [[ "$cur_branch" != "$effective_repo_branch" ]]; then
      if ! git -C "$repo_dir" checkout "$effective_repo_branch" --; then
        ERRORS=$((ERRORS + 1))
        echo -e "  ${RED}ERROR: git checkout ${effective_repo_branch} failed for ${name}${NC}"
        continue
      fi
    fi
  else
    if ! git -C "$repo_dir" rev-parse --abbrev-ref --symbolic-full-name '@{u}' >/dev/null 2>&1; then
      SKIPPED=$((SKIPPED + 1))
      echo -e "${YELLOW}[SKIP] ${name} is on branch '${cur_branch}' with no upstream tracking branch; skipping pull.${NC}"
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

  if [[ $INIT_AGENTS -eq 1 && -f "$TEMPLATE_AGENTS" && ! -f "${repo_dir}/AGENTS.md" ]]; then
    cp "$TEMPLATE_AGENTS" "${repo_dir}/AGENTS.md"
    echo -e "  ${CYAN}INIT: Copied service AGENTS.md to ${name}${NC}"
  fi
done <<< "$REPO_LINES"

# Generate workspace.code-workspace safely with JSON escaping
WORKSPACE_FILE="${ROOT_DIR}/workspace.code-workspace"
if command -v node >/dev/null 2>&1; then
  node -e '
    const fs = require("node:fs");
    const [wsName, targetDir, targetPath, repoLines, outFile] = process.argv.slice(1);
    const isAbs = targetDir.startsWith("/");
    const folders = [{ name: `${wsName} (Architecture Brain)`, path: "." }];
    for (const line of repoLines.split("\n")) {
      if (!line) continue;
      const name = line.split("\x1f")[0];
      if (!name || name === "." || name === ".." || !/^[A-Za-z0-9._-]+$/.test(name)) continue;
      const fullPath = `${targetPath}/${name}`;
      if (fs.existsSync(fullPath) && fs.statSync(fullPath).isDirectory()) {
        folders.push({
          name,
          path: isAbs ? fullPath : `${targetDir.replace(/\/+$/, "")}/${name}`,
        });
      }
    }
    const obj = { folders, settings: { "files.exclude": { "**/.git": true } } };
    fs.writeFileSync(outFile, JSON.stringify(obj, null, 2) + "\n", "utf8");
  ' "$WORKSPACE_NAME" "$EFFECTIVE_TARGET_DIR" "$TARGET_PATH" "$REPO_LINES" "$WORKSPACE_FILE"
else
  jq -n \
    --arg ws "$WORKSPACE_NAME" \
    --arg td "$EFFECTIVE_TARGET_DIR" \
    --arg tp "$TARGET_PATH" \
    --argjson repos "$(
      while IFS=$'\x1f' read -r name _url _branch; do
        is_safe_repo_name "$name" || continue
        if [[ -d "${TARGET_PATH}/${name}" ]]; then
          if [[ "$EFFECTIVE_TARGET_DIR" = /* ]]; then
            folder_path="${TARGET_PATH}/${name}"
          else
            folder_path="${EFFECTIVE_TARGET_DIR%/}/${name}"
          fi
          jq -n --arg n "$name" --arg p "$folder_path" '{name: $n, path: $p}'
        fi
      done <<< "$REPO_LINES" | jq -s '.'
    )" \
    '{folders: ([{name: ($ws + " (Architecture Brain)"), path: "."}] + $repos), settings: {"files.exclude": {"**/.git": true}}}' \
    > "$WORKSPACE_FILE"
fi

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
