// Portable local tool/core path helpers for Node scripts (avoids hardcoding /home/<user>).
import os from 'node:os';
import path from 'node:path';

export const HOME_DIR = os.homedir();
export const ARDUINO_DATA = process.env.ARDUINO_DATA_DIR
  ?? path.join(HOME_DIR, '.arduino15');
export const ARDUINO_CLI = process.env.ARDUINO_CLI ?? 'arduino-cli';
export const LLD = process.env.LLD ?? 'ld.lld';
export const SKETCHBOOK_DIR = process.env.ARDUINO_SKETCHBOOK_DIR
  ?? path.join(HOME_DIR, 'Arduino');
