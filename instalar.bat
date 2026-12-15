@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo ============================================
echo   Instalacion del bot de soporte (laptop)
echo ============================================
echo.
where node >nul 2>nul
if errorlevel 1 (
  echo [X] Node.js no esta instalado. Instala la version LTS desde https://nodejs.org y vuelve a ejecutar este archivo.
  pause
  exit /b 1
)
for /f "delims=" %%v in ('node -v') do echo [OK] Node.js %%v
echo.
echo [1/4] Instalando dependencias (npm install)...
call npm install --no-audit --no-fund
if errorlevel 1 goto error
echo.
echo [2/4] Compilando SQLite para Windows...
call npm rebuild better-sqlite3
if errorlevel 1 goto error
echo.
echo [3/4] Descargando el Chrome que usa WhatsApp (unos 150 MB)...
call npx puppeteer browsers install chrome
if errorlevel 1 goto error
echo.
echo [4/4] Ejecutando pruebas...
call npm test
if errorlevel 1 goto error
echo.
echo ============================================
echo   LISTO. Todo instalado correctamente.
echo   OJO: no inicies el bot mientras el de la PC
echo   del trabajo este encendido (responderian dos).
echo ============================================
pause
exit /b 0
:error
echo.
echo [X] Algo fallo. Copia lo que sale arriba y pegaselo a Claude.
pause
exit /b 1
