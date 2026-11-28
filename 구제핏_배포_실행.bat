@echo off
chcp 65001 >nul
title GUJEFIT (구제핏) - 원클릭 실서비스 배포 (www.gujefit.com)
cd /d "%~dp0"

echo.
echo ==================================================================
echo   GUJEFIT (구제핏) - GitHub 푸시 및 www.gujefit.com 자동 배포
echo ==================================================================
echo.

where git >nul 2>nul
if errorlevel 1 goto NO_GIT

where npm >nul 2>nul
if errorlevel 1 goto NO_NPM

echo [1/4] TypeScript 타입 검사 및 프로덕션 빌드 사전 검증 중...
call npm run typecheck
if errorlevel 1 goto BUILD_FAIL

call npm run build
if errorlevel 1 goto BUILD_FAIL
echo       - 타입 검사 및 빌드 통과!
echo.

echo [2/4] 변경 파일 확인 중...
git status -s
echo.

set "COMMIT_MSG="
set /p "COMMIT_MSG=커밋 메시지를 입력하세요 (그냥 Enter 시 날짜·시각 자동 입력): "
if "%COMMIT_MSG%"=="" goto DEFAULT_MSG
goto DO_COMMIT

:DEFAULT_MSG
for /f %%i in ('powershell -NoProfile -Command "Get-Date -Format yyyy-MM-dd_HH:mm"') do set "NOW_TS=%%i"
set "COMMIT_MSG=deploy: gujefit update %NOW_TS%"

:DO_COMMIT
echo.
echo [3/4] Git 스테이징 및 커밋 진행 중...
git add -A
git diff --cached --quiet
if errorlevel 1 goto RUN_COMMIT
echo       - 새로 커밋할 변경 사항이 없습니다. 기존 커밋을 바로 푸시합니다.
goto DO_PUSH

:RUN_COMMIT
git commit -m "%COMMIT_MSG%"
if errorlevel 1 goto GIT_FAIL

:DO_PUSH
echo.
echo [4/4] GitHub (origin main) 으로 푸시 중...
git push origin main
if errorlevel 1 goto PUSH_FAIL

echo.
echo ==================================================================
echo   [완료] GitHub 푸시가 완료되었습니다!
echo   Railway가 변경 사항을 감지해 www.gujefit.com 을 자동 재배포합니다.
echo.
echo   - 실서비스 주소 : https://www.gujefit.com
echo   - 상태 진단 URL : https://www.gujefit.com/api/health
echo   - 보통 1~2분 내 반영됩니다.
echo ==================================================================
echo.
pause
exit /b 0

:NO_GIT
echo [오류] Git 이 설치되어 있지 않습니다.
pause
exit /b 1

:NO_NPM
echo [오류] Node.js / npm 이 설치되어 있지 않습니다.
pause
exit /b 1

:BUILD_FAIL
echo.
echo [배포 중단] 타입 검사 또는 빌드에 오류가 있습니다!
echo 깨진 코드가 실서비스에 올라가지 않도록 배포를 중단했습니다.
echo 위 오류 메시지를 확인해 주세요.
echo.
pause
exit /b 1

:GIT_FAIL
echo.
echo [오류] Git 커밋 중 문제가 발생했습니다.
pause
exit /b 1

:PUSH_FAIL
echo.
echo [오류] GitHub 푸시에 실패했습니다.
echo 네트워크 상태 또는 원격 변경 사항(git pull --rebase origin main)을 확인해 주세요.
echo.
pause
exit /b 1
