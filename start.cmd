@echo off
rem Локальный запуск «Сразу»: запускает статический сервер на порту 8765.
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js не найден. Установите его с https://nodejs.org и повторите запуск.
  pause
  exit /b 1
)
start "" http://localhost:8765
node server.js 8765
