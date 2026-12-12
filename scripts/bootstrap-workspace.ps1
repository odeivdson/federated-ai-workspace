<#
.SYNOPSIS
    Bootstraps and synchronizes a federated multi-repo workspace for AI-assisted architecture & development.
.DESCRIPTION
    Reads repository definitions from repos.local.json (if present) or repos.example.json,
    clones missing repositories, safely fast-forward pulls clean repositories, skips dirty ones,
    and generates/updates workspace.code-workspace.
#>
[CmdletBinding()]
param(
    [string]$ConfigPath = "",
    [string]$BaseUrl = "",
    [string]$TargetDir = "",
    [string]$Branch = ""
)

$ErrorActionPreference = "Stop"

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$RootDir = Split-Path -Parent $ScriptDir

if ([string]::IsNullOrWhiteSpace($ConfigPath)) {
    $LocalCfg = Join-Path $RootDir "repos.local.json"
    $ExampleCfg = Join-Path $RootDir "repos.example.json"
    if (Test-Path $LocalCfg) {
        $ConfigPath = $LocalCfg
    } else {
        $ConfigPath = $ExampleCfg
    }
} elseif (-not [System.IO.Path]::IsPathRooted($ConfigPath)) {
    $ConfigPath = Join-Path $RootDir $ConfigPath
}

if (-not (Test-Path $ConfigPath)) {
    Write-Host "ERROR: Config file not found: $ConfigPath" -ForegroundColor Red
    exit 1
}

if (-not (Get-Command git -ErrorAction SilentlyContinue)) {
    Write-Host "ERROR: 'git' is required but was not found in PATH." -ForegroundColor Red
    exit 1
}

function Invoke-Git {
    param([string[]]$GitArgs)
    $prevPref = $ErrorActionPreference
    $ErrorActionPreference = "Continue"
    try {
        $output = & git @GitArgs 2>&1
        return [PSCustomObject]@{
            ExitCode = $LASTEXITCODE
            Output   = ($output | Out-String).Trim()
        }
    } finally {
        $ErrorActionPreference = $prevPref
    }
}

$Config = Get-Content -Path $ConfigPath -Raw -Encoding UTF8 | ConvertFrom-Json

$EffectiveBaseUrl = if (-not [string]::IsNullOrWhiteSpace($BaseUrl)) { $BaseUrl } else { [string]$Config.baseUrl }
$EffectiveTargetDir = if (-not [string]::IsNullOrWhiteSpace($TargetDir)) {
    $TargetDir
} elseif (-not [string]::IsNullOrWhiteSpace([string]$Config.targetDir)) {
    [string]$Config.targetDir
} else {
    "repo"
}
$UrlSuffix = if ($null -ne $Config.urlSuffix) { [string]$Config.urlSuffix } else { "" }
$WorkspaceName = if (-not [string]::IsNullOrWhiteSpace([string]$Config.workspaceName)) { [string]$Config.workspaceName } else { "federated-ai-workspace" }

if ([string]::IsNullOrWhiteSpace($EffectiveBaseUrl)) {
    Write-Host "ERROR: baseUrl must be set in config or via -BaseUrl." -ForegroundColor Red
    exit 1
}

$TargetPath = if ([System.IO.Path]::IsPathRooted($EffectiveTargetDir)) {
    $EffectiveTargetDir
} else {
    Join-Path $RootDir $EffectiveTargetDir
}

if (-not (Test-Path $TargetPath)) {
    New-Item -ItemType Directory -Path $TargetPath -Force | Out-Null
    Write-Host "Created target directory: $TargetPath" -ForegroundColor DarkGray
}

$Repos = @($Config.repositories | Sort-Object -Property order)

$Cloned = 0
$Updated = 0
$Skipped = 0
$Errors = 0

Write-Host ""
Write-Host "=== Federated AI Workspace Bootstrap ($WorkspaceName) ===" -ForegroundColor Cyan
Write-Host "Config    : $ConfigPath"
Write-Host "Base URL  : $EffectiveBaseUrl"
Write-Host "Target    : $TargetPath"
if (-not [string]::IsNullOrWhiteSpace($Branch)) {
    Write-Host "Branch    : $Branch"
}
Write-Host ""

foreach ($repo in $Repos) {
    $name = [string]$repo.name
    if ([string]::IsNullOrWhiteSpace($name)) { continue }

    if ($EffectiveBaseUrl.EndsWith(":")) {
        $repoUrl = "$EffectiveBaseUrl$name$UrlSuffix"
    } else {
        $repoUrl = "$($EffectiveBaseUrl.TrimEnd('/'))/$name$UrlSuffix"
    }

    $repoDir = Join-Path $TargetPath $name

    if (-not (Test-Path $repoDir)) {
        Write-Host "[CLONE] $name <- $repoUrl" -ForegroundColor Yellow
        $gitArgs = if (-not [string]::IsNullOrWhiteSpace($Branch)) {
            @("clone", "--branch", $Branch, $repoUrl, $repoDir)
        } else {
            @("clone", $repoUrl, $repoDir)
        }
        $res = Invoke-Git -GitArgs $gitArgs
        if ($res.ExitCode -eq 0) {
            $Cloned++
            Write-Host "  OK: Cloned $name" -ForegroundColor Green
        } else {
            $Errors++
            Write-Host "  ERROR: Failed to clone $name (exit $($res.ExitCode)): $($res.Output)" -ForegroundColor Red
        }
        continue
    }

    if (-not (Test-Path (Join-Path $repoDir ".git"))) {
        $Skipped++
        Write-Host "[SKIP] $name exists but is not a git repository." -ForegroundColor DarkYellow
        continue
    }

    $statusRes = Invoke-Git -GitArgs @("-C", $repoDir, "status", "--porcelain")
    if ($statusRes.ExitCode -ne 0) {
        $Errors++
        Write-Host "[ERROR] Failed to inspect git status for $name" -ForegroundColor Red
        continue
    }

    if (-not [string]::IsNullOrWhiteSpace($statusRes.Output)) {
        $Skipped++
        Write-Host "[SKIP] $name has uncommitted local changes. Skipping pull to avoid overwrite." -ForegroundColor DarkYellow
        continue
    }

    Write-Host "[UPDATE] $name (fetch --all --prune && pull --ff-only)" -ForegroundColor Cyan
    $fetchRes = Invoke-Git -GitArgs @("-C", $repoDir, "fetch", "--all", "--prune")
    if ($fetchRes.ExitCode -ne 0) {
        $Errors++
        Write-Host "  ERROR: git fetch failed for $name" -ForegroundColor Red
        continue
    }

    if (-not [string]::IsNullOrWhiteSpace($Branch)) {
        $coRes = Invoke-Git -GitArgs @("-C", $repoDir, "checkout", $Branch)
        if ($coRes.ExitCode -ne 0) {
            $Errors++
            Write-Host "  ERROR: git checkout $Branch failed for $name" -ForegroundColor Red
            continue
        }
    }

    $pullRes = Invoke-Git -GitArgs @("-C", $repoDir, "pull", "--ff-only")
    if ($pullRes.ExitCode -eq 0) {
        $Updated++
        Write-Host "  OK: $name is up to date" -ForegroundColor Green
    } else {
        $Errors++
        Write-Host "  ERROR: git pull --ff-only failed for $name (non-fast-forward or missing upstream)" -ForegroundColor Red
    }
}

# Generate workspace.code-workspace with meta-repo root first, then cloned services
$Folders = @(
    [ordered]@{
        name = "$WorkspaceName (Architecture Brain)"
        path = "."
    }
)

foreach ($repo in $Repos) {
    $name = [string]$repo.name
    $repoDir = Join-Path $TargetPath $name
    if (Test-Path $repoDir) {
        $relPath = if ([System.IO.Path]::IsPathRooted($EffectiveTargetDir)) {
            $repoDir
        } else {
            "$($EffectiveTargetDir.TrimEnd('/','\'))/$name"
        }
        $Folders += [ordered]@{
            name = $name
            path = $relPath.Replace('\', '/')
        }
    }
}

$WorkspaceObj = [ordered]@{
    folders  = $Folders
    settings = [ordered]@{
        "files.exclude" = [ordered]@{
            "**/.git" = $true
        }
    }
}

$WorkspaceFile = Join-Path $RootDir "workspace.code-workspace"
$WorkspaceJson = $WorkspaceObj | ConvertTo-Json -Depth 5
[System.IO.File]::WriteAllText($WorkspaceFile, $WorkspaceJson + "`n", [System.Text.UTF8Encoding]::new($false))

Write-Host ""
Write-Host "=== Bootstrap Summary ===" -ForegroundColor Cyan
Write-Host "  Cloned  : $Cloned" -ForegroundColor Green
Write-Host "  Updated : $Updated" -ForegroundColor Cyan
Write-Host "  Skipped : $Skipped" -ForegroundColor DarkYellow
Write-Host "  Errors  : $Errors" -ForegroundColor $(if ($Errors -gt 0) { "Red" } else { "Green" })
Write-Host "  Workspace file: $WorkspaceFile" -ForegroundColor Gray

if ($Errors -gt 0) {
    exit 1
}
