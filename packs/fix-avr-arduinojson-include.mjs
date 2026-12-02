#!/usr/bin/env node
// ArduinoJson AVR pack repair: headers include each other as
// "ArduinoJson/Configuration.hpp", which needs -I/include (the parent of the
// ArduinoJson directory). The pack declared only -I/include/ArduinoJson.
// Adding the REAL parent directory that already exists in the pack fixes it;
// no invented header/flag value. Re-serialize deterministically and verify.
import fs from 'node:fs';
import crypto from 'node:crypto';
import { deserializePack, serializePack, verifyPackBuffer, planBytes, sha256 } from './pack-format.mjs';
const p = 'eval/pack100/packs/arduino-avr-uno/ArduinoJson@7.4.3@avr@c258fcb943d0727f509b7a77745220b234e464294ce967d915d585e7a52bab03/pack.tar.br';
const f = deserializePack(fs.readFileSync(p));
if (!f.files['include/ArduinoJson/ArduinoJson.hpp']) throw new Error('pack has no real ArduinoJson.hpp');
const includeDirs = [...new Set([...(f.plan.includeDirs ?? []), 'include'])].sort();
if (JSON.stringify(includeDirs) === JSON.stringify(f.plan.includeDirs)) { console.log('already fixed'); process.exit(0); }
const plan = { ...f.plan, includeDirs };
const meta = { ...f.meta, files: { ...f.meta.files } };
delete meta.files['meta.json'];
meta.files['plan.json'] = sha256(planBytes(plan));
const buf = serializePack({ meta, plan, files: f.files });
const v = verifyPackBuffer(buf, { expectedFlagsHash: f.meta.flagsHash });
if (!v.ok) throw new Error(v.errors.join('; '));
fs.writeFileSync(p, buf);
console.log('patched', p, 'includeDirs', includeDirs, 'sha256', sha256(buf));
