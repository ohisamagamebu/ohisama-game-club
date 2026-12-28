INSERT INTO system_settings (key, value)
VALUES ('emergency_stop', '{"enabled": false}'::jsonb)
ON CONFLICT (key) DO NOTHING;
