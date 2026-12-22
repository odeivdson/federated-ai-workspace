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
    [string]$Branch = "",
    [string]$Only = "",
    [switch]$Shallow,
    [switch]$InitAgents,
    [switch]$ForceCheckout,
    [switch]$Status,
    [switch]$CheckConfig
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
        Write-Host "WARN: repos.local.json not found; falling back to repos.example.json." -ForegroundColor DarkYellow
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

function Hide-UrlCredentials {
    param([string]$Text)
    if ([string]::IsNullOrEmpty($Text)) { return $Text }
    return ($Text -replace '://[^/@\s]+@', '://***@')
}

function Test-SafeRepoName {
    param([string]$Name)
    if ([string]::IsNullOrWhiteSpace($Name)) { return $false }
    if ($Name -eq "." -or $Name -eq "..") { return $false }
    return ($Name -match '^[A-Za-z0-9._-]+$')
}

function Test-SafeRepoUrl {
    param([string]$Url)
    if ([string]::IsNullOrWhiteSpace($Url)) { return $false }
    if ($Url.StartsWith("-")) { return $false }
    return ($Url -match '^(https?://|ssh://|file://|git@)')
}

function Test-SafeBranchName {
    param([string]$BranchName)
    if ([string]::IsNullOrWhiteSpace($BranchName)) { return $true }
    if ($BranchName.StartsWith("-")) { return $false }
    $chk = Invoke-Git -GitArgs @("check-ref-format", "--branch", $BranchName)
    return ($chk.ExitCode -eq 0)
}

function Get-SafeRepoPath {
    param(
        [string]$BaseDir,
        [string]$Name
    )
    if (-not (Test-SafeRepoName $Name)) {
        return $null
    }
    $resolvedBase = [System.IO.Path]::GetFullPath($BaseDir).TrimEnd('\', '/') + [System.IO.Path]::DirectorySeparatorChar
    $candidate = [System.IO.Path]::GetFullPath((Join-Path $BaseDir $Name))
    if (-not $candidate.StartsWith($resolvedBase, [System.StringComparison]::OrdinalIgnoreCase)) {
        return $null
    }
    return $candidate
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

$AllRepos = @($Config.repositories | Sort-Object -Property order)
$Repos = $AllRepos
if (-not [string]::IsNullOrWhiteSpace($Only)) {
    $OnlySet = @($Only.Split(',') | ForEach-Object { $_.Trim() } | Where-Object { $_ -ne "" })
    $Repos = @($AllRepos | Where-Object { $OnlySet -contains [string]$_.name })
}

$NeedsBaseUrl = @($Repos | Where-Object { [string]::IsNullOrWhiteSpace([string]$_.url) }).Count -gt 0
if (-not $Status -and -not $CheckConfig -and $NeedsBaseUrl -and [string]::IsNullOrWhiteSpace($EffectiveBaseUrl)) {
    Write-Host "ERROR: baseUrl must be set in config or via -BaseUrl when a repository has no explicit 'url'." -ForegroundColor Red
    exit 1
}

if (-not $Status -and -not $CheckConfig -and $EffectiveBaseUrl -match 'example-org') {
    Write-Host "ERROR: Placeholder baseUrl detected ($(Hide-UrlCredentials $EffectiveBaseUrl))." -ForegroundColor Red
    Write-Host "       Copy repos.example.json to repos.local.json and set your squad's real Git baseUrl (or pass -BaseUrl)." -ForegroundColor DarkYellow
    exit 1
}

$TemplateAgents = Join-Path $RootDir "templates\service-AGENTS.md.example"

$TargetPath = if ([System.IO.Path]::IsPathRooted($EffectiveTargetDir)) {
    $EffectiveTargetDir
} else {
    Join-Path $RootDir $EffectiveTargetDir
}

if ($CheckConfig) {
    $cfgErrors = 0
    Write-Host ""
    Write-Host "=== Federated Workspace Config Check ($WorkspaceName) ===" -ForegroundColor Cyan
    Write-Host "Config    : $ConfigPath"
    Write-Host "Base URL  : $(Hide-UrlCredentials $EffectiveBaseUrl)"
    Write-Host "Repos     : $($Repos.Count)"
    $seenNames = New-Object 'System.Collections.Generic.HashSet[string]'
    foreach ($repo in $Repos) {
        $name = [string]$repo.name
        if (-not (Test-SafeRepoName $name)) {
            $cfgErrors++
            Write-Host "  [ERROR] Invalid repo name: '$name'" -ForegroundColor Red
            continue
        }
        if (-not $seenNames.Add($name)) {
            $cfgErrors++
            Write-Host "  [ERROR] Duplicate repo name: '$name'" -ForegroundColor Red
        }
        $repoUrlOverride = [string]$repo.url
        $repoUrl = if (-not [string]::IsNullOrWhiteSpace($repoUrlOverride)) {
            $repoUrlOverride
        } elseif ($EffectiveBaseUrl.EndsWith(":")) {
            "$EffectiveBaseUrl$name$UrlSuffix"
        } elseif (-not [string]::IsNullOrWhiteSpace($EffectiveBaseUrl)) {
            "$($EffectiveBaseUrl.TrimEnd('/'))/$name$UrlSuffix"
        } else {
            ""
        }
        if (-not (Test-SafeRepoUrl $repoUrl)) {
            $cfgErrors++
            Write-Host "  [ERROR] Invalid URL for '$name': $(Hide-UrlCredentials $repoUrl)" -ForegroundColor Red
        }
        $br = if (-not [string]::IsNullOrWhiteSpace($Branch)) { $Branch } else { [string]$repo.branch }
        if (-not (Test-SafeBranchName $br)) {
            $cfgErrors++
            Write-Host "  [ERROR] Invalid branch '$br' for '$name'" -ForegroundColor Red
        }
    }
    if ($cfgErrors -gt 0) {
        Write-Host "FAIL: Config check failed with $cfgErrors error(s)." -ForegroundColor Red
        exit 1
    }
    Write-Host "OK: Config is valid and safe for bootstrap." -ForegroundColor Green
    exit 0
}

if (-not (Test-Path $TargetPath)) {
    New-Item -ItemType Directory -Path $TargetPath -Force | Out-Null
    Write-Host "Created target directory: $TargetPath" -ForegroundColor DarkGray
}

if ($Status) {
    Write-Host ""
    Write-Host "=== Federated Workspace Morning Status ($WorkspaceName) ===" -ForegroundColor Cyan
    Write-Host ("{0,-24} {1,-22} {2,-16} {3}" -f "Repository", "Branch", "Remote Sync", "Working Tree")
    Write-Host ("{0,-24} {1,-22} {2,-16} {3}" -f ("-" * 24), ("-" * 22), ("-" * 16), ("-" * 18))

    foreach ($repo in $Repos) {
        $name = [string]$repo.name
        if ([string]::IsNullOrWhiteSpace($name)) { continue }
        $repoDir = Get-SafeRepoPath -BaseDir $TargetPath -Name $name
        if ($null -eq $repoDir) {
            Write-Host ("{0,-24} {1,-22} {2,-16} {3}" -f $name, "-", "-", "invalid repo name") -ForegroundColor Red
            continue
        }

        if (-not (Test-Path $repoDir)) {
            Write-Host ("{0,-24} {1,-22} {2,-16} {3}" -f $name, "-", "-", "not cloned") -ForegroundColor DarkGray
            continue
        }
        if (-not (Test-Path (Join-Path $repoDir ".git"))) {
            Write-Host ("{0,-24} {1,-22} {2,-16} {3}" -f $name, "-", "-", "not a git repo") -ForegroundColor DarkYellow
            continue
        }

        $brRes = Invoke-Git -GitArgs @("-C", $repoDir, "rev-parse", "--abbrev-ref", "HEAD")
        $curBranch = if ($brRes.ExitCode -eq 0 -and -not [string]::IsNullOrWhiteSpace($brRes.Output)) { $brRes.Output } else { "detached" }

        $abRes = Invoke-Git -GitArgs @("-C", $repoDir, "rev-list", "--left-right", "--count", "HEAD...@{upstream}")
        $syncText = "no upstream"
        if ($abRes.ExitCode -eq 0 -and $abRes.Output -match '^(\d+)\s+(\d+)$') {
            $ahead = [int]$Matches[1]
            $behind = [int]$Matches[2]
            $syncText = if ($ahead -eq 0 -and $behind -eq 0) { "in sync" } else { "+$ahead / -$behind" }
        }

        $stRes = Invoke-Git -GitArgs @("-C", $repoDir, "status", "--porcelain")
        $dirtyLines = @($stRes.Output -split "`r?`n" | Where-Object { -not [string]::IsNullOrWhiteSpace($_) })
        $dirtyText = if ($dirtyLines.Count -eq 0) { "clean" } else { "$($dirtyLines.Count) dirty file(s)" }
        $rowColor = if ($dirtyLines.Count -gt 0) { "Yellow" } elseif ($syncText -ne "in sync") { "Cyan" } else { "Green" }

        Write-Host ("{0,-24} {1,-22} {2,-16} {3}" -f $name, $curBranch, $syncText, $dirtyText) -ForegroundColor $rowColor
    }
    Write-Host ""
    exit 0
}

$Cloned = 0
$Updated = 0
$Skipped = 0
$Errors = 0

Write-Host ""
Write-Host "=== Federated AI Workspace Bootstrap ($WorkspaceName) ===" -ForegroundColor Cyan
Write-Host "Config    : $ConfigPath"
Write-Host "Base URL  : $(Hide-UrlCredentials $EffectiveBaseUrl)"
Write-Host "Target    : $TargetPath"
if (-not [string]::IsNullOrWhiteSpace($Branch)) {
    Write-Host "Branch    : $Branch"
}
Write-Host ""

foreach ($repo in $Repos) {
    $name = [string]$repo.name
    if ([string]::IsNullOrWhiteSpace($name)) { continue }

    $repoUrlOverride = [string]$repo.url
    if (-not [string]::IsNullOrWhiteSpace($repoUrlOverride)) {
        $repoUrl = $repoUrlOverride
    } elseif ($EffectiveBaseUrl.EndsWith(":")) {
        $repoUrl = "$EffectiveBaseUrl$name$UrlSuffix"
    } else {
        $repoUrl = "$($EffectiveBaseUrl.TrimEnd('/'))/$name$UrlSuffix"
    }

    $effectiveRepoBranch = if (-not [string]::IsNullOrWhiteSpace($Branch)) {
        $Branch
    } elseif (-not [string]::IsNullOrWhiteSpace([string]$repo.branch)) {
        [string]$repo.branch
    } else {
        ""
    }

    $repoDir = Get-SafeRepoPath -BaseDir $TargetPath -Name $name
    if ($null -eq $repoDir) {
        $Errors++
        Write-Host "[ERROR] Invalid repository name '$name' (path traversal or unsupported characters)." -ForegroundColor Red
        continue
    }

    if (-not (Test-SafeRepoUrl $repoUrl)) {
        $Errors++
        Write-Host "[ERROR] Invalid repository URL scheme for '$name': $(Hide-UrlCredentials $repoUrl)" -ForegroundColor Red
        continue
    }

    if (-not (Test-SafeBranchName $effectiveRepoBranch)) {
        $Errors++
        Write-Host "[ERROR] Invalid branch name '$effectiveRepoBranch' for '$name'." -ForegroundColor Red
        continue
    }

    if (-not (Test-Path $repoDir)) {
        Write-Host "[CLONE] $name <- $(Hide-UrlCredentials $repoUrl)" -ForegroundColor Yellow
        $gitArgs = @("clone")
        if ($Shallow) {
            $gitArgs += @("--depth", "1")
        }
        if (-not [string]::IsNullOrWhiteSpace($effectiveRepoBranch)) {
            $gitArgs += @("--branch", $effectiveRepoBranch)
        }
        $gitArgs += @("--", $repoUrl, $repoDir)
        $res = Invoke-Git -GitArgs $gitArgs
        if ($res.ExitCode -eq 0) {
            $Cloned++
            Write-Host "  OK: Cloned $name" -ForegroundColor Green
            if ($InitAgents -and (Test-Path $TemplateAgents)) {
                $svcAgents = Join-Path $repoDir "AGENTS.md"
                if (-not (Test-Path $svcAgents)) {
                    Copy-Item -Path $TemplateAgents -Destination $svcAgents
                    Write-Host "  INIT: Copied service AGENTS.md to $name" -ForegroundColor DarkCyan
                }
            }
        } else {
            $Errors++
            Write-Host "  ERROR: Failed to clone $name (exit $($res.ExitCode)): $(Hide-UrlCredentials $res.Output)" -ForegroundColor Red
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

    $curBrRes = Invoke-Git -GitArgs @("-C", $repoDir, "rev-parse", "--abbrev-ref", "HEAD")
    $curBranch = if ($curBrRes.ExitCode -eq 0 -and -not [string]::IsNullOrWhiteSpace($curBrRes.Output)) { $curBrRes.Output } else { "detached" }

    if (-not [string]::IsNullOrWhiteSpace($effectiveRepoBranch)) {
        if ($curBranch -ne $effectiveRepoBranch -and -not $ForceCheckout) {
            $Skipped++
            Write-Host "[SKIP] $name is on branch '$curBranch' (configured: '$effectiveRepoBranch'). Pass -ForceCheckout to switch." -ForegroundColor DarkYellow
            continue
        }
        if ($curBranch -ne $effectiveRepoBranch) {
            $coRes = Invoke-Git -GitArgs @("-C", $repoDir, "checkout", $effectiveRepoBranch, "--")
            if ($coRes.ExitCode -ne 0) {
                $Errors++
                Write-Host "  ERROR: git checkout $effectiveRepoBranch failed for $name" -ForegroundColor Red
                continue
            }
        }
    } else {
        $upRes = Invoke-Git -GitArgs @("-C", $repoDir, "rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}")
        if ($upRes.ExitCode -ne 0) {
            $Skipped++
            Write-Host "[SKIP] $name is on branch '$curBranch' with no upstream tracking branch; skipping pull." -ForegroundColor DarkYellow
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

    if ($InitAgents -and (Test-Path $TemplateAgents)) {
        $svcAgents = Join-Path $repoDir "AGENTS.md"
        if (-not (Test-Path $svcAgents)) {
            Copy-Item -Path $TemplateAgents -Destination $svcAgents
            Write-Host "  INIT: Copied service AGENTS.md to $name" -ForegroundColor DarkCyan
        }
    }
}

# Generate workspace.code-workspace with meta-repo root first, then cloned services
$Folders = @(
    [ordered]@{
        name = "$WorkspaceName (Architecture Brain)"
        path = "."
    }
)

foreach ($repo in $AllRepos) {
    $name = [string]$repo.name
    $repoDir = Get-SafeRepoPath -BaseDir $TargetPath -Name $name
    if ($null -ne $repoDir -and (Test-Path $repoDir)) {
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
