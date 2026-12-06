-- Te convierte en administrador de plataforma (cambia el correo por el tuyo).
-- Ejecutar despues de la migracion 20261123010000_tenants_giros_platform.sql
insert into public.platform_admins (user_id)
select id from auth.users where email = 'alfonsosanch123@gmail.com';
