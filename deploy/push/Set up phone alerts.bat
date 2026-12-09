@echo off
rem Phone alerts: sets up the push service on your Cloudflare account. Double-click to run.
cd /d "%~dp0\..\.."
where node >nul 2>nul || (echo Node is not installed. Get the LTS from https://nodejs.org, then double-click this again. & pause & exit /b 1)
node deploy\push\setup.mjs %*
pause
