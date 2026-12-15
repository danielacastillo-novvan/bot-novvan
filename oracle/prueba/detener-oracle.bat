@echo off
chcp 65001 >nul
cd /d "%~dp0"
docker compose stop
echo Oracle de prueba detenido (los datos se conservan).
pause
