/*
 * mklittlefs-wasi — a WASI build of the *real* littlefs image writer.
 *
 * This is not a reimplementation of the filesystem.  It links the exact
 * littlefs C source pinned by earlephilhower/mklittlefs@4.0.2 (submodule
 * commit d01280e64934a09ba16cac60cf9d3a37e228bb66, LFS_VERSION 0x00020009)
 * and reproduces the pack path of that tool's main.cpp byte-for-byte:
 *
 *   - lfs_config: read/prog/cache/lookahead 64, block_cycles 16, name_max 0
 *   - image bytes initialised to 0xff, lfs_format(), lfs_mount()
 *   - per file: lfs_mkdir() on every parent, setattr('t'/'c') with the
 *     source mtime, lfs_file_open(O_CREAT|O_TRUNC|O_WRONLY), write 1 byte at
 *     a time, lfs_file_close(), setattr('t'/'c') with the source mtime
 *   - root setattr('t'/'c') with the volume timestamp
 *   - lfs_unmount(), write the whole image
 *
 * Differences from the stock CLI, all of which are inputs rather than
 * filesystem logic:
 *   * the directory walk is replaced by an explicit manifest (path, size,
 *     mtime, source-file index) so the browser and the native CLI see the
 *     same order and timestamps;
 *   * the volume timestamp is an explicit argument instead of time(NULL);
 *   * all time attributes are written as 8-byte int64 (native x86-64
 *     time_t), independent of the guest's time_t width.
 *
 * Usage: mklittlefs-wasi <manifest> <files-prefix> <image> <size> <block> <root-time>
 */

#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include "littlefs/lfs.h"

static uint8_t *s_flashmem;
static lfs_t s_fs;
static struct lfs_config s_cfg;
static uint32_t s_block_size;
static uint32_t s_image_size;

static int flash_read(const struct lfs_config *c, lfs_block_t block,
                      lfs_off_t off, void *buffer, lfs_size_t size) {
    (void)c;
    memcpy(buffer, s_flashmem + (size_t)block * s_block_size + off, size);
    return 0;
}
static int flash_prog(const struct lfs_config *c, lfs_block_t block,
                      lfs_off_t off, const void *buffer, lfs_size_t size) {
    (void)c;
    memcpy(s_flashmem + (size_t)block * s_block_size + off, buffer, size);
    return 0;
}
static int flash_erase(const struct lfs_config *c, lfs_block_t block) {
    (void)c;
    memset(s_flashmem + (size_t)block * s_block_size, 0, s_block_size);
    return 0;
}
static int flash_sync(const struct lfs_config *c) { (void)c; return 0; }

static void set_config(void) {
    memset(&s_fs, 0, sizeof(s_fs));
    memset(&s_cfg, 0, sizeof(s_cfg));
    s_cfg.read = flash_read;
    s_cfg.prog = flash_prog;
    s_cfg.erase = flash_erase;
    s_cfg.sync = flash_sync;
    s_cfg.read_size = 64;
    s_cfg.prog_size = 64;
    s_cfg.block_size = s_block_size;
    s_cfg.block_count = s_image_size / s_block_size;
    s_cfg.block_cycles = 16;
    s_cfg.cache_size = 64;
    s_cfg.lookahead_size = 64;
    s_cfg.read_buffer = NULL;
    s_cfg.prog_buffer = NULL;
    s_cfg.lookahead_buffer = NULL;
    s_cfg.name_max = 0;
    s_cfg.file_max = 0;
    s_cfg.attr_max = 0;
}

static int fail(const char *msg) {
    fprintf(stderr, "E_NO_FS_WRITER: %s\n", msg);
    return 1;
}

int main(int argc, char **argv) {
    if (argc != 7) return fail("usage: <manifest> <files-prefix> <image> <size> <block> <root-time>");
    const char *manifest_path = argv[1];
    const char *files_prefix = argv[2];
    const char *image_path = argv[3];
    s_image_size = (uint32_t)strtoul(argv[4], NULL, 10);
    s_block_size = (uint32_t)strtoul(argv[5], NULL, 10);
    int64_t root_time = (int64_t)strtoll(argv[6], NULL, 10);

    if (!s_image_size || !s_block_size || s_image_size % s_block_size)
        return fail("bad size/block");
    if (s_image_size < 8 * s_block_size)
        return fail("image too small for littlefs metadata pairs");

    s_flashmem = (uint8_t *)malloc(s_image_size);
    if (!s_flashmem) return fail("out of memory");
    memset(s_flashmem, 0xff, s_image_size);

    set_config();
    if (lfs_format(&s_fs, &s_cfg) < 0) return fail("lfs_format failed");
    if (lfs_mount(&s_fs, &s_cfg) < 0) return fail("lfs_mount failed");

    FILE *manifest = fopen(manifest_path, "rb");
    if (!manifest) return fail("cannot open manifest");

    char line[2048];
    int index = 0;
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
        int64_t mtime = (int64_t)strtoll(p2 + 1, NULL, 10);
        const char *src_index = p3 + 1;

        /* Parent directories: mklittlefs ignores lfs_mkdir errors here. */
        char parents[1024];
        if (strlen(name) >= sizeof(parents)) return fail("path too long");
        strcpy(parents, name);
        char *slash = strchr(parents, '/');
        while (slash) {
            *slash = 0;
            // mklittlefs calls this even for the first "/" component, i.e.
            // with an empty path; littlefs resolves "" to the root directory.
            // Those root 't'/'c' attributes change the image bytes, so do not
            // skip this case.
            lfs_mkdir(&s_fs, parents);
            lfs_setattr(&s_fs, parents, 't', &mtime, 8);
            lfs_setattr(&s_fs, parents, 'c', &mtime, 8);
            *slash = '/';
            slash = strchr(slash + 1, '/');
        }

        char src[2048];
        snprintf(src, sizeof(src), "%s/%s", files_prefix, src_index);
        FILE *in = fopen(src, "rb");
        if (!in) return fail("cannot open input file");

        lfs_file_t dst;
        if (lfs_file_open(&s_fs, &dst, name, LFS_O_CREAT | LFS_O_TRUNC | LFS_O_WRONLY) < 0)
            return fail("lfs_file_open failed");
        uint32_t left = size;
        while (left > 0) {
            uint8_t byte;
            if (fread(&byte, 1, 1, in) != 1) return fail("short input file");
            if (lfs_file_write(&s_fs, &dst, &byte, 1) < 0) return fail("lfs_file_write failed");
            left--;
        }
        fclose(in);
        if (lfs_file_close(&s_fs, &dst) < 0) return fail("lfs_file_close failed");
        lfs_setattr(&s_fs, name, 't', &mtime, 8);
        lfs_setattr(&s_fs, name, 'c', &mtime, 8);
        index++;
    }
    fclose(manifest);

    lfs_setattr(&s_fs, "/", 't', &root_time, 8);
    lfs_setattr(&s_fs, "/", 'c', &root_time, 8);
    lfs_unmount(&s_fs);

    FILE *out = fopen(image_path, "wb");
    if (!out) return fail("cannot open output image");
    if (fwrite(s_flashmem, 4, s_image_size / 4, out) != s_image_size / 4)
        return fail("short output image");
    fclose(out);
    (void)index;
    return 0;
}
