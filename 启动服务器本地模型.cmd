@echo off
setlocal
cd /d "%~dp0"
if exist ".data\runtime\node.exe" set "PATH=%CD%\.data\runtime;%PATH%"
node scripts\workstation.mjs open
if errorlevel 1 pause
