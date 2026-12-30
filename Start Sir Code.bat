@echo off
title Sir Code launcher
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0start-sircode.ps1"
if errorlevel 1 (
    echo.
    echo Sir Code could not be started. Read the message above.
    pause
)
