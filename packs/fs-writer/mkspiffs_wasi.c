/*
 * mkspiffs-wasi — a WASI build of the *real* SPIFFS image writer.
 *
 * Links the exact SPIFFS C submodule pinned by igrr/mkspiffs@0.2.3
 * (commit f5e26c4e933189593a71c6b82cda381a7b21e41c, reported by the official
 * binary as "SPIFFS ver. 0.3.7-5-gf5e26c4") and reproduces the pack path of
 * that tool's main.cpp byte-for-byte:
 *
 *   - image initialised to 0xff; spiffs_config: phys_addr 0, phys_size=size,
 *     phys/log block = blockSize, log page = pageSize, four open files,
 *     work=page*2, fds=32*4, cache=(32+page)*4
 *   - spiffsFormat(): mount attempt, unmount, SPIFFS_format(), remount
 *   - per file, in manifest order: SPIFFS_open(CREAT|TRUNC|RDWR, 0),
 *     SPIFFS_write(..., 1 byte at a time), SPIFFS_close()
 *   - SPIFFS_unmount(), write the whole image
 *
 * SPIFFS_OBJ_META_LEN=4 is set at compile time exactly as in the official
 * "arduino-esp32" build configuration.  mkspiffs does not call
 * SPIFFS_setobjmeta(), so file mtimes are not embedded in the image; the
 * manifest still carries them for API uniformity but they do not affect
 * bytes.  The directory walk is replaced by an explicit manifest so the
 * browser and native CLI see the same order.
 *
 * Usage: mkspiffs-wasi <manifest> <files-prefix> <image> <size> <block> <page>
 */

#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include "spiffs.h"

static uint8_t *s_flashmem;
static uint32_t s_image_size, s_block_size, s_page_size;
static spiffs s_fs;
static spiffs_config s_cfg;
static uint8_t *s_work, *s_fds, *s_cache;

static s32_t flash_read(u32_t addr, u32_t size, u8_t *dst) {
    memcpy(dst, s_flashmem + addr, size);
    return SPIFFS_OK;
}
static s32_t flash_write(u32_t addr, u32_t size, u8_t *src) {
    memcpy(s_flashmem + addr, src, size);
    return SPIFFS_OK;
}
static s32_t flash_erase(u32_t addr, u32_t size) {
    memset(s_flashmem + addr, 0xff, size);
    return SPIFFS_OK;
}

static int fail(const char *msg) {
    fprintf(stderr, "E_NO_FS_WRITER: %s\n", msg);
    return 1;
}

static int mount_fs(void) {
    memset(&s_fs, 0, sizeof(s_fs));
    return SPIFFS_mount(&s_fs, &s_cfg, s_work, s_fds, 32 * 4, s_cache, (32 + s_page_size) * 4, NULL);
}

int main(int argc, char **argv) {
    if (argc != 7) return fail("usage: <manifest> <files-prefix> <image> <size> <block> <page>");
    const char *manifest_path = argv[1];
    const char *files_prefix = argv[2];
    const char *image_path = argv[3];
    s_image_size = (uint32_t)strtoul(argv[4], NULL, 10);
    s_block_size = (uint32_t)strtoul(argv[5], NULL, 10);
    s_page_size = (uint32_t)strtoul(argv[6], NULL, 10);
    if (!s_image_size || !s_block_size || !s_page_size || s_image_size % 4)
        return fail("bad size/block/page");

    s_flashmem = (uint8_t *)malloc(s_image_size);
    s_work = (uint8_t *)malloc(s_page_size * 2);
    s_fds = (uint8_t *)malloc(32 * 4);
    s_cache = (uint8_t *)malloc((32 + s_page_size) * 4);
    if (!s_flashmem || !s_work || !s_fds || !s_cache) return fail("out of memory");
    memset(s_flashmem, 0xff, s_image_size);

    memset(&s_cfg, 0, sizeof(s_cfg));
    s_cfg.phys_addr = 0;
    s_cfg.phys_size = s_image_size;
    s_cfg.phys_erase_block = s_block_size;
    s_cfg.log_block_size = s_block_size;
    s_cfg.log_page_size = s_page_size;
    s_cfg.hal_read_f = flash_read;
    s_cfg.hal_write_f = flash_write;
    s_cfg.hal_erase_f = flash_erase;

    /* Exact sequence from mkspiffs::spiffsFormat(). */
    mount_fs();                 /* ignore result, as the CLI does */
    SPIFFS_unmount(&s_fs);
    if (SPIFFS_format(&s_fs) != SPIFFS_OK) return fail("SPIFFS_format failed");
    if (mount_fs() != SPIFFS_OK) return fail("SPIFFS_mount failed");

    FILE *manifest = fopen(manifest_path, "rb");
    if (!manifest) return fail("cannot open manifest");
    char line[2048];
    while (fgets(line, sizeof(line), manifest)) {
        size_t n = strlen(line);
        while (n && (line[n - 1] == '\n' || line[n - 1] == '\r')) line[--n] = 0;
        if (!n) continue;
        char *p1 = strchr(line, '\t');
        char *p2 = p1 ? strchr(p1 + 1, '\t') : NULL;
        char *p3 = p2 ? strchr(p2 + 1, '\t') : NULL;
        if (!p3) return fail("bad manifest line");
        *p1 = 0; *p2 = 0; *p3 = 0;
        const char *name = line;
        uint32_t size = (uint32_t)strtoul(p1 + 1, NULL, 10);
        const char *src_index = p3 + 1;

        char src[2048];
        snprintf(src, sizeof(src), "%s/%s", files_prefix, src_index);
        FILE *in = fopen(src, "rb");
        if (!in) return fail("cannot open input file");

        spiffs_file dst = SPIFFS_open(&s_fs, name, SPIFFS_CREAT | SPIFFS_TRUNC | SPIFFS_RDWR, 0);
        if (dst < 0) return fail("SPIFFS_open failed");
        uint32_t left = size;
        while (left > 0) {
            uint8_t byte;
            if (fread(&byte, 1, 1, in) != 1) return fail("short input file");
            if (SPIFFS_write(&s_fs, dst, &byte, 1) < 0) return fail("SPIFFS_write failed");
            left--;
        }
        fclose(in);
        if (SPIFFS_close(&s_fs, dst) < 0) return fail("SPIFFS_close failed");
    }
    fclose(manifest);

    SPIFFS_unmount(&s_fs);
    FILE *out = fopen(image_path, "wb");
    if (!out) return fail("cannot open output image");
    if (fwrite(s_flashmem, 4, s_image_size / 4, out) != s_image_size / 4)
        return fail("short output image");
    fclose(out);
    return 0;
}
