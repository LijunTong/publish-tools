@echo off
setlocal EnableExtensions
chcp 65001 >nul
cd /d "%~dp0"
title publish-tools

rem 双击运行时窗口会在退出后一闪而过，需要 pause；从终端里敲就不要停在这里
rem 双击时 %cmdcmdline% 里会带脚本路径；从终端里敲就正好是 %COMSPEC% 本身。
rem 先把两边的引号去掉再比，免得 cmd 把内层引号当成语法。
set "CMDLINE=%cmdcmdline%"
set "CMDLINE=%CMDLINE:"=%"
set "SHELL=%COMSPEC:"=%"
set "FROM_EXPLORER="
if /i not "%CMDLINE%"=="%SHELL%" set "FROM_EXPLORER=1"

set "NODE="
for /f "delims=" %%i in ('where node 2^>nul') do if not defined NODE set "NODE=%%i"

rem PATH 里没有就挨个试常见安装位置（官方安装包 / nvm-windows / Volta / scoop / choco）
if not defined NODE call :probe "C:\Program Files\nodejs\node.exe"
if not defined NODE call :probe "C:\Program Files (x86)\nodejs\node.exe"
if not defined NODE call :probe "%LOCALAPPDATA%\Programs\nodejs\node.exe"
if not defined NODE call :probe "%LOCALAPPDATA%\Volta\bin\node.exe"
if not defined NODE call :probe "%USERPROFILE%\scoop\shims\node.exe"
if not defined NODE call :probe "%ProgramData%\chocolatey\bin\node.exe"
if not defined NODE call :probe "%APPDATA%\nvm\nodejs\node.exe"

if not defined NODE (
  echo.
  echo   [没找到 Node.js]
  echo   发布台需要 Node.js 20 或更高版本，装完再双击一次：
  echo   https://nodejs.org/zh-cn/download
  echo.
  if defined FROM_EXPLORER pause
  exit /b 1
)

rem 版本太低时直接说清楚，别让它跑到一半报语法错误
for /f "delims=" %%v in ('"%NODE%" -p "process.versions.node" 2^>nul') do set "NODEVER=%%v"
"%NODE%" -e "process.exit(Number(process.versions.node.split('.')[0])>=20?0:1)" >nul 2>nul
if errorlevel 1 (
  echo.
  echo   [Node.js 版本太低：%NODEVER%]
  echo   发布台要求 20 或更高版本，请升级后重试：https://nodejs.org/zh-cn/download
  echo   Node 在：%NODE%
  echo.
  if defined FROM_EXPLORER pause
  exit /b 1
)

rem 参数会原样传下去：start.cmd --port 5300 --no-open
"%NODE%" bin\serve.mjs %*
set "CODE=%errorlevel%"
if not "%CODE%"=="0" (
  echo.
  echo   启动失败，退出码 %CODE%。完整原因看上面的输出。
  echo.
  if defined FROM_EXPLORER pause
)
exit /b %CODE%

:probe
if defined NODE exit /b 0
if exist %1 set "NODE=%~1"
exit /b 0
