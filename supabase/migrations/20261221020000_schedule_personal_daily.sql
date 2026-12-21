-- UTC, corresponding to 16:30 and 22:30 in Taipei.
select cron.schedule('duangu-daily','30 8,14 * * *',$task$
select net.http_post(
 url:='https://hkqfdysmmkbxmwlketau.supabase.co/functions/v1/duangu-daily',
 headers:=jsonb_build_object('Content-Type','application/json','x-schedule',
   (select decrypted_secret from vault.decrypted_secrets where name='duangu_schedule_key')),
 body:='{"action":"run"}'::jsonb,timeout_milliseconds:=120000) as id;
$task$);
