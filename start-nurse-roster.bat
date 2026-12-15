@echo off
chcp 65001 >nul
title Smart Nurse Roster System (RN & PN - 12h D/N)
cd /d "%~dp0"

echo ==============================================================
echo   Smart Nurse Roster System (RN / PN ^| D 07:00-19:00, N 19:00-07:00)
echo   Standalone Zero-Dependency Edition (พร้อมรันทันทีไม่ต้องต่อเน็ต)
echo ==============================================================
echo กำลังเปิดเซิร์ฟเวอร์ที่ http://localhost:3210 ...
node server.js
pause
