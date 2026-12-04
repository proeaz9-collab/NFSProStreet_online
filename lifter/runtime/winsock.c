/* Virtual LAN Winsock2 HLE (WS2_32.dll) for ProStreet co-op / LAN play.
 *
 * Bridges ProStreet's lifted EA DirtySock / Winsock2 calls to the browser's
 * virtual LAN switch (/lan) via the NTN1 mailbox (HostKind.Lan = 4) when
 * compiled for wasm, and supports local loopback on native builds.
 */
#include "rt.h"
#include "cpu.h"
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <pthread.h>
#include <time.h>

#ifdef __wasm__
__attribute__((import_module("nfsu2"), import_name("register")))
int host_register(int kind, void *ptr, int size);
#else
static inline int host_register(int kind, void *ptr, int size) { (void)kind; (void)ptr; (void)size; return 0; }
#endif

/* ---- NTN1 mailbox layout (matches web/src/net/proto.ts) ---- */
#define NET_MAGIC         0x314e544eu
#define NET_VERSION       4u
#define NET_HDR_BYTES     512u
#define NET_SLOT_BYTES    1536u
#define NET_SLOT_HDR      32u
#define NET_MAX_PAYLOAD   1472u
#define NET_TX_SLOTS      128u
#define NET_RX_SLOTS      256u
#define NET_HOST_KIND_LAN 4

#define NET_KIND_LAN_UDP  3u
#define NET_KIND_LAN_TCP  4u
#define NET_KIND_LAN_ICMP 5u

#define NET_LAN_HDR       8u
#define LAN_TCP_SYN       1u
#define LAN_TCP_SYNACK    2u
#define LAN_TCP_RST       3u
#define LAN_TCP_DATA      4u
#define LAN_TCP_FIN       5u
#define LAN_TCP_GONE      6u

#define NET_MODE_LAN      3u
#define NET_BROADCAST     0xffffffffu
#define SUBNET_BCAST      0x0a4d07ffu

/* Header u32 indices */
enum {
    W_MAGIC = 0, W_VERSION = 1, W_HDR_BYTES = 2, W_SLOT_BYTES = 3,
    W_TX_SLOTS = 4, W_RX_SLOTS = 5, W_TX_OFF = 6, W_RX_OFF = 7,
    W_MODE = 8, W_PORT = 9, W_TX_HEAD = 10, W_TX_BELL = 11,
    W_RX_TAIL = 12, W_C_ALIVE = 13, W_WANT = 14, W_UDP_PORTS = 15,
    W_PAGE_STATE = 16, W_VIP = 17, W_NETMASK = 18, W_GENERATION = 19,
    W_TX_TAIL = 20, W_RX_HEAD = 21, W_RX_BELL = 22
};

typedef struct {
    uint32_t hdr[NET_HDR_BYTES / 4u];
    uint8_t  tx[NET_TX_SLOTS][NET_SLOT_BYTES];
    uint8_t  rx[NET_RX_SLOTS][NET_SLOT_BYTES];
} NetMailbox;

static NetMailbox *g_mb;
static pthread_mutex_t g_ws_mu = PTHREAD_MUTEX_INITIALIZER;
static int g_wsa_refs = 0;
static _Thread_local uint32_t tls_wsa_err = 0;

/* Winsock error codes */
#define WSA_EWOULDBLOCK  10035u
#define WSA_EINPROGRESS  10036u
#define WSA_ENOTSOCK     10038u
#define WSA_EMSGSIZE     10040u
#define WSA_EADDRINUSE   10048u
#define WSA_ENOTCONN     10057u
#define WSA_ECONNRESET   10054u
#define WSA_ECONNREFUSED 10061u
#define WSA_EINVAL       10022u
#define WSA_EAFNOSUPPORT 10047u

static inline uint16_t bswap16(uint16_t x) { return (uint16_t)((x << 8) | (x >> 8)); }
static inline uint32_t bswap32(uint32_t x) {
    return ((x & 0xffu) << 24) | ((x & 0xff00u) << 8) | ((x >> 8) & 0xff00u) | (x >> 24);
}
static inline uint32_t rd32le(const uint8_t *p) {
    return (uint32_t)p[0] | ((uint32_t)p[1] << 8) | ((uint32_t)p[2] << 16) | ((uint32_t)p[3] << 24);
}
static inline uint16_t rd16le(const uint8_t *p) { return (uint16_t)(p[0] | (p[1] << 8)); }
static inline void wr32le(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)v; p[1] = (uint8_t)(v >> 8); p[2] = (uint8_t)(v >> 16); p[3] = (uint8_t)(v >> 24);
}
static inline void wr16le(uint8_t *p, uint16_t v) { p[0] = (uint8_t)v; p[1] = (uint8_t)(v >> 8); }

static double now_ms(void) {
    struct timespec ts;
    clock_gettime(CLOCK_MONOTONIC, &ts);
    return (double)ts.tv_sec * 1000.0 + (double)ts.tv_nsec / 1e6;
}

static void mb_init(void) {
    if (g_mb) return;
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
    g_mb->hdr[W_MODE]       = NET_MODE_LAN;
    g_mb->hdr[W_C_ALIVE]    = 1;
    g_mb->hdr[W_WANT]       = 1;
    g_mb->hdr[W_UDP_PORTS]  = 0x80000000u;
    host_register(NET_HOST_KIND_LAN, g_mb, (int)sizeof *g_mb);
}

static void mb_ring_tx(void) {
    if (!g_mb) return;
    __atomic_add_fetch(&g_mb->hdr[W_TX_BELL], 1, __ATOMIC_SEQ_CST);
#ifdef __wasm__
    __builtin_wasm_memory_atomic_notify((int *)&g_mb->hdr[W_TX_BELL], 1);
#endif
}

static uint32_t current_vip(void) {
    if (!g_mb) return 0x7f000001u;
    uint32_t v = __atomic_load_n(&g_mb->hdr[W_VIP], __ATOMIC_SEQ_CST);
    return v ? v : 0x7f000001u;
}

/* ---- Socket state ---- */
#define MAX_SOCKS   64
#define SOCK_BASE   0x4000u
#define DGQ_MAX     128
#define STREAM_CAP  65536u
#define ACCEPT_MAX  16

typedef struct {
    uint32_t src_ip;   /* host order */
    uint16_t src_port; /* host order */
    uint16_t len;
    uint8_t  data[NET_MAX_PAYLOAD];
} Dgram;

enum { ST_CLOSED = 0, ST_OPEN = 1, ST_LISTEN = 2, ST_SYN_SENT = 3, ST_CONNECTED = 4 };

typedef struct {
    int      used;
    int      type;      /* 1=STREAM, 2=DGRAM, 3=RAW */
    int      nonblock;
    int      broadcast;
    int      reuseaddr;
    int      state;
    uint32_t local_ip;  /* host order */
    uint16_t local_port;/* host order */
    uint32_t peer_ip;   /* host order */
    uint16_t peer_port; /* host order */
    uint32_t conn_id;
    uint32_t last_err;
    /* UDP datagram queue */
    Dgram    dg[DGQ_MAX];
    int      dg_head, dg_tail, dg_count;
    /* TCP stream ring */
    uint8_t  *stream;
    uint32_t st_head, st_tail, st_len;
    int      eof;
    /* Accept queue for listening sockets */
    uint32_t acc[ACCEPT_MAX];
    int      acc_head, acc_tail, acc_count;
} Sock;

static Sock g_socks[MAX_SOCKS];
static uint16_t g_ephem = 49152;
static uint32_t g_next_conn = 1;

static Sock *sock_get(uint32_t h) {
    if (h < SOCK_BASE || h >= SOCK_BASE + MAX_SOCKS) return NULL;
    Sock *s = &g_socks[h - SOCK_BASE];
    return s->used ? s : NULL;
}

static uint32_t sock_alloc(int type) {
    for (int i = 0; i < MAX_SOCKS; i++) {
        if (!g_socks[i].used) {
            memset(&g_socks[i], 0, sizeof g_socks[i]);
            g_socks[i].used = 1;
            g_socks[i].type = type;
            g_socks[i].state = ST_OPEN;
            if (type == 1) g_socks[i].stream = malloc(STREAM_CAP);
            return SOCK_BASE + (uint32_t)i;
        }
    }
    return 0xffffffffu;
}

static void update_udp_ports(void) {
    if (!g_mb) return;
    uint32_t bits = 0x80000000u;
    for (int i = 0; i < MAX_SOCKS; i++) {
        if (g_socks[i].used && g_socks[i].type == 2 && g_socks[i].local_port) {
            bits |= 1u << (g_socks[i].local_port % 31u);
        }
    }
    __atomic_store_n(&g_mb->hdr[W_UDP_PORTS], bits, __ATOMIC_SEQ_CST);
}

static uint16_t alloc_port(int type) {
    for (int tries = 0; tries < 16384; tries++) {
        uint16_t p = g_ephem++;
        if (g_ephem >= 65534) g_ephem = 49152;
        int clash = 0;
        for (int i = 0; i < MAX_SOCKS; i++) {
            if (g_socks[i].used && g_socks[i].type == type && g_socks[i].local_port == p) { clash = 1; break; }
        }
        if (!clash) return p;
    }
    return g_ephem++;
}

static void dg_push(Sock *s, uint32_t src_ip, uint16_t src_port, const uint8_t *data, uint16_t len) {
    if (s->dg_count >= DGQ_MAX || len > NET_MAX_PAYLOAD) return;
    Dgram *d = &s->dg[s->dg_tail];
    d->src_ip = src_ip;
    d->src_port = src_port;
    d->len = len;
    if (len) memcpy(d->data, data, len);
    s->dg_tail = (s->dg_tail + 1) % DGQ_MAX;
    s->dg_count++;
}

static void stream_push(Sock *s, const uint8_t *data, uint32_t len) {
    if (!s->stream) return;
    uint32_t space = STREAM_CAP - s->st_len;
    if (len > space) len = space;
    for (uint32_t i = 0; i < len; i++) {
        s->stream[s->st_head] = data[i];
        s->st_head = (s->st_head + 1) % STREAM_CAP;
    }
    s->st_len += len;
}

static int tx_enqueue(uint32_t kind, uint32_t dst_ip, uint16_t sport, uint16_t dport, const uint8_t *data, uint32_t len) {
    if (!g_mb || len > NET_MAX_PAYLOAD) return 0;
    uint32_t head = __atomic_load_n(&g_mb->hdr[W_TX_HEAD], __ATOMIC_SEQ_CST);
    uint32_t tail = __atomic_load_n(&g_mb->hdr[W_TX_TAIL], __ATOMIC_SEQ_CST);
    if ((head - tail) >= NET_TX_SLOTS) return 0;
    uint8_t *slot = g_mb->tx[head % NET_TX_SLOTS];
    wr32le(slot + 0, len);
    wr32le(slot + 4, kind);
    wr32le(slot + 8, current_vip());
    wr32le(slot + 12, dst_ip);
    wr16le(slot + 16, sport);
    wr16le(slot + 18, dport);
    double t = now_ms();
    memcpy(slot + 24, &t, 8);
    if (len) memcpy(slot + NET_SLOT_HDR, data, len);
    __atomic_store_n(&g_mb->hdr[W_TX_HEAD], head + 1u, __ATOMIC_SEQ_CST);
    mb_ring_tx();
    return 1;
}

static void send_tcp_ctl(uint8_t op, uint32_t dst_ip, uint16_t sport, uint16_t dport, uint32_t conn_id) {
    uint8_t hdr[NET_LAN_HDR];
    memset(hdr, 0, sizeof hdr);
    hdr[0] = op;
    hdr[1] = 64;
    wr32le(hdr + 4, conn_id);
    tx_enqueue(NET_KIND_LAN_TCP, dst_ip, sport, dport, hdr, sizeof hdr);
}

static void deliver_udp_local(uint32_t src_ip, uint16_t sport, uint32_t dst_ip, uint16_t dport, const uint8_t *data, uint16_t len) {
    int is_bcast = (dst_ip == NET_BROADCAST || dst_ip == SUBNET_BCAST || (dst_ip & 0xffu) == 0xffu);
    uint32_t vip = current_vip();
    for (int i = 0; i < MAX_SOCKS; i++) {
        Sock *s = &g_socks[i];
        if (!s->used || s->type != 2 || s->local_port != dport) continue;
        if (!is_bcast && s->local_ip && s->local_ip != dst_ip && !(dst_ip == 0x7f000001u && s->local_ip == vip)) continue;
        dg_push(s, src_ip, sport, data, len);
    }
}

static void handle_rx_tcp(uint32_t src_ip, uint16_t sport, uint16_t dport, const uint8_t *data, uint32_t len) {
    if (len < NET_LAN_HDR) return;
    uint8_t op = data[0];
    uint32_t conn_id = rd32le(data + 4);
    const uint8_t *payload = data + NET_LAN_HDR;
    uint32_t plen = len - NET_LAN_HDR;

    if (op == LAN_TCP_GONE) {
        for (int i = 0; i < MAX_SOCKS; i++) {
            Sock *s = &g_socks[i];
            if (s->used && s->type == 1 && s->peer_ip == src_ip && (s->state == ST_CONNECTED || s->state == ST_SYN_SENT)) {
                s->eof = 1;
                s->last_err = WSA_ECONNRESET;
            }
        }
        return;
    }

    if (op == LAN_TCP_SYN) {
        for (int i = 0; i < MAX_SOCKS; i++) {
            Sock *ls = &g_socks[i];
            if (!ls->used || ls->type != 1 || ls->state != ST_LISTEN || ls->local_port != dport) continue;
            if (ls->acc_count >= ACCEPT_MAX) break;
            uint32_t ch = sock_alloc(1);
            if (ch == 0xffffffffu) break;
            Sock *cs = sock_get(ch);
            cs->state = ST_CONNECTED;
            cs->local_ip = current_vip();
            cs->local_port = dport;
            cs->peer_ip = src_ip;
            cs->peer_port = sport;
            cs->conn_id = conn_id;
            ls->acc[ls->acc_tail] = ch;
            ls->acc_tail = (ls->acc_tail + 1) % ACCEPT_MAX;
            ls->acc_count++;
            send_tcp_ctl(LAN_TCP_SYNACK, src_ip, dport, sport, conn_id);
            return;
        }
        send_tcp_ctl(LAN_TCP_RST, src_ip, dport, sport, conn_id);
        return;
    }

    for (int i = 0; i < MAX_SOCKS; i++) {
        Sock *s = &g_socks[i];
        if (!s->used || s->type != 1 || s->local_port != dport || s->peer_ip != src_ip || s->peer_port != sport) continue;
        if (s->conn_id && conn_id && s->conn_id != conn_id) continue;
        if (op == LAN_TCP_SYNACK && s->state == ST_SYN_SENT) {
            s->state = ST_CONNECTED;
        } else if (op == LAN_TCP_DATA && s->state == ST_CONNECTED) {
            stream_push(s, payload, plen);
        } else if (op == LAN_TCP_FIN) {
            s->eof = 1;
        } else if (op == LAN_TCP_RST) {
            s->eof = 1;
            s->last_err = (s->state == ST_SYN_SENT) ? WSA_ECONNREFUSED : WSA_ECONNRESET;
            if (s->state == ST_SYN_SENT) s->state = ST_OPEN;
        }
        return;
    }
}

static void drain_rx(void) {
    if (!g_mb) return;
    uint32_t tail = __atomic_load_n(&g_mb->hdr[W_RX_TAIL], __ATOMIC_SEQ_CST);
    uint32_t head = __atomic_load_n(&g_mb->hdr[W_RX_HEAD], __ATOMIC_SEQ_CST);
    while (tail != head) {
        const uint8_t *slot = g_mb->rx[tail % NET_RX_SLOTS];
        uint32_t dlen   = rd32le(slot + 0);
        uint32_t kind   = rd32le(slot + 4);
        uint32_t src_ip = rd32le(slot + 8);
        uint32_t dst_ip = rd32le(slot + 12);
        uint16_t sport  = rd16le(slot + 16);
        uint16_t dport  = rd16le(slot + 18);
        const uint8_t *data = slot + NET_SLOT_HDR;
        if (dlen <= NET_MAX_PAYLOAD) {
            if (kind == NET_KIND_LAN_UDP) {
                deliver_udp_local(src_ip, sport, dst_ip, dport, data, (uint16_t)dlen);
            } else if (kind == NET_KIND_LAN_TCP) {
                handle_rx_tcp(src_ip, sport, dport, data, dlen);
            }
        }
        tail++;
        __atomic_store_n(&g_mb->hdr[W_RX_TAIL], tail, __ATOMIC_SEQ_CST);
    }
}

static void read_sockaddr(uint32_t va, uint32_t *ip_out, uint16_t *port_out) {
    if (!va || !mem_is_committed(va + 7u)) { *ip_out = 0; *port_out = 0; return; }
    *port_out = bswap16(MR16(va + 2u));
    *ip_out = bswap32(MR32(va + 4u));
}

static void write_sockaddr(uint32_t va, uint32_t len_va, uint32_t ip, uint16_t port) {
    if (len_va && mem_is_committed(len_va + 3u)) MR32(len_va) = 16u;
    if (!va || !mem_is_committed(va + 15u)) return;
    MR16(va + 0u) = 2u; /* AF_INET */
    MR16(va + 2u) = bswap16(port);
    MR32(va + 4u) = bswap32(ip);
    MR32(va + 8u) = 0;
    MR32(va + 12u) = 0;
}

#define A(i) MR32(c->esp + 4u * (uint32_t)(i))

int ws2_call(CPU *c, const char *n, uint32_t *out_r) {
    uint32_t r = 0;
    int handled = 1;

    /* Byte-order & address helpers (lockless) */
    if (!strcmp(n, "#8") || !strcmp(n, "htonl") || !strcmp(n, "#14") || !strcmp(n, "ntohl")) {
        r = bswap32(A(0));
    } else if (!strcmp(n, "#9") || !strcmp(n, "htons") || !strcmp(n, "#15") || !strcmp(n, "ntohs")) {
        r = bswap16((uint16_t)A(0));
    } else if (!strcmp(n, "#11") || !strcmp(n, "inet_addr")) {
        uint32_t va = A(0);
        if (!va || !mem_is_committed(va)) { r = 0xffffffffu; }
        else {
            unsigned a = 0, b = 0, cc = 0, d = 0;
            if (sscanf((const char *)(g_mem + va), "%u.%u.%u.%u", &a, &b, &cc, &d) == 4 &&
                a < 256 && b < 256 && cc < 256 && d < 256) {
                r = a | (b << 8) | (cc << 16) | (d << 24);
            } else {
                r = 0xffffffffu;
            }
        }
    } else if (!strcmp(n, "#12") || !strcmp(n, "inet_ntoa")) {
        static uint32_t ntoa_va;
        if (!ntoa_va) ntoa_va = gh_alloc(32, 1, 16);
        uint32_t in = A(0);
        if (ntoa_va) {
            snprintf((char *)(g_mem + ntoa_va), 32, "%u.%u.%u.%u",
                     in & 0xffu, (in >> 8) & 0xffu, (in >> 16) & 0xffu, (in >> 24) & 0xffu);
        }
        r = ntoa_va;
    } else if (!strcmp(n, "#111") || !strcmp(n, "WSAGetLastError")) {
        r = tls_wsa_err;
    } else if (!strcmp(n, "#112") || !strcmp(n, "WSASetLastError")) {
        tls_wsa_err = A(0);
        r = 0;
    } else if (!strcmp(n, "#115") || !strcmp(n, "WSAStartup")) {
        pthread_mutex_lock(&g_ws_mu);
        g_wsa_refs++;
        mb_init();
        if (g_mb) __atomic_store_n(&g_mb->hdr[W_WANT], 1u, __ATOMIC_SEQ_CST);
        pthread_mutex_unlock(&g_ws_mu);
        uint32_t wd = A(1);
        if (wd && mem_is_committed(wd + 399u)) {
            memset(g_mem + wd, 0, 400u);
            MR16(wd + 0u) = 0x0202u;
            MR16(wd + 2u) = 0x0202u;
            snprintf((char *)(g_mem + wd + 4u), 256, "ProStreet Virtual LAN WinSock 2.0");
            snprintf((char *)(g_mem + wd + 261u), 128, "Running");
            MR16(wd + 390u) = 32767u;
            MR16(wd + 392u) = 65467u;
        }
        r = 0;
    } else if (!strcmp(n, "#116") || !strcmp(n, "WSACleanup")) {
        pthread_mutex_lock(&g_ws_mu);
        if (g_wsa_refs > 0 && --g_wsa_refs == 0 && g_mb) {
            __atomic_store_n(&g_mb->hdr[W_WANT], 0u, __ATOMIC_SEQ_CST);
        }
        pthread_mutex_unlock(&g_ws_mu);
        r = 0;
    } else if (!strcmp(n, "#55") || !strcmp(n, "gethostname")) {
        uint32_t buf = A(0), len = A(1);
        if (buf && len && mem_is_committed(buf + len - 1u)) {
            snprintf((char *)(g_mem + buf), len, "prostreet-lan");
        }
        r = 0;
    } else if (!strcmp(n, "#52") || !strcmp(n, "gethostbyname")) {
        static uint32_t he_va;
        if (!he_va) he_va = gh_alloc(64, 1, 16);
        uint32_t vip = current_vip();
        if (he_va) {
            /* hostent: +0 name, +4 aliases, +8 addrtype(2), +10 len(4), +12 addr_list -> +20 ptr, +24 0, +28 addr(be), +32 "prostreet-lan" */
            snprintf((char *)(g_mem + he_va + 32u), 32, "prostreet-lan");
            MR32(he_va + 0u) = he_va + 32u;
            MR32(he_va + 4u) = he_va + 24u;
            MR16(he_va + 8u) = 2u;
            MR16(he_va + 10u) = 4u;
            MR32(he_va + 12u) = he_va + 20u;
            MR32(he_va + 20u) = he_va + 28u;
            MR32(he_va + 24u) = 0;
            MR32(he_va + 28u) = bswap32(vip);
        }
        r = he_va;
    } else if (!strcmp(n, "#51") || !strcmp(n, "gethostbyaddr")) {
        r = 0;
    } else if (!strcmp(n, "#56") || !strcmp(n, "getprotobyname") || !strcmp(n, "#57") || !strcmp(n, "getprotobynumber")) {
        static uint32_t pe_va;
        if (!pe_va) pe_va = gh_alloc(48, 1, 16);
        if (pe_va) {
            snprintf((char *)(g_mem + pe_va + 24u), 16, "udp");
            MR32(pe_va + 0u) = pe_va + 24u;
            MR32(pe_va + 4u) = pe_va + 16u;
            MR16(pe_va + 8u) = 17u;
        }
        r = pe_va;
    } else if (!strcmp(n, "#23") || !strcmp(n, "socket")) {
        pthread_mutex_lock(&g_ws_mu);
        mb_init();
        uint32_t h = sock_alloc((int)A(1));
        pthread_mutex_unlock(&g_ws_mu);
        if (h == 0xffffffffu) tls_wsa_err = WSA_EINVAL;
        r = h;
    } else if (!strcmp(n, "#3") || !strcmp(n, "closesocket")) {
        pthread_mutex_lock(&g_ws_mu);
        Sock *s = sock_get(A(0));
        if (s) {
            if (s->type == 1 && s->state == ST_CONNECTED && s->peer_ip) {
                send_tcp_ctl(LAN_TCP_FIN, s->peer_ip, s->local_port, s->peer_port, s->conn_id);
            }
            if (s->stream) free(s->stream);
            memset(s, 0, sizeof *s);
            update_udp_ports();
            r = 0;
        } else {
            tls_wsa_err = WSA_ENOTSOCK;
            r = 0xffffffffu;
        }
        pthread_mutex_unlock(&g_ws_mu);
    } else if (!strcmp(n, "#2") || !strcmp(n, "bind")) {
        pthread_mutex_lock(&g_ws_mu);
        Sock *s = sock_get(A(0));
        if (!s) { tls_wsa_err = WSA_ENOTSOCK; r = 0xffffffffu; }
        else {
            uint32_t ip = 0; uint16_t port = 0;
            read_sockaddr(A(1), &ip, &port);
            if (!port) port = alloc_port(s->type);
            s->local_ip = ip ? ip : current_vip();
            s->local_port = port;
            update_udp_ports();
            r = 0;
        }
        pthread_mutex_unlock(&g_ws_mu);
    } else if (!strcmp(n, "#6") || !strcmp(n, "getsockname")) {
        pthread_mutex_lock(&g_ws_mu);
        Sock *s = sock_get(A(0));
        if (!s) { tls_wsa_err = WSA_ENOTSOCK; r = 0xffffffffu; }
        else { write_sockaddr(A(1), A(2), s->local_ip ? s->local_ip : current_vip(), s->local_port); r = 0; }
        pthread_mutex_unlock(&g_ws_mu);
    } else if (!strcmp(n, "#5") || !strcmp(n, "getpeername")) {
        pthread_mutex_lock(&g_ws_mu);
        Sock *s = sock_get(A(0));
        if (!s || s->state != ST_CONNECTED) { tls_wsa_err = WSA_ENOTCONN; r = 0xffffffffu; }
        else { write_sockaddr(A(1), A(2), s->peer_ip, s->peer_port); r = 0; }
        pthread_mutex_unlock(&g_ws_mu);
    } else if (!strcmp(n, "#10") || !strcmp(n, "ioctlsocket")) {
        pthread_mutex_lock(&g_ws_mu);
        drain_rx();
        Sock *s = sock_get(A(0));
        uint32_t cmd = A(1), argp = A(2);
        if (!s) { tls_wsa_err = WSA_ENOTSOCK; r = 0xffffffffu; }
        else if (cmd == 0x8004667eu /* FIONBIO */) {
            if (argp && mem_is_committed(argp + 3u)) s->nonblock = MR32(argp) != 0;
            r = 0;
        } else if (cmd == 0x4004667fu /* FIONREAD */) {
            uint32_t avail = 0;
            if (s->type == 2 && s->dg_count > 0) avail = s->dg[s->dg_head].len;
            else if (s->type == 1) avail = s->st_len;
            if (argp && mem_is_committed(argp + 3u)) MR32(argp) = avail;
            r = 0;
        } else {
            r = 0;
        }
        pthread_mutex_unlock(&g_ws_mu);
    } else if (!strcmp(n, "#21") || !strcmp(n, "setsockopt")) {
        pthread_mutex_lock(&g_ws_mu);
        Sock *s = sock_get(A(0));
        if (!s) { tls_wsa_err = WSA_ENOTSOCK; r = 0xffffffffu; }
        else {
            uint32_t lvl = A(1), opt = A(2), val = A(3);
            if (lvl == 0xffffu && val && mem_is_committed(val + 3u)) {
                if (opt == 0x0020u) s->broadcast = MR32(val) != 0;
                else if (opt == 0x0004u) s->reuseaddr = MR32(val) != 0;
            }
            r = 0;
        }
        pthread_mutex_unlock(&g_ws_mu);
    } else if (!strcmp(n, "#7") || !strcmp(n, "getsockopt")) {
        pthread_mutex_lock(&g_ws_mu);
        Sock *s = sock_get(A(0));
        if (!s) { tls_wsa_err = WSA_ENOTSOCK; r = 0xffffffffu; }
        else {
            uint32_t opt = A(2), val = A(3), len = A(4);
            if (val && mem_is_committed(val + 3u)) {
                MR32(val) = (opt == 0x1007u /* SO_ERROR */) ? s->last_err : 0u;
                if (opt == 0x1007u) s->last_err = 0;
            }
            if (len && mem_is_committed(len + 3u)) MR32(len) = 4u;
            r = 0;
        }
        pthread_mutex_unlock(&g_ws_mu);
    } else if (!strcmp(n, "#4") || !strcmp(n, "connect")) {
        pthread_mutex_lock(&g_ws_mu);
        Sock *s = sock_get(A(0));
        if (!s) { tls_wsa_err = WSA_ENOTSOCK; r = 0xffffffffu; }
        else {
            uint32_t ip = 0; uint16_t port = 0;
            read_sockaddr(A(1), &ip, &port);
            if (!s->local_port) { s->local_port = alloc_port(s->type); s->local_ip = current_vip(); update_udp_ports(); }
            s->peer_ip = ip; s->peer_port = port;
            if (s->type == 2) {
                s->state = ST_CONNECTED;
                r = 0;
            } else {
                s->conn_id = g_next_conn++;
                s->state = ST_SYN_SENT;
                send_tcp_ctl(LAN_TCP_SYN, ip, s->local_port, port, s->conn_id);
                if (s->nonblock) { tls_wsa_err = WSA_EWOULDBLOCK; r = 0xffffffffu; }
                else r = 0;
            }
        }
        pthread_mutex_unlock(&g_ws_mu);
    } else if (!strcmp(n, "#13") || !strcmp(n, "listen")) {
        pthread_mutex_lock(&g_ws_mu);
        Sock *s = sock_get(A(0));
        if (!s || s->type != 1) { tls_wsa_err = WSA_ENOTSOCK; r = 0xffffffffu; }
        else { s->state = ST_LISTEN; r = 0; }
        pthread_mutex_unlock(&g_ws_mu);
    } else if (!strcmp(n, "#1") || !strcmp(n, "accept")) {
        pthread_mutex_lock(&g_ws_mu);
        drain_rx();
        Sock *s = sock_get(A(0));
        if (!s || s->type != 1) { tls_wsa_err = WSA_ENOTSOCK; r = 0xffffffffu; }
        else if (s->acc_count == 0) { tls_wsa_err = WSA_EWOULDBLOCK; r = 0xffffffffu; }
        else {
            uint32_t ch = s->acc[s->acc_head];
            s->acc_head = (s->acc_head + 1) % ACCEPT_MAX;
            s->acc_count--;
            Sock *cs = sock_get(ch);
            if (cs) write_sockaddr(A(1), A(2), cs->peer_ip, cs->peer_port);
            r = ch;
        }
        pthread_mutex_unlock(&g_ws_mu);
    } else if (!strcmp(n, "#20") || !strcmp(n, "sendto")) {
        pthread_mutex_lock(&g_ws_mu);
        Sock *s = sock_get(A(0));
        uint32_t buf = A(1), len = A(2), to = A(4);
        if (!s) { tls_wsa_err = WSA_ENOTSOCK; r = 0xffffffffu; }
        else if (!buf || (len && !mem_is_committed(buf + len - 1u))) { tls_wsa_err = WSA_EINVAL; r = 0xffffffffu; }
        else if (len > NET_MAX_PAYLOAD) { tls_wsa_err = WSA_EMSGSIZE; r = 0xffffffffu; }
        else {
            if (!s->local_port) { s->local_port = alloc_port(s->type); s->local_ip = current_vip(); update_udp_ports(); }
            uint32_t dip = s->peer_ip; uint16_t dport = s->peer_port;
            if (to) read_sockaddr(to, &dip, &dport);
            uint32_t vip = current_vip();
            int is_bcast = (dip == NET_BROADCAST || dip == SUBNET_BCAST || (dip & 0xffu) == 0xffu);
            if (dip == 0x7f000001u || dip == vip || is_bcast) {
                deliver_udp_local(vip, s->local_port, dip, dport, g_mem + buf, (uint16_t)len);
            }
            if (dip != 0x7f000001u && dip != vip) {
                tx_enqueue(NET_KIND_LAN_UDP, dip, s->local_port, dport, g_mem + buf, len);
            }
            r = len;
        }
        pthread_mutex_unlock(&g_ws_mu);
    } else if (!strcmp(n, "#19") || !strcmp(n, "send")) {
        pthread_mutex_lock(&g_ws_mu);
        Sock *s = sock_get(A(0));
        uint32_t buf = A(1), len = A(2);
        if (!s) { tls_wsa_err = WSA_ENOTSOCK; r = 0xffffffffu; }
        else if (s->state != ST_CONNECTED) { tls_wsa_err = WSA_ENOTCONN; r = 0xffffffffu; }
        else if (s->type == 2) {
            uint32_t vip = current_vip();
            if (len > NET_MAX_PAYLOAD) { tls_wsa_err = WSA_EMSGSIZE; r = 0xffffffffu; }
            else {
                tx_enqueue(NET_KIND_LAN_UDP, s->peer_ip, s->local_port, s->peer_port, g_mem + buf, len);
                if (s->peer_ip == vip || s->peer_ip == 0x7f000001u)
                    deliver_udp_local(vip, s->local_port, s->peer_ip, s->peer_port, g_mem + buf, (uint16_t)len);
                r = len;
            }
        } else {
            uint32_t sent = 0;
            while (sent < len) {
                uint32_t chunk = len - sent;
                if (chunk > NET_MAX_PAYLOAD - NET_LAN_HDR) chunk = NET_MAX_PAYLOAD - NET_LAN_HDR;
                uint8_t pkt[NET_MAX_PAYLOAD];
                memset(pkt, 0, NET_LAN_HDR);
                pkt[0] = LAN_TCP_DATA; pkt[1] = 64;
                wr32le(pkt + 4, s->conn_id);
                memcpy(pkt + NET_LAN_HDR, g_mem + buf + sent, chunk);
                if (!tx_enqueue(NET_KIND_LAN_TCP, s->peer_ip, s->local_port, s->peer_port, pkt, NET_LAN_HDR + chunk)) break;
                sent += chunk;
            }
            if (sent == 0 && len > 0) { tls_wsa_err = WSA_EWOULDBLOCK; r = 0xffffffffu; }
            else r = sent;
        }
        pthread_mutex_unlock(&g_ws_mu);
    } else if (!strcmp(n, "#17") || !strcmp(n, "recvfrom") || !strcmp(n, "#16") || !strcmp(n, "recv")) {
        int is_from = (!strcmp(n, "#17") || !strcmp(n, "recvfrom"));
        pthread_mutex_lock(&g_ws_mu);
        drain_rx();
        Sock *s = sock_get(A(0));
        uint32_t buf = A(1), len = A(2);
        if (!s) { tls_wsa_err = WSA_ENOTSOCK; r = 0xffffffffu; }
        else if (s->type == 2) {
            if (s->dg_count == 0) { tls_wsa_err = WSA_EWOULDBLOCK; r = 0xffffffffu; }
            else {
                Dgram *d = &s->dg[s->dg_head];
                uint32_t cp = d->len < len ? d->len : len;
                if (cp && buf && mem_is_committed(buf + cp - 1u)) memcpy(g_mem + buf, d->data, cp);
                if (is_from) write_sockaddr(A(4), A(5), d->src_ip, d->src_port);
                s->dg_head = (s->dg_head + 1) % DGQ_MAX;
                s->dg_count--;
                r = cp;
            }
        } else {
            if (s->st_len == 0) {
                if (s->eof) r = 0;
                else { tls_wsa_err = WSA_EWOULDBLOCK; r = 0xffffffffu; }
            } else {
                uint32_t cp = s->st_len < len ? s->st_len : len;
                for (uint32_t i = 0; i < cp; i++) {
                    g_mem[buf + i] = s->stream[s->st_tail];
                    s->st_tail = (s->st_tail + 1) % STREAM_CAP;
                }
                s->st_len -= cp;
                r = cp;
            }
        }
        pthread_mutex_unlock(&g_ws_mu);
    } else if (!strcmp(n, "#18") || !strcmp(n, "select")) {
        pthread_mutex_lock(&g_ws_mu);
        drain_rx();
        uint32_t rfds = A(1), wfds = A(2), efds = A(3);
        uint32_t total = 0;
        if (rfds && mem_is_committed(rfds + 3u)) {
            uint32_t cnt = MR32(rfds), out = 0;
            for (uint32_t i = 0; i < cnt && i < 64u && mem_is_committed(rfds + 4u + 4u * i + 3u); i++) {
                uint32_t h = MR32(rfds + 4u + 4u * i);
                Sock *s = sock_get(h);
                if (s && ((s->type == 2 && s->dg_count > 0) ||
                          (s->type == 1 && (s->st_len > 0 || s->eof || s->acc_count > 0)))) {
                    MR32(rfds + 4u + 4u * out++) = h;
                }
            }
            MR32(rfds) = out;
            total += out;
        }
        if (wfds && mem_is_committed(wfds + 3u)) {
            uint32_t cnt = MR32(wfds), out = 0;
            for (uint32_t i = 0; i < cnt && i < 64u && mem_is_committed(wfds + 4u + 4u * i + 3u); i++) {
                uint32_t h = MR32(wfds + 4u + 4u * i);
                Sock *s = sock_get(h);
                if (s && (s->type == 2 || s->state == ST_CONNECTED)) {
                    MR32(wfds + 4u + 4u * out++) = h;
                }
            }
            MR32(wfds) = out;
            total += out;
        }
        if (efds && mem_is_committed(efds + 3u)) MR32(efds) = 0;
        r = total;
        pthread_mutex_unlock(&g_ws_mu);
    } else if (!strcmp(n, "#22") || !strcmp(n, "shutdown")) {
        r = 0;
    } else if (!strcmp(n, "WSACreateEvent")) {
        static uint32_t ev = 0x55000001u;
        r = ev++;
    } else if (!strcmp(n, "WSACloseEvent") || !strcmp(n, "WSASetEvent") || !strcmp(n, "WSAResetEvent")) {
        r = 1;
    } else if (!strcmp(n, "WSAWaitForMultipleEvents")) {
        r = 0x102u; /* WSA_WAIT_TIMEOUT */
    } else if (!strcmp(n, "WSAGetOverlappedResult")) {
        r = 0;
    } else if (!strcmp(n, "WSAIoctl")) {
        r = 0;
    } else if (!strcmp(n, "WSARecv") || !strcmp(n, "WSARecvFrom")) {
        tls_wsa_err = WSA_EWOULDBLOCK;
        r = 0xffffffffu;
    } else {
        handled = 0;
    }

    *out_r = r;
    return handled;
}
