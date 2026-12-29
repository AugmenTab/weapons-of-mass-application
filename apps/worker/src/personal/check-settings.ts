import { readSettings, SettingsError } from './settings';
import { readWorkSettings, WorkSettingsError } from './work-settings';

/** Whether the files in a folder are ones that a run accepts. Used by `admin set-settings` and `set-work`. */
try {
  readSettings(process.argv[2]!);
  readWorkSettings(process.argv[2]!);
} catch (e) {
  process.stderr.write(
    e instanceof SettingsError || e instanceof WorkSettingsError
      ? e.message
      : 'the settings could not be read',
  );
  process.exitCode = 1;
}
