@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo Revisando la base de prueba...
echo ===== LOG DEL CONTENEDOR ===== > diagnostico.txt
docker logs oracle11-prueba >> diagnostico.txt 2>&1
echo. >> diagnostico.txt
echo ===== ESTADO ANTES ===== >> diagnostico.txt
docker exec -i oracle11-prueba bash -c "sqlplus -s / as sysdba" < init\zz-diagnostico.sql.txt >> diagnostico.txt 2>&1
echo. >> diagnostico.txt
echo ===== RE-EJECUTANDO EL SCRIPT ===== >> diagnostico.txt
docker exec -i oracle11-prueba bash -c "sqlplus -s / as sysdba @/container-entrypoint-initdb.d/01-crear-bd-prueba.sql </dev/null" >> diagnostico.txt 2>&1
echo. >> diagnostico.txt
echo ===== ESTADO DESPUES ===== >> diagnostico.txt
docker exec -i oracle11-prueba bash -c "sqlplus -s / as sysdba" < init\zz-diagnostico.sql.txt >> diagnostico.txt 2>&1
echo.
echo Listo. Se genero oracle\prueba\diagnostico.txt  -  avisale a Claude.
pause
