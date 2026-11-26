@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo   [错误] 没有找到 Node.js。
  echo   请先安装 Node.js 20 或更高版本：https://nodejs.org
  echo.
  pause
  exit /b 1
)

node bin\serve.mjs
if errorlevel 1 (
  echo.
  echo   启动失败，退出码 %errorlevel%。
  pause
)
