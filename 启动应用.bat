@echo off
chcp 65001 >nul
cd /d "%~dp0"
set ELECTRON_RUN_AS_NODE=
echo 正在启动 远程文件管家 ...
call npm run dev
pause
