-- Usuarios de la base de PRUEBA (se ejecuta como SYS la primera vez que se crea la base).
--   RECAUDO_PRUEBA = dueño de las tablas (como el esquema real del recaudo)
--   BOT_SOPORTE    = usuario del bot, con permisos mínimos (los da 02-tablas-recaudo.sql)
-- Las tablas y los datos están en 02-tablas-recaudo.sql.
CREATE USER RECAUDO_PRUEBA IDENTIFIED BY Prueba123 DEFAULT TABLESPACE USERS QUOTA UNLIMITED ON USERS;
GRANT CREATE SESSION, CREATE TABLE, CREATE VIEW, CREATE SEQUENCE TO RECAUDO_PRUEBA;
CREATE USER BOT_SOPORTE IDENTIFIED BY Prueba123 DEFAULT TABLESPACE USERS;
GRANT CREATE SESSION TO BOT_SOPORTE;
