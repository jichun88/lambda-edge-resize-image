#!/usr/bin/env bash
# Lambda@Edge용 sharp 빌드 스크립트 (Windows Git Bash / Linux / macOS)
# sharp 0.33+는 @img/sharp-linux-x64 패키지로 바이너리를 분리합니다.

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BUILD_DIR="$SCRIPT_DIR/dist"
OUTPUT_ZIP="${1:-lambda-edge-sharp.zip}"

echo "=== Lambda@Edge Sharp 빌드 시작 (Node.js 24) ==="

# ── npm 실행 경로 해결 (Git Bash + Anaconda 환경 충돌 대응) ───────────────────
# Git Bash에서는 Windows npm의 실제 경로를 직접 찾아서 사용합니다.
find_npm() {
    # 1순위: PATH에서 npm.cmd (Windows npm)
    if command -v npm.cmd &>/dev/null; then
        echo "npm.cmd"
        return
    fi
    # 2순위: Node.js 기본 설치 경로
    local win_npm
    win_npm="$(cmd.exe /c "where npm" 2>/dev/null | head -1 | tr -d '\r')" || true
    if [[ -n "$win_npm" ]]; then
        # Windows 경로를 Unix 경로로 변환
        echo "$(cygpath -u "$win_npm" 2>/dev/null || echo "$win_npm")"
        return
    fi
    # 3순위: 일반 npm
    echo "npm"
}

NPM="$(find_npm)"
echo "npm 경로: $NPM"

# ── 기존 빌드 정리 ─────────────────────────────────────────────────────────────
rm -rf "$BUILD_DIR"
mkdir -p "$BUILD_DIR"

# 소스 파일 복사
cp "$SCRIPT_DIR/package.json" "$BUILD_DIR/"
cp "$SCRIPT_DIR/index.mjs"    "$BUILD_DIR/"

cd "$BUILD_DIR"

# ── 패키지 설치 (@img/sharp-linux-x64 강제 포함) ──────────────────────────────
echo "패키지 설치 중 (linux/x64 바이너리 포함)..."
"$NPM" install --omit=dev --include=optional --force

# ── Windows/macOS 바이너리 제거 (zip 용량 절약) ────────────────────────────────
echo "불필요한 플랫폼 바이너리 제거 중..."
for pkg in \
    "node_modules/@img/sharp-win32-x64" \
    "node_modules/@img/sharp-win32-ia32" \
    "node_modules/@img/sharp-darwin-x64" \
    "node_modules/@img/sharp-darwin-arm64" \
    "node_modules/@img/sharp-linux-arm64" \
    "node_modules/@img/sharp-linux-arm" \
    "node_modules/@img/sharp-libvips-win32-x64" \
    "node_modules/@img/sharp-libvips-darwin-x64" \
    "node_modules/@img/sharp-libvips-darwin-arm64" \
    "node_modules/@img/sharp-libvips-linux-arm64" \
    "node_modules/@img/sharp-libvips-linux-arm"
do
    if [[ -d "$BUILD_DIR/$pkg" ]]; then
        rm -rf "$BUILD_DIR/$pkg"
        echo "  제거: $pkg"
    fi
done

# ── 바이너리 검증 ──────────────────────────────────────────────────────────────
echo "바이너리 검증 중..."
if [[ -d "$BUILD_DIR/node_modules/@img/sharp-linux-x64" ]]; then
    echo "  ✅ @img/sharp-linux-x64 확인"
else
    echo "  ❌ linux/x64 바이너리를 찾을 수 없습니다!"
    echo "     @img 내용:"
    ls "$BUILD_DIR/node_modules/@img/" 2>/dev/null || echo "     (@img 폴더 없음)"
    exit 1
fi

if [[ -d "$BUILD_DIR/node_modules/@img/sharp-libvips-linux-x64" ]]; then
    echo "  ✅ @img/sharp-libvips-linux-x64 확인"
else
    echo "  ❌ libvips linux/x64 패키지를 찾을 수 없습니다!"
    echo "     @img 내용:"
    ls "$BUILD_DIR/node_modules/@img/" 2>/dev/null
    exit 1
fi

# ── 불필요 파일 제거 ───────────────────────────────────────────────────────────
rm -f  "$BUILD_DIR/node_modules/.package-lock.json"
rm -rf "$BUILD_DIR/node_modules/.cache"

# ── ZIP 압축 ───────────────────────────────────────────────────────────────────
ZIP_PATH="$SCRIPT_DIR/$OUTPUT_ZIP"
rm -f "$ZIP_PATH"

echo "ZIP 파일 생성: $ZIP_PATH"

# Node.js로 Unix 경로(/) zip 생성 → Windows Compress-Archive 백슬래시 문제 해결
node "$SCRIPT_DIR/zip.mjs" "$BUILD_DIR" "$ZIP_PATH"

ZIP_SIZE=$(du -sh "$ZIP_PATH" | cut -f1)
echo ""
echo "=== 빌드 완료 ==="
echo "출력: $ZIP_PATH ($ZIP_SIZE)"
echo ""
echo "Lambda 배포 시 주의사항:"
echo "  - 런타임  : Node.js 24.x"
echo "  - 핸들러  : index.handler"
echo "  - 메모리  : 512MB 이상 권장"
echo "  - 타임아웃: 30초"
echo "  - 리전    : us-east-1 (Lambda@Edge 필수)"

cd "$SCRIPT_DIR"
