@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo Esto BORRA la base de prueba y sus datos (la tabla vuelve a su estado inicial la proxima vez).
set /p R=Escribe SI para continuar: 
if /i not "%R%"=="SI" exit /b 0
docker compose down -v
echo Base de prueba borrada.
pause
