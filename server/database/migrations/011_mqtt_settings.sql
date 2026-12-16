-- Migration 011: MQTT for devices on the farm LAN (SAD section 10.1, roadmap R3).
-- The server connects to the broker in hw.mqtt_url (empty: MQTT off). hw.mqtt_broker = 1 runs the built-in broker in the
-- server process on hw.mqtt_broker_port; devices then sign in with hw.mqtt_user / hw.mqtt_password. Set in the server
-- console (Hardware > MQTT, PUT /api/hw/mqtt). Safe to run again.

INSERT IGNORE INTO `sys_settings` (`setting_key`, `setting_value`, `description`) VALUES
  ('hw.mqtt_url', '', 'MQTT broker the server connects to, mqtt://host:1883; empty = MQTT off'),
  ('hw.mqtt_user', '', 'MQTT user name (server and devices, also for the built-in broker)'),
  ('hw.mqtt_password', '', 'MQTT password; never shown on a screen'),
  ('hw.mqtt_broker', '0', 'Run the built-in MQTT broker (1) or not (0)'),
  ('hw.mqtt_broker_port', '1883', 'Port of the built-in MQTT broker');
