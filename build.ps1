# Lambda@Edge용 sharp 빌드 스크립트 (Windows PowerShell)
# sharp 0.33+는 @img/sharp-{platform}-{arch} 패키지로 바이너리를 분리합니다.
# package.json의 optionalDependencies로 linux/x64 바이너리를 명시적으로 포함합니다.

param(
    [string]$OutputZip = "lambda-edge-sharp.zip"
)

$ErrorActionPreference = "Stop"
$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path

Write-Host "=== Lambda@Edge Sharp 빌드 시작 (Node.js 24) ===" -ForegroundColor Cyan

# 기존 빌드 정리
$BuildDir = Join-Path $ScriptDir "dist"
if (Test-Path $BuildDir) {
    Remove-Item -Recurse -Force $BuildDir
    Write-Host "기존 dist 폴더 제거" -ForegroundColor Yellow
}
New-Item -ItemType Directory -Path $BuildDir | Out-Null

# 소스 파일 복사
Copy-Item (Join-Path $ScriptDir "package.json") $BuildDir
Copy-Item (Join-Path $ScriptDir "index.mjs") $BuildDir

Set-Location $BuildDir

# ── 전체 패키지 설치 (optionalDependencies 포함) ──────────────────────────────
Write-Host "패키지 설치 중 (linux/x64 바이너리 포함)..." -ForegroundColor Cyan

npm install --omit=dev --include=optional --force

if ($LASTEXITCODE -ne 0) {
    Write-Error "npm install 실패"
    Set-Location $ScriptDir
    exit 1
}

# ── Windows용 바이너리 제거 (zip 용량 절약) ───────────────────────────────────
Write-Host "불필요한 플랫폼 바이너리 제거 중..." -ForegroundColor Yellow
$winPkgs = @(
    "node_modules\@img\sharp-win32-x64",
    "node_modules\@img\sharp-win32-ia32",
    "node_modules\@img\sharp-darwin-x64",
    "node_modules\@img\sharp-darwin-arm64",
    "node_modules\@img\sharp-linux-arm64",
    "node_modules\@img\sharp-linux-arm",
    "node_modules\@img\sharp-libvips-win32-x64",
    "node_modules\@img\sharp-libvips-darwin-x64",
    "node_modules\@img\sharp-libvips-darwin-arm64",
    "node_modules\@img\sharp-libvips-linux-arm64",
    "node_modules\@img\sharp-libvips-linux-arm"
)
foreach ($pkg in $winPkgs) {
    $fullPath = Join-Path $BuildDir $pkg
    if (Test-Path $fullPath) {
        Remove-Item -Recurse -Force $fullPath
        Write-Host "  제거: $pkg" -ForegroundColor DarkGray
    }
}

# ── 바이너리 검증 ──────────────────────────────────────────────────────────────
Write-Host "바이너리 검증 중..." -ForegroundColor Cyan

$linuxPkg = Join-Path $BuildDir "node_modules\@img\sharp-linux-x64"
if (Test-Path $linuxPkg) {
    Write-Host "  ✅ @img/sharp-linux-x64 확인" -ForegroundColor Green
} else {
    Write-Host "  ❌ @img/sharp-linux-x64 없음!" -ForegroundColor Red
    Get-ChildItem (Join-Path $BuildDir "node_modules\@img") -ErrorAction SilentlyContinue |
        ForEach-Object { Write-Host "       $($_.Name)" -ForegroundColor Red }
    Set-Location $ScriptDir
    exit 1
}

$libvipsPkg = Join-Path $BuildDir "node_modules\@img\sharp-libvips-linux-x64"
if (Test-Path $libvipsPkg) {
    Write-Host "  ✅ @img/sharp-libvips-linux-x64 확인" -ForegroundColor Green
} else {
    Write-Host "  ❌ @img/sharp-libvips-linux-x64 없음!" -ForegroundColor Red
    Get-ChildItem (Join-Path $BuildDir "node_modules\@img") -ErrorAction SilentlyContinue |
        ForEach-Object { Write-Host "       $($_.Name)" -ForegroundColor Red }
    Set-Location $ScriptDir
    exit 1
}

# ── 불필요 파일 제거 ───────────────────────────────────────────────────────────
$RemoveTargets = @(
    "node_modules\.package-lock.json",
    "node_modules\.cache"
)
foreach ($target in $RemoveTargets) {
    $fullPath = Join-Path $BuildDir $target
    if (Test-Path $fullPath) {
        Remove-Item -Recurse -Force $fullPath
    }
}

# ── ZIP 압축 ───────────────────────────────────────────────────────────────────
$ZipPath = Join-Path $ScriptDir $OutputZip
if (Test-Path $ZipPath) {
    Remove-Item -Force $ZipPath
}

Write-Host "ZIP 파일 생성: $ZipPath" -ForegroundColor Cyan

# Node.js로 Unix 경로(/) zip 생성 → Compress-Archive 백슬래시 문제 해결
node "$ScriptDir\zip.mjs" "$BuildDir" "$ZipPath"
if ($LASTEXITCODE -ne 0) {
    Write-Error "ZIP 생성 실패"
    Set-Location $ScriptDir
    exit 1
}

$ZipSize = (Get-Item $ZipPath).Length / 1MB
Write-Host ""
Write-Host "=== 빌드 완료 ===" -ForegroundColor Green
Write-Host "출력: $ZipPath ($([math]::Round($ZipSize, 2)) MB)" -ForegroundColor Green
Write-Host ""
Write-Host "Lambda 배포 시 주의사항:"                                  -ForegroundColor Yellow
Write-Host "  - 런타임  : Node.js 24.x"                               -ForegroundColor Yellow
Write-Host "  - 핸들러  : index.handler"                              -ForegroundColor Yellow
Write-Host "  - 메모리  : 512MB 이상 권장"                            -ForegroundColor Yellow
Write-Host "  - 타임아웃: 30초"                                        -ForegroundColor Yellow
Write-Host "  - 리전    : us-east-1 (Lambda@Edge 필수)"               -ForegroundColor Yellow

Set-Location $ScriptDir
