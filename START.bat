@echo off
cd /d "%~dp0"
echo Starting LyricSwap...
start "" "http://localhost:8787"
node server/index.js
pause
