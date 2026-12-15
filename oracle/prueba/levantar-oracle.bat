@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo ============================================
echo   Oracle 11g XE de PRUEBA
echo ============================================
docker info >nul 2>nul
if errorlevel 1 (
  echo [X] Docker no esta corriendo. Abre Docker Desktop, espera a que diga "Engine running" y vuelve a ejecutar este archivo.
  pause
  exit /b 1
)
echo [1/3] Levantando Oracle (la primera vez descarga ~1 GB y tarda varios minutos)...
docker compose up -d
if errorlevel 1 goto error
echo.
echo [2/3] Esperando a que la base este lista...
:esperar
docker logs oracle11-prueba 2>&1 | findstr /C:"DATABASE IS READY TO USE" >nul
if errorlevel 1 (
  timeout /t 10 /nobreak >nul
  echo    ...todavia iniciando
  goto esperar
)
echo [OK] Base lista.
echo.
echo [3/3] Probando la conexion del bot...
cd /d "%~dp0..\.."
call npm run oracle -- probar
if errorlevel 1 goto error
call npm run oracle -- consultar tapeo_fallido numero_tarjeta=1000000001
echo.
echo ============================================
echo   LISTO. Oracle de prueba en localhost:1521/XE
echo   Usuario del bot: BOT_SOPORTE / Prueba123
echo ============================================
pause
exit /b 0
:error
echo.
echo [X] Algo fallo. Copia lo que sale arriba y pegaselo a Claude.
pause
exit /b 1
