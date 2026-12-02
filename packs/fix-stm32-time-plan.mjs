#!/usr/bin/env node
// STM32 Time library pack repair: the real GCC-built objects are already in
// the packs (obj/Time/{DateStrings,Time}.cpp.o) but plan.artifacts.objects was
// never declared, so the browser linker could not resolve setTime/hour/etc.
// Add the REAL present object paths to the plan from the pack itself; no new
// bytes, no invented flags, no upstream edits. Re-serialize deterministically
// and verify offline.
import fs from 'node:fs';
import crypto from 'node:crypto';
import { deserializePack, serializePack, verifyPackBuffer, planBytes, sha256 } from './pack-format.mjs';

const PACKS = [
  'dist/packs100/stm32/stm32-genf1-bluepill-f103c8/time/1.6.1/5509950b/pack.tar.br',
  'dist/packs100/stm32/stm32-nucleo64-nucleo-f411re/time/1.6.1/7cea0993/pack.tar.br',
];
for (const p of PACKS) {
  const f = deserializePack(fs.readFileSync(p));
  if (f.plan.artifacts?.objects?.length) { console.log('already declared', p); continue; }
  const objects = Object.keys(f.files).filter((x) => /^obj\//.test(x) && /\.o$/.test(x)).sort();
  if (!objects.length) throw new Error(`${p}: no real objects present`);
  const plan = { ...f.plan, artifacts: { ...(f.plan.artifacts ?? {}), objects } };
  const meta = { ...f.meta, files: { ...f.meta.files } };
  delete meta.files['meta.json'];
  meta.files['plan.json'] = sha256(planBytes(plan));
  const buf = serializePack({ meta, plan, files: f.files });
  const v = verifyPackBuffer(buf, { expectedFlagsHash: f.meta.flagsHash });
  if (!v.ok) throw new Error(`${p}: ${v.errors.join('; ')}`);
  fs.writeFileSync(p, buf);
  console.log('patched', p, objects, sha256(buf).slice(0, 16));
}
