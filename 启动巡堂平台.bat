@echo off
chcp 65001 >nul
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js is not installed. Please install Node.js 20 or 22 LTS from https://nodejs.org/zh-cn
  pause
  exit /b 1
)
node start.js
pause
