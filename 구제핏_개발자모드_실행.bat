@echo off
chcp 65001 >nul
title GUJEFIT - Developer Mode

rem 프로젝트 폴더 자동 이동
if exist "%~dp0package.json" cd /d "%~dp0" & goto :READY_DIR
if exist "%~dp0오픈마켓\package.json" cd /d "%~dp0오픈마켓" & goto :READY_DIR

echo [오류] 구제핏 프로젝트 폴더에서 package.json 파일을 찾을 수 없습니다.
pause
exit /b 1

:READY_DIR
echo ==============================================================
echo   구제핏 GUJEFIT 오픈마켓 AI 웹 스튜디오 - 개발자모드 실행
echo ==============================================================
echo.

if exist ".env" goto :CHECK_MODULES
if exist ".env.example" echo [준비] .env 기본 설정 파일을 자동 생성합니다... & copy /Y ".env.example" ".env" >nul

:CHECK_MODULES
if exist "node_modules" goto :CLEAN_PORTS
echo [설치] 최초 패키지 설치를 진행합니다...
call npm install
if errorlevel 1 goto :INSTALL_FAIL

:CLEAN_PORTS
for /f "tokens=5" %%p in ('netstat -aon ^| findstr ":4000 :5173" ^| findstr "LISTENING"') do if not "%%p"=="0" taskkill /F /PID %%p >nul 2>&1

echo 서버 준비 완료 즉시 웹 브라우저가 자동으로 열립니다. 종료하려면 이 창을 닫으세요.
echo.
node scripts/dev.mjs --open

echo.
echo 서버가 종료되었습니다.
pause
exit /b 0

:INSTALL_FAIL
echo [오류] 패키지 설치에 실패했습니다. Node.js 설치 상태를 확인해 주세요.
pause
exit /b 1
