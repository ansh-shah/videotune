@echo off
rem Double-click on Windows to update VideoTune to the latest GitHub release.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0update\update.ps1" & pause & exit /b
