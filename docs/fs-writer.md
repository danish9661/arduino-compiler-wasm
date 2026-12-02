# FS writer — real LittleFS **and** SPIFFS images in the browser

Status: **slice complete, not L2/ready**. This document covers only the
filesystem image writer; it makes no claim about firmware byte-parity or a
green board cell.

## 1. What the tools actually do

Arduino-ESP32 does **not** build the filesystem image during sketch compile.
The core ships two host tools, invoked by the IDE's "Build FS"/upload path:

| Tool | Official host binary | Exact pinned source | CLI |
|---|---|---|---|
| `mklittlefs` | `~/.arduino15/packages/esp32/tools/mklittlefs/4.0.2-db0513a/mklittlefs` (`mklittlefs ver. 4.0.2`, `Build configuration name: arduino`, `LFS_NAME_MAX=255`) | [earlephilhower/mklittlefs@4.0.2](https://github.com/earlephilhower/mklittlefs/releases/tag/4.0.2), commit `db0513ade5d4ffb757b0529ce277d0be93e4e46a`, tarball sha256 `a6a6de72f9d3dbd943f0c52e206355f3a8be82244bdf4e9b5e8333fb6bddb3cb`; submodule `littlefs` commit `d01280e64934a09ba16cac60cf9d3a37e228bb66` ([littlefs-project/littlefs](https://github.com/littlefs-project/littlefs), `LFS_VERSION 0x00020009` = v2.9.0), tarball sha256 `0bb99817c5dcb838319cc4e4a7e711f933d45cdb51de4983de837c19dcf3b565` | `mklittlefs -c <data> -s <bytes> -b 4096 -p 256 <image>` |
| `mkspiffs` | `~/.arduino15/packages/esp32/tools/mkspiffs/0.2.3/mkspiffs` (`mkspiffs ver. 0.2.3`, `SPIFFS ver. 0.3.7-5-gf5e26c4`, `-DSPIFFS_OBJ_META_LEN=4`) | [igrr/mkspiffs@0.2.3](https://github.com/igrr/mkspiffs/releases/tag/0.2.3), commit `4d409ec48385e17746c9b406d858b16c7511f03b`, tarball sha256 `6902c5fb1fecc08c044cd0b38a014beca5b010ee90f64a1048ed11e3ec6d2b8a`; submodule `pellepl/spiffs` commit `f5e26c4e933189593a71c6b82cda381a7b21e41c`, tarball sha256 `2088c854bf72b6681f4f01f54c6da318772b95f7aaf7f44e93270bff72aded38` | `mkspiffs -c <data> -s <bytes> -b 4096 -p 256 <image>` |

All four hash-checked source tarballs are kept in `dist/fs-writer/src/` so a
rebuild is offline-capable. The selected partition's offset/size comes from
the core's CSV, e.g. `tools/partitions/default.csv`:
`spiffs, data, spiffs, 0x290000, 0x160000,` (`min_spiffs.csv`:
`0x3D0000 / 0x20000`). The image is raw filesystem bytes; `offset` is applied
by the flashing/merge step, not by the writer. The API validates and records
the tuple and emits exactly `size` bytes.

### C APIs reproduced

`mklittlefs` CLI (`main.cpp`), in order:

```
lfs_format → lfs_mount
for each file, in readdir() order:
  lfs_mkdir(parent)               // every path component, including ""
  lfs_setattr(parent, 't'/'c', 8-byte time_t)
  lfs_file_open(O_CREAT|O_TRUNC|O_WRONLY)
  lfs_file_write(..., 1 byte at a time) → lfs_file_close()
  lfs_setattr(path, 't'/'c', 8-byte time_t)
lfs_setattr("/", 't'/'c', time(NULL)); lfs_unmount(); fwrite(image)
```

`lfs_config` is hard-coded to `read_size = prog_size = cache_size =
lookahead_size = 64`, `block_cycles = 16`, `block_count = imageSize/blockSize`,
`name_max = file_max = attr_max = 0`.

`mkspiffs` CLI (`main.cpp`), in order:

```
spiffs_config: phys_addr=0, phys_size=imageSize, phys/log block=blockSize,
               log page=pageSize, hal_read/write/erase
work=page*2, fds=32*4, cache=(32+page)*4, maxOpenFiles=4
SPIFFS_mount (attempt) → SPIFFS_unmount → SPIFFS_format → SPIFFS_mount
for each file, in readdir() order:
  SPIFFS_open(CREAT|TRUNC|RDWR, 0) → SPIFFS_write(..., 1 byte at a time)
  → SPIFFS_close()
SPIFFS_unmount(); fwrite(image)
```

mkspiffs never calls `SPIFFS_setobjmeta()`, so mtimes are **not** in a SPIFFS
image; only file order/bytes and geometry matter.


## 2. Can the pinned `clang.wasm` compile these tools to WASI?

**No.** Measured on `/tmp/opencode/reference-toolchain/clang.wasm` (sha256
`7546c54c07c392e231ea450f8e3aaa6680346ffeb08e13d97d970b26d88666e5`):

1. `--target=wasm32-wasip1 -c t.c` with no sysroot → `fatal error: 'stdint.h' file not found`.
2. With `include.tgz` mounted as `-isystem /inc/usr/include` →
   `error: unable to create target: 'No available targets are compatible with
   triple "wasm32-unknown-wasip1"'`. The reference build has AVR/ARM/RISCV/Xtensa
   backends only.
3. It ships no `libc.a`, `libc++.a` or `libc++abi.a`; a hosted program cannot
   be linked, and WASI forbids the driver's `fork/exec`.

The stock C++ CLIs also fail to link under `wasi-sdk-24`, whose `libc++abi.a`
has no `__cxa_throw`/`__cxa_allocate_exception` while TCLAP uses exceptions.
No JS image reimplementation was needed either way: both **real filesystem C
libraries** are compiled to WASI.


## 3. Pinned artifacts and rebuild recipe

Runtime needs only these bytes and `dist/fs-writer/manifest.json` (schema 2):

| Artifact | Bytes | sha256 |
|---|---|---|
| `dist/fs-writer/mklittlefs.wasm` | 247,808 | `1928df7f1d9e0dc8451137e128aa504afb9e484924880c412fe3d3e334f4fca4` |
| `dist/fs-writer/mkspiffs.wasm` | 244,190 | `8046fdaafb39b2ee384ad61956d00bc505317762e7871d7171c95158c8de6a04` |

Both are built by `wasi-sdk-24.0-x86_64-linux` (clang 18.1.2-wasi-sdk; SDK
tarball sha256 `c6c38aab56e5de88adf6c1ebc9c3ae8da72f88ec2b656fb024eda8d4167a0bc5`)
with thin C wrappers (`packs/fs-writer/mklittlefs_wasi.c`,
`packs/fs-writer/mkspiffs_wasi.c`) that reproduce the CLI pack paths above.
The only SPIFFS build deviations are `-DSPIFFS_OBJ_META_LEN=4` (same as the
official config) and `-ftrivial-auto-var-init=zero` (see §5).

Rebuild (offline if `dist/fs-writer/src/` is present):

```bash
node packs/build-fs-writer.mjs --out dist/fs-writer \
  --sdk <wasi-sdk-24.0-x86_64-linux>
```

A deterministic native SPIFFS reference for parity tests is rebuilt with:

```bash
node packs/build-spiffs-reference-native.mjs
# dist/fs-writer/mkspiffs-native-reference
# sha256 421c4d40baf3c9395e3a34d4fbc88dd4b53fe8935793068517e42f09e3e42db1
```

The API verifies every artifact against `PINNED` (also mirrored in the
manifest) before running anything; `wasi-sdk` is **not** a runtime dependency.


## 4. Browser-ready API

`packs/fs-writer.mjs` is pure JS (no `node:` imports). It creates the
preview-1 host itself, using a hash-independent copy of the project's WASI
host in `packs/fs-writer/wasi-browser.mjs` (`/in`, `/out` preopens, in-memory
`Map`). The caller never sees WASI.

```js
import { createFilesystemImage } from './packs/fs-writer.mjs';

const { image, sha256, offset, size, fs, tool } = await createFilesystemImage({
  files: [                                   // ORDERED data-file set
    { path: '/index.html', data: new Uint8Array(...), mtime: 1700000000 },
  ],
  partition: { offset: 0x290000, size: 0x160000, fs: 'littlefs' }, // or 'spiffs'
  rootTime: 1700000123,                      // explicit volume timestamp
  blockSize: 4096, pageSize: 256,            // optional pinned defaults
  wasmBytes: { littlefs: <Uint8Array>, spiffs: <Uint8Array> }, // pinned bytes
  // optional: wasmUrls, manifest, expectedSha256
});
```

Returned `image` is a `Uint8Array` of exactly `size` bytes. All
parity-relevant inputs are explicit: **file order, per-file mtime, rootTime,
offset, size, geometry**. Nothing is read from a host clock or filesystem at
runtime. `writeFilesystemImage()` remains as a backwards-compatible alias.


## 5. Byte-parity evidence

```bash
node packs/test-fs-writer.mjs     # 26/26 checks
```

Two ordered harvested sets are used for each format:
`setA` = 3 files (`/config.json`, `/index.html`, `/css/site.css`, mtime
`1700000000`, `size=0x160000`); `setB` = one 1000-byte nested file
(`/cfg/note.txt`, mtime `1700000005`, `size=0x20000`, exercising non-inline
data blocks). Native file order is harvested from each CLI's `-d 1` stdout
and replayed through the API. LittleFS's volume clock is fixed to
`1700000123` with an `LD_PRELOAD` shim — only the *time input* is substituted.

| Format / set | Image sha256 from `createFilesystemImage()` | Reference |
|---|---|---|
| littlefs setA | `e88c2ca9a0135b83702f00210b8de98ed2d65a91ed51d93996c4a45fee59f989` | **byte-identical** to official native `mklittlefs 4.0.2-db0513a` |
| littlefs setB | `13df8c526b41f5c9899df79694206266d10b7e648df1b3ebcfc611453835c129` | **byte-identical** to official native |
| SPIFFS setA | `c0abb00a32b707ae970e2884b65f52dc56530c40d44a408e3f6aba54cd192740` | **byte-identical** to the deterministic native reference built from the same pinned sources |
| SPIFFS setB | `98822001e1e3939d463604dfcb97a8375c525f9ffa6cf44fb82d49b54c7709d9` | **byte-identical** to the same native reference |

Both writers are deterministic: calling the API twice with identical inputs
returns the same hash (tested for both sets and both formats).

**SPIFFS / official-binary caveat (measured, not assumed).** The official
`mkspiffs 0.2.3` writes the three uninitialised `_align` bytes of
`spiffs_page_object_ix_header` into every object index page. Two runs of the
**official binary on identical inputs** produced different images:
`8870d865416454542b719159feb1dde74ad243cdc066b9eb2cad283bcd9bc9c4` and
`dad8b40d13b2b61a9662ba166d2f8bf261b18a9ee38cc236950dc3a2a73b2d61`
(the test found 4 distinct sha256 values in 8 runs). Strict byte equality with
that binary is therefore impossible for *any* writer, including itself. The
WASI artifact uses `-ftrivial-auto-var-init=zero`, so those bytes are stable;
against the official binary the only differing bytes observed are at page
offsets +5..+7 of object index pages (`0x105,0x106,…` for setA; 6 bytes), which
the test asserts explicitly. All other bytes match.

LittleFS parity note: for a root-level file the native tool calls
`lfs_setattr("", 't'/'c')` on the empty first path component, which littlefs
resolves to root; reproducing that quirk was required for byte equality.


## 6. Named-error path

`FsWriterError` with `code === 'E_NO_FS_WRITER'` is thrown (never a fabricated
image) for: missing/mismatched wasm bytes, unsupported filesystem, missing
`rootTime`, invalid partition offset/size/alignment, unsupported geometry,
empty/duplicate/invalid data files, `expectedSha256` mismatch, a nonzero guest
exit, or an output of the wrong length. Tests cover all of these for both
formats. SPIFFS requests with the pinned artifact present now succeed.


## 7. Pico / RP2040 — does it need a filesystem partition image?

**Not as part of the sketch UF2. There is no standard FS partition slot in
Arduino's Pico core.** Evidence from pinned `rp2040:rp2040@6.0.0`:

* `boards.txt` defines `build.fs_start` / `build.fs_end` per *Flash Size*
  menu (e.g. `rpipico` 2 MiB flash + 1 MiB FS → `fs_start=269479936`), not a
  partition CSV or a UF2 payload entry.
* `platform.txt:54` passes `-DFS_START/-DFS_END`; `platform.txt:149`
  substitutes `__FS_START__/__FS_END__` into `memmap_default.ld`, reserving a
  flash range outside the sketch. `docs/fs.rst:10–25` describes
  `OTA | Sketch | File system | EEPROM` and says sketch uploads do not modify
  the filesystem.
* `docs/fs.rst:108–142`: data is uploaded separately by
  [arduino-littlefs-upload](https://github.com/earlephilhower/arduino-littlefs-upload)
  from the sketch `data/` folder (IDE 1.x: `arduino-pico-littlefs-plugin`);
  `docs/fs.rst:153` dumps the raw range with `gdb … dump binary memory
  littlefs.bin &_FS_start &_FS_end` and unpacks it with `mklittlefs -u`.
* The Pico host tool is `pqt-mklittlefs/5.0.0-9576866/mklittlefs`
  (`mklittlefs ver. 4.0.2`, `arduino-rpipico`, **LittleFS v2.9.3**) — a
  different compiled version, so images are not interchangeable with ESP32's.

A real LittleFS-for-Pico path exists only as a *separate flash image uploaded
at `FS_START`*, not as an extra firmware UF2 section. No UF2 slot is invented
here.


## 8. Final status / open issues

* No firmware link/merge/e2e test, no board cell, no `ready` flag.
* No `web/` edits: the UI must pass the ordered file set, partition tuple,
  `rootTime` and the two pinned wasm byte arrays into `createFilesystemImage()`.
* SPIFFS strict parity is against a deterministic native build of the pinned
  sources; the official binary's uninitialised padding bytes are documented in
  §5 and cannot be matched by anyone, including a second official run.
* Pico needs a separate littlefs v2.9.3 artifact + upload path; not built here.
* Rollback: change/remove a hash in `PINNED` (or delete the artifact); every
  call then fails with `E_NO_FS_WRITER`, with no silent JS fallback.
