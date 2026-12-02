# Linker script transforms (pack-local only)

Probed with NDK lld 19.0.1. Script sets: esp32 16, c3 25, esp32s3 20, c6 21.
The lld-rejected construct is a `REGION_ALIAS` used in `ORIGIN(...)`/`LENGTH(...)` before its
declaration (GNU ld resolves it retroactively). The generic transform moves such aliases above
their first use, pack-locally; upstream sha256 is recorded in upstream-sha.json.

Constructs examined and accepted unchanged: `KEEP(SORT(...))`, `SORT_BY_INIT_PRIORITY`,
`EXCLUDE_FILE`, `ASSERT`, `ABSOLUTE(.)`, `ALIGNOF(.)`, `ADDR(.)`, `SIZEOF(.)`,
`>region`, `AT>`, `SUBALIGN`, `FILL`, `ALIGN`, region attributes. Remaining errors are
semantic/layout, not syntax; no full link is claimed from this transform.

## Generated transforms

- esp32/esp32.peripherals.ld: identity copy
- esp32/esp32.rom.api.ld: identity copy
- esp32/esp32.rom.eco3.ld: identity copy
- esp32/esp32.rom.ld: identity copy
- esp32/esp32.rom.libc-funcs.ld: identity copy
- esp32/esp32.rom.libgcc.ld: identity copy
- esp32/esp32.rom.newlib-data.ld: identity copy
- esp32/esp32.rom.newlib-locale.ld: identity copy
- esp32/esp32.rom.newlib-nano.ld: identity copy
- esp32/esp32.rom.newlib-reent-funcs.ld: identity copy
- esp32/esp32.rom.newlib-time.ld: identity copy
- esp32/esp32.rom.redefined.ld: identity copy
- esp32/esp32.rom.spiflash_legacy.ld: identity copy
- esp32/esp32.rom.syscalls.ld: identity copy
- esp32/memory.ld: identity copy (aliases declared before use)
- esp32/sections.ld: identity copy
- c3/esp32c3.peripherals.ld: identity copy
- c3/esp32c3.rom.api.ld: identity copy
- c3/esp32c3.rom.ble_50.ld: identity copy
- c3/esp32c3.rom.ble_cca.ld: identity copy
- c3/esp32c3.rom.ble_dtm.ld: identity copy
- c3/esp32c3.rom.ble_master.ld: identity copy
- c3/esp32c3.rom.ble_scan.ld: identity copy
- c3/esp32c3.rom.ble_smp.ld: identity copy
- c3/esp32c3.rom.ble_test.ld: identity copy
- c3/esp32c3.rom.bt_funcs.ld: identity copy
- c3/esp32c3.rom.eco3.ld: identity copy
- c3/esp32c3.rom.eco3_bt_funcs.ld: identity copy
- c3/esp32c3.rom.eco7.ld: identity copy
- c3/esp32c3.rom.eco7_bt_funcs.ld: identity copy
- c3/esp32c3.rom.ld: identity copy
- c3/esp32c3.rom.libc-suboptimal_for_misaligned_mem.ld: identity copy
- c3/esp32c3.rom.libc.ld: identity copy
- c3/esp32c3.rom.libgcc.ld: identity copy
- c3/esp32c3.rom.newlib-nano.ld: identity copy
- c3/esp32c3.rom.newlib-time.ld: identity copy
- c3/esp32c3.rom.newlib.ld: identity copy
- c3/esp32c3.rom.version.ld: identity copy
- c3/memory.ld: moved REGION_ALIAS ahead of first use: rtc_data_seg@89->84, rtc_slow_seg@90->84, rtc_data_location@91->84, default_code_seg@92->84, default_rodata_seg@93->84
- c3/rom.api.ld: identity copy
- c3/sections.ld: identity copy
- esp32s3/esp32s3.peripherals.ld: identity copy
- esp32s3/esp32s3.rom.api.ld: identity copy
- esp32s3/esp32s3.rom.ble_50.ld: identity copy
- esp32s3/esp32s3.rom.ble_cca.ld: identity copy
- esp32s3/esp32s3.rom.ble_dtm.ld: identity copy
- esp32s3/esp32s3.rom.ble_master.ld: identity copy
- esp32s3/esp32s3.rom.ble_scan.ld: identity copy
- esp32s3/esp32s3.rom.ble_smp.ld: identity copy
- esp32s3/esp32s3.rom.ble_test.ld: identity copy
- esp32s3/esp32s3.rom.bt_funcs.ld: identity copy
- esp32s3/esp32s3.rom.ld: identity copy
- esp32s3/esp32s3.rom.libc.ld: identity copy
- esp32s3/esp32s3.rom.libgcc.ld: identity copy
- esp32s3/esp32s3.rom.newlib-nano.ld: identity copy
- esp32s3/esp32s3.rom.newlib-time.ld: identity copy
- esp32s3/esp32s3.rom.newlib.ld: identity copy
- esp32s3/esp32s3.rom.systimer.ld: identity copy
- esp32s3/esp32s3.rom.version.ld: identity copy
- esp32s3/esp32s3.rom.wdt.ld: identity copy
- esp32s3/memory.ld: moved REGION_ALIAS ahead of first use: rtc_data_seg@106->104, rtc_data_location@107->104, default_code_seg@108->104, default_rodata_seg@109->104
- c6/esp32c6.peripherals.ld: identity copy
- c6/esp32c6.rom.api.ld: identity copy
- c6/esp32c6.rom.coexist.ld: identity copy
- c6/esp32c6.rom.heap.ld: identity copy
- c6/esp32c6.rom.ld: identity copy
- c6/esp32c6.rom.libc-suboptimal_for_misaligned_mem.ld: identity copy
- c6/esp32c6.rom.libc.ld: identity copy
- c6/esp32c6.rom.libgcc.ld: identity copy
- c6/esp32c6.rom.net80211.ld: identity copy
- c6/esp32c6.rom.newlib-normal.ld: identity copy
- c6/esp32c6.rom.newlib.ld: identity copy
- c6/esp32c6.rom.phy.ld: identity copy
- c6/esp32c6.rom.pp.ld: identity copy
- c6/esp32c6.rom.rvfp.ld: identity copy
- c6/esp32c6.rom.spiflash.ld: identity copy
- c6/esp32c6.rom.systimer.ld: identity copy
- c6/esp32c6.rom.version.ld: identity copy
- c6/esp32c6.rom.wdt.ld: identity copy
- c6/memory.ld: moved REGION_ALIAS ahead of first use: rtc_iram_seg@87->81, rtc_data_seg@88->81, rtc_slow_seg@89->81, rtc_data_location@90->81, rtc_reserved_seg@91->81, default_code_seg@92->81, default_rodata_seg@93->81
- c6/rom.api.ld: identity copy
- c6/sections.ld: identity copy
