@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo ============================================
echo   Actualizacion del bot de soporte (PC)
echo   No toca tu .env, la sesion de WhatsApp ni la carpeta data.
echo ============================================
echo.
echo IMPORTANTE: el bot debe estar DETENIDO (Ctrl+C en su ventana).
pause
echo.
echo [1/3] Instalando dependencias nuevas (npm install)...
set PUPPETEER_SKIP_DOWNLOAD=true
call npm install --no-audit --no-fund
if errorlevel 1 goto error
echo.
echo [2/3] Compilando SQLite para Windows...
call npm rebuild better-sqlite3
if errorlevel 1 goto error
echo.
echo [3/3] Ejecutando pruebas...
call npm test
if errorlevel 1 goto error
echo.
echo ============================================
echo   LISTO. Ahora revisa el .env (ver env-nuevas-variables.txt)
echo   y vuelve a iniciar el bot con iniciar.bat
echo ============================================
pause
exit /b 0
:error
echo.
echo [X] Algo fallo. Copia lo que sale arriba y pegaselo a Claude.
pause
exit /b 1
