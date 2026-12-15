@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo ============================================
echo   Cargando tablas de prueba (TARJETAS, MOVIMIENTOS, RECARGAS_VIRTUALES)
echo   OJO: borra y vuelve a crear las tablas de prueba.
echo ============================================
docker compose up -d >nul 2>nul
:esperar
docker logs oracle11-prueba 2>&1 | findstr /C:"DATABASE IS READY TO USE" >nul
if errorlevel 1 (
  timeout /t 10 /nobreak >nul
  echo    ...esperando a Oracle
  goto esperar
)
docker exec -i -e NLS_LANG=AMERICAN_AMERICA.AL32UTF8 oracle11-prueba bash -c "sqlplus -s / as sysdba" < init\zz-reparar.sql.txt > carga.txt 2>&1
docker exec -i -e NLS_LANG=AMERICAN_AMERICA.AL32UTF8 oracle11-prueba bash -c "sqlplus -s / as sysdba @/container-entrypoint-initdb.d/02-tablas-recaudo.sql </dev/null" >> carga.txt 2>&1
type carga.txt | findstr /V /C:"1 row created." /C:"PL/SQL procedure successfully completed."
echo.
echo Listo. Ahora ejecuta probar-escenarios.bat
pause
