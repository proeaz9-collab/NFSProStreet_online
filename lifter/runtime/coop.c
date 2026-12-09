/* Seamless Drop-In Co-op / Event Room state for ProStreet (docs/ROADMAP.md).
 *
 * Detects the active track bundle and car from CreateFileW, watches the
 * game-flow state (0x00abb510: 3=frontend, 6=racing), joins/leaves the
 * matching WebSocket event room via HostKind.Net (3) NET_KIND_LOBBY (17),
 * and exchanges 20 Hz PSCO state packets with other players in the room.
 */
#include "rt.h"
#include "cpu.h"
#include <ctype.h>
#include <pthread.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>

#ifdef __wasm__
__attribute__((import_module("nfsu2"), import_name("register")))
int host_register(int kind, void *ptr, int size);
#else
static inline int host_register(int kind, void *ptr, int size) { (void)kind; (void)ptr; (void)size; return 0; }
#endif

#define NET_MAGIC       0x314e544eu
#define NET_VERSION     4u
#define NET_HDR_BYTES   512u
#define NET_SLOT_BYTES  1536u
#define NET_SLOT_HDR    32u
#define NET_MAX_PAYLOAD 1472u
#define NET_TX_SLOTS    128u
#define NET_RX_SLOTS    256u
#define NET_HOST_KIND_NET 3

#define NET_KIND_UDP    1u
#define NET_KIND_LOBBY  17u
#define NET_MODE_VLAN   1u
#define NET_BROADCAST   0xffffffffu
#define COOP_PORT       47210u

enum {
    W_MAGIC = 0, W_VERSION = 1, W_HDR_BYTES = 2, W_SLOT_BYTES = 3,
    W_TX_SLOTS = 4, W_RX_SLOTS = 5, W_TX_OFF = 6, W_RX_OFF = 7,
    W_MODE = 8, W_PORT = 9, W_TX_HEAD = 10, W_TX_BELL = 11,
    W_RX_TAIL = 12, W_C_ALIVE = 13, W_WANT = 14,
    W_PAGE_STATE = 16, W_VIP = 17, W_TX_TAIL = 20, W_RX_HEAD = 21
};

typedef struct {
    uint32_t hdr[NET_HDR_BYTES / 4u];
    uint8_t  tx[NET_TX_SLOTS][NET_SLOT_BYTES];
    uint8_t  rx[NET_RX_SLOTS][NET_SLOT_BYTES];
} CoopMailbox;

static CoopMailbox *g_mb;
static pthread_mutex_t g_mu = PTHREAD_MUTEX_INITIALIZER;
static char g_track[48];
static char g_car[32] = "LANCEREVOX";
static char g_room[64];
static int  g_in_room = 0;

static inline void wr32le(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)v; p[1] = (uint8_t)(v >> 8); p[2] = (uint8_t)(v >> 16); p[3] = (uint8_t)(v >> 24);
}
static inline void wr16le(uint8_t *p, uint16_t v) { p[0] = (uint8_t)v; p[1] = (uint8_t)(v >> 8); }
static inline uint32_t rd32le(const uint8_t *p) {
    return (uint32_t)p[0] | ((uint32_t)p[1] << 8) | ((uint32_t)p[2] << 16) | ((uint32_t)p[3] << 24);
}

static double now_ms(void) {
    struct timespec ts;
    clock_gettime(CLOCK_MONOTONIC, &ts);
    return (double)ts.tv_sec * 1000.0 + (double)ts.tv_nsec / 1e6;
}

static void mb_init(void) {
    if (g_mb) return;
    const char *c = getenv("PROSTREET_COOP"), *g = getenv("PROSTREET_GPU");
    if ((!c || !*c || !strcmp(c, "0")) && (!g || !*g || !strcmp(g, "0"))) return;
    g_mb = calloc(1, sizeof *g_mb);
    if (!g_mb) return;
    g_mb->hdr[W_MAGIC]      = NET_MAGIC;
    g_mb->hdr[W_VERSION]    = NET_VERSION;
    g_mb->hdr[W_HDR_BYTES]  = NET_HDR_BYTES;
    g_mb->hdr[W_SLOT_BYTES] = NET_SLOT_BYTES;
    g_mb->hdr[W_TX_SLOTS]   = NET_TX_SLOTS;
    g_mb->hdr[W_RX_SLOTS]   = NET_RX_SLOTS;
    g_mb->hdr[W_TX_OFF]     = NET_HDR_BYTES;
    g_mb->hdr[W_RX_OFF]     = NET_HDR_BYTES + NET_TX_SLOTS * NET_SLOT_BYTES;
    g_mb->hdr[W_MODE]       = NET_MODE_VLAN;
    g_mb->hdr[W_PORT]       = COOP_PORT;
    g_mb->hdr[W_C_ALIVE]    = 1;
    g_mb->hdr[W_WANT]       = 1;
    host_register(NET_HOST_KIND_NET, g_mb, (int)sizeof *g_mb);
}

static void tx_send(uint32_t kind, uint32_t dst_ip, const void *data, uint32_t len) {
    if (!g_mb || len > NET_MAX_PAYLOAD) return;
    uint32_t head = __atomic_load_n(&g_mb->hdr[W_TX_HEAD], __ATOMIC_SEQ_CST);
    uint32_t tail = __atomic_load_n(&g_mb->hdr[W_TX_TAIL], __ATOMIC_SEQ_CST);
    if ((head - tail) >= NET_TX_SLOTS) return;
    uint8_t *slot = g_mb->tx[head % NET_TX_SLOTS];
    uint32_t vip = __atomic_load_n(&g_mb->hdr[W_VIP], __ATOMIC_SEQ_CST);
    wr32le(slot + 0, len);
    wr32le(slot + 4, kind);
    wr32le(slot + 8, vip);
    wr32le(slot + 12, dst_ip);
    wr16le(slot + 16, COOP_PORT);
    wr16le(slot + 18, COOP_PORT);
    double t = now_ms();
    memcpy(slot + 24, &t, 8);
    if (len) memcpy(slot + NET_SLOT_HDR, data, len);
    __atomic_store_n(&g_mb->hdr[W_TX_HEAD], head + 1u, __ATOMIC_SEQ_CST);
    __atomic_add_fetch(&g_mb->hdr[W_TX_BELL], 1, __ATOMIC_SEQ_CST);
#ifdef __wasm__
    __builtin_wasm_memory_atomic_notify((int *)&g_mb->hdr[W_TX_BELL], 1);
#endif
}

static const char *ci_strstr(const char *hay, const char *needle) {
    size_t nl = strlen(needle);
    for (; *hay; hay++) {
        size_t i = 0;
        while (i < nl && hay[i] && toupper((unsigned char)hay[i]) == toupper((unsigned char)needle[i])) i++;
        if (i == nl) return hay;
    }
    return NULL;
}

void coop_on_file(const char *path) {
    if (!path) return;
    const char *tr = ci_strstr(path, "TRACKS/");
    if (tr) {
        tr += 7;
        if (!ci_strstr(tr, "L6R_FE")) {
            if (ci_strstr(tr, "STREAM") == tr) tr += 6;
            const char *dot = strchr(tr, '.');
            size_t len = dot ? (size_t)(dot - tr) : strlen(tr);
            if (len > 2 && len < sizeof g_track) {
                pthread_mutex_lock(&g_mu);
                for (size_t i = 0; i < len; i++) g_track[i] = (char)toupper((unsigned char)tr[i]);
                g_track[len] = 0;
                pthread_mutex_unlock(&g_mu);
            }
        }
    }
    const char *cr = ci_strstr(path, "CARS/");
    if (cr) {
        cr += 5;
        const char *sl = strchr(cr, '/');
        if (sl && ci_strstr(sl, "GEOMETRY.BIN")) {
            size_t len = (size_t)(sl - cr);
            if (len > 1 && len < sizeof g_car &&
                !ci_strstr(cr, "EXHAUST") && !ci_strstr(cr, "WHEELS") && !ci_strstr(cr, "SPOILER")) {
                pthread_mutex_lock(&g_mu);
                for (size_t i = 0; i < len; i++) g_car[i] = (char)toupper((unsigned char)cr[i]);
                g_car[len] = 0;
                pthread_mutex_unlock(&g_mu);
            }
        }
    }
}

typedef struct {
    uint32_t magic;    /* "PSCO" */
    uint32_t frame;
    uint32_t flow;
    uint32_t players;
    char     track[32];
    char     car[24];
} PscoPkt;

void coop_tick(unsigned long frame) {
    pthread_mutex_lock(&g_mu);
    mb_init();
    if (!g_mb) { pthread_mutex_unlock(&g_mu); return; }

    /* Drain incoming co-op packets */
    uint32_t tail = __atomic_load_n(&g_mb->hdr[W_RX_TAIL], __ATOMIC_SEQ_CST);
    uint32_t head = __atomic_load_n(&g_mb->hdr[W_RX_HEAD], __ATOMIC_SEQ_CST);
    while (tail != head) {
        const uint8_t *slot = g_mb->rx[tail % NET_RX_SLOTS];
        uint32_t dlen = rd32le(slot + 0);
        if (dlen >= sizeof(PscoPkt) && rd32le(slot + NET_SLOT_HDR) == 0x4f435350u) {
            /* Remote player heartbeat/state received */
        }
        tail++;
        __atomic_store_n(&g_mb->hdr[W_RX_TAIL], tail, __ATOMIC_SEQ_CST);
    }

    uint32_t flow = mem_is_committed(0x00abb510u) ? MR32(0x00abb510u) : 0u;
    uint32_t players = mem_is_committed(0x00ace44cu) ? MR32(0x00ace44cu) : 0u;

    if (flow == 6u && g_track[0]) {
        char want_room[64];
        snprintf(want_room, sizeof want_room, "EVENT_%s", g_track);
        if (!g_in_room || strcmp(g_room, want_room) != 0) {
            snprintf(g_room, sizeof g_room, "%s", want_room);
            g_in_room = 1;
            char msg[192];
            int n = snprintf(msg, sizeof msg, "{\"t\":\"join_event\",\"room\":\"%s\",\"car\":\"%s\"}", g_room, g_car);
            if (n > 0) tx_send(NET_KIND_LOBBY, 0, msg, (uint32_t)n);
            fprintf(stderr, "coop: joined event room %s (car=%s)\n", g_room, g_car);
        }
        if ((frame % 3ul) == 0ul) {
            PscoPkt pkt;
            memset(&pkt, 0, sizeof pkt);
            pkt.magic = 0x4f435350u;
            pkt.frame = (uint32_t)frame;
            pkt.flow = flow;
            pkt.players = players;
            snprintf(pkt.track, sizeof pkt.track, "%.31s", g_track);
            snprintf(pkt.car, sizeof pkt.car, "%.23s", g_car);
            tx_send(NET_KIND_UDP, NET_BROADCAST, &pkt, sizeof pkt);
        }
    } else if (g_in_room && flow == 3u) {
        g_in_room = 0;
        g_room[0] = 0;
        const char *msg = "{\"t\":\"leave_event\"}";
        tx_send(NET_KIND_LOBBY, 0, msg, (uint32_t)strlen(msg));
        fprintf(stderr, "coop: left event room\n");
    }
    pthread_mutex_unlock(&g_mu);
}
