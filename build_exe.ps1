# Build standalone Windows EXE for Steam Tidy (Steam 库管家)
$ErrorActionPreference = "Stop"
Set-Location $PSScriptRoot

# Only bundle static read-only default data files (never user runtime state.json/tidy_meta.json)
$stageData = Join-Path $PSScriptRoot "build\_bundle_data"
if (Test-Path $stageData) { Remove-Item -Recurse -Force $stageData }
New-Item -ItemType Directory -Force -Path $stageData | Out-Null
$staticFiles = @(
    "category_model.json",
    "category_overrides.json",
    "category_rules.json",
    "descriptions.json",
    "genres_zh.json",
    "official_names.json",
    "tag_names_zh.json"
)
foreach ($f in $staticFiles) {
    $src = Join-Path $PSScriptRoot "data\$f"
    if (Test-Path $src) {
        Copy-Item $src (Join-Path $stageData $f) -Force
    }
}

$iconArg = @()
$iconPath = Join-Path $PSScriptRoot "assets\icon.ico"
if (Test-Path $iconPath) {
    $iconArg = @("--icon", $iconPath)
}

python -m PyInstaller `
    --noconfirm `
    --clean `
    --onefile `
    --windowed `
    --name "Steam库管家" `
    @iconArg `
    --add-data "web;web" `
    --add-data "assets;assets" `
    --add-data "$stageData;data" `
    --collect-all webview `
    --collect-all clr_loader `
    --collect-all pythonnet `
    --collect-data pypinyin `
    --hidden-import "webview.platforms.edgechromium" `
    --hidden-import "webview.platforms.winforms" `
    --exclude-module pytest `
    --exclude-module tkinter `
    run.py

if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
Write-Output "Build succeeded: $(Join-Path $PSScriptRoot 'dist\Steam库管家.exe')"
