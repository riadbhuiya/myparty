@echo off
cd /d "%~dp0.."
where node >nul 2>nul || (echo Install Node.js 20+ from https://nodejs.org & pause & exit /b 1)
if not exist node_modules call npm install
if not exist .env copy .env.example .env >nul
call npm run dev
pause
