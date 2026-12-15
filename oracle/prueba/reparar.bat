@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo Reparando la base de prueba...
echo ===== REPARACION ===== > reparacion.txt
docker exec -i oracle11-prueba bash -c "sqlplus -s / as sysdba" < init\zz-reparar.sql.txt >> reparacion.txt 2>&1
docker exec -i oracle11-prueba bash -c "sqlplus -s / as sysdba @/container-entrypoint-initdb.d/01-crear-bd-prueba.sql </dev/null" >> reparacion.txt 2>&1
echo ===== ESTADO ===== >> reparacion.txt
docker exec -i oracle11-prueba bash -c "sqlplus -s / as sysdba" < init\zz-diagnostico.sql.txt >> reparacion.txt 2>&1
echo.
echo Probando desde el bot...
cd /d "%~dp0..\.."
call npm run oracle -- consultar tapeo_fallido numero_tarjeta=1000000001
echo.
echo Listo. Avisale a Claude.
pause
