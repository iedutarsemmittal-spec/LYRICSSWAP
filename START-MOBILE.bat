@echo off
cd /d "%~dp0"
echo ==========================================
echo   LyricSwap - Mobile / Same Wi-Fi launcher
echo ==========================================
echo.
echo Phone ko isi Wi-Fi se connect karein, phir browser me ye kholein:
echo.
powershell -NoProfile -Command "Get-NetIPAddress -AddressFamily IPv4 | Where-Object { $_.IPAddress -notlike '127.*' -and $_.IPAddress -notlike '169.254.*' } | ForEach-Object { '   http://' + $_.IPAddress + ':8787' }"
echo.
echo (Agar phone par na khule to Windows Firewall me port 8787 allow karein.)
echo.
echo Server start ho raha hai... band karne ke liye Ctrl+C dabayein.
echo.
node server/index.js
pause
