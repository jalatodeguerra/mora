param(
    [switch]$SkipCli,
    [switch]$SkipDesktop,
    [switch]$Bundle,
    [switch]$RunTests
)

$ErrorActionPreference = "Stop"

$RepoRoot = Split-Path -Parent $PSScriptRoot
$ColibriBin = if ($env:COLIBRI_BIN) { $env:COLIBRI_BIN } else { "E:\desarrollo\Colibri_dev\target\release\colibri.exe" }
$InstallDir = Join-Path $env:USERPROFILE "bin"

if (-not (Test-Path $InstallDir)) {
    New-Item -ItemType Directory -Path $InstallDir -Force | Out-Null
}

function Install-BinaryWithBackup {
    param(
        [string]$Source,
        [string]$Target,
        [string]$BackupBase
    )
    if (-not (Test-Path $Source)) {
        throw "Expected built binary at $Source"
    }
    if (Test-Path $Target) {
        $Backup = "$BackupBase.bak"
        try {
            Copy-Item -Path $Target -Destination $Backup -Force -ErrorAction Stop
        } catch {
            $Stamp = Get-Date -Format "yyyyMMdd-HHmmss"
            $Backup = "$BackupBase-$Stamp.bak"
            Copy-Item -Path $Target -Destination $Backup -Force -ErrorAction Stop
        }
        try {
            Copy-Item -Path $Source -Destination $Target -Force -ErrorAction Stop
            Write-Host "Backed up previous binary to $Backup"
        } catch {
            # On Windows a running exe cannot be overwritten, but it can be renamed aside.
            $Aside = "$BackupBase-running-$(Get-Date -Format 'yyyyMMdd-HHmmss').bak"
            Move-Item -Path $Target -Destination $Aside -Force
            Copy-Item -Path $Source -Destination $Target -Force
            Write-Host "Previous binary was in use; moved aside to $Aside (running processes keep using it)" -ForegroundColor Yellow
        }
    } else {
        Copy-Item -Path $Source -Destination $Target -Force
    }
    Write-Host "Installed $Target" -ForegroundColor Green
}

Push-Location $RepoRoot
try {
    $ShortSha = (git rev-parse --short HEAD).Trim()
    if (-not $ShortSha) { $ShortSha = "unknown" }

    if (-not $SkipCli) {
        if (-not (Test-Path $ColibriBin)) {
            throw "Colibri compiler not found at $ColibriBin (set COLIBRI_BIN to override)"
        }
        if ($RunTests) {
            Write-Host "Running Colibri tests..." -ForegroundColor Cyan
            & $ColibriBin test .
            if ($LASTEXITCODE -ne 0) {
                throw "Colibri tests failed with exit code $LASTEXITCODE"
            }
        }
        Write-Host "Building mora CLI ($ShortSha)..." -ForegroundColor Cyan
        & $ColibriBin build .
        if ($LASTEXITCODE -ne 0) {
            throw "colibri build failed with exit code $LASTEXITCODE"
        }

        Install-BinaryWithBackup `
            -Source (Join-Path $RepoRoot "mora.exe") `
            -Target (Join-Path $InstallDir "mora.exe") `
            -BackupBase (Join-Path $InstallDir "mora-$ShortSha.exe")
    }

    if (-not $SkipDesktop) {
        $DesktopDir = Join-Path $RepoRoot "desktop"
        $TauriDir = Join-Path $DesktopDir "src-tauri"

        if ($RunTests) {
            Write-Host "Running Rust tests in desktop/src-tauri..." -ForegroundColor Cyan
            Push-Location $TauriDir
            try {
                cargo test
                if ($LASTEXITCODE -ne 0) {
                    throw "cargo test failed with exit code $LASTEXITCODE"
                }
            } finally {
                Pop-Location
            }
        }

        Push-Location $DesktopDir
        try {
            if ($Bundle) {
                Write-Host "Building mora-desktop with installers ($ShortSha)..." -ForegroundColor Cyan
                npx tauri build
            } else {
                Write-Host "Building mora-desktop ($ShortSha)..." -ForegroundColor Cyan
                npx tauri build --no-bundle
            }
            if ($LASTEXITCODE -ne 0) {
                throw "tauri build failed with exit code $LASTEXITCODE"
            }
        } finally {
            Pop-Location
        }

        Install-BinaryWithBackup `
            -Source (Join-Path $TauriDir "target\release\mora-desktop.exe") `
            -Target (Join-Path $InstallDir "mora-desktop.exe") `
            -BackupBase (Join-Path $InstallDir "mora-desktop-$ShortSha.exe")
    }

    # Verify CLI from outside the repo
    if (-not $SkipCli) {
        Push-Location $env:TEMP
        try {
            $Ver = & (Join-Path $InstallDir "mora.exe") --version
            Write-Host "Verified: $Ver" -ForegroundColor Green
        } finally {
            Pop-Location
        }
    }
} finally {
    Pop-Location
}
