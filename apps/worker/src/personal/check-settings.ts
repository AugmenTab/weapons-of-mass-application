import { readSettings, SettingsError } from './settings';

/** Whether the discovery.json in a folder is one that a run accepts. Used by `admin set-settings`. */
try {
  readSettings(process.argv[2]!);
} catch (e) {
  process.stderr.write(e instanceof SettingsError ? e.message : 'the settings could not be read');
  process.exitCode = 1;
}
