@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo Iniciando el bot de soporte... (Ctrl+C para detener)
call npm run dev
pause
