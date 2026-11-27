@echo off
setlocal EnableExtensions
chcp 65001 >nul
cd /d "%~dp0"

rem 双击时 %cmdcmdline% 里会带脚本路径；从终端里敲就正好是 %COMSPEC% 本身。
rem 先把两边的引号去掉再比，免得 cmd 把内层引号当成语法。
set "CMDLINE=%cmdcmdline%"
set "CMDLINE=%CMDLINE:"=%"
set "SHELL=%COMSPEC:"=%"
set "FROM_EXPLORER="
if /i not "%CMDLINE%"=="%SHELL%" set "FROM_EXPLORER=1"

where node >nul 2>nul
if errorlevel 1 (
  echo   [没找到 Node.js] 发布会台需要 Node.js 20+：https://nodejs.org/zh-cn/download
  if defined FROM_EXPLORER pause
  exit /b 1
)

node bin\stop.mjs %*
set "CODE=%errorlevel%"
if not "%CODE%"=="0" (
  if defined FROM_EXPLORER pause
)
exit /b %CODE%
