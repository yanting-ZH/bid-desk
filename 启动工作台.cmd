@echo off
setlocal
cd /d "%~dp0"
if not exist "dist\index.html" (
  call npm.cmd run build
  if errorlevel 1 goto failed
)
node server/launch.mjs
if errorlevel 1 goto failed
if /i not "%~1"=="--no-open" start "" "http://127.0.0.1:3000/"
exit /b 0

:failed
if /i not "%~1"=="--no-open" pause
exit /b 1
