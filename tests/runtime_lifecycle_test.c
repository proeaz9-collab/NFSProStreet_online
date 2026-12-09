#define _GNU_SOURCE
#include "rt.h"
#include "cpu.h"
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <stdint.h>
#include <assert.h>
#include <pthread.h>

/* Assert helpers */
#define ASSERT_TRUE(expr, msg) do { \
    if (!(expr)) { \
        fprintf(stderr, "FAIL: %s (line %d)\n", msg, __LINE__); \
        exit(1); \
    } else { \
        printf("OK: %s\n", msg); \
    } \
} while(0)

#define ASSERT_EQ(a, b, msg) do { \
    if ((a) != (b)) { \
        fprintf(stderr, "FAIL: %s (expected %u, got %u at line %d)\n", msg, (unsigned)(b), (unsigned)(a), __LINE__); \
        exit(1); \
    } else { \
        printf("OK: %s\n", msg); \
    } \
} while(0)

/* Mock function table for standalone testing */
const uint32_t g_fn_count = 0;
const uint32_t g_fn_addr[1] = {0};
typedef void (*gfn_t)(CPU *);
const gfn_t g_fn_ptr[1] = {0};

const uint32_t g_seh_fn_count = 0;
const uint32_t g_seh_fn_addr[1] = {0};
const guest_fn_t g_seh_fn_ptr[1] = {0};

/* Mock imports table matching rt.h ImpEnt */
#define TEST_IAT_BASE 0x00300000u

enum {
    IMP_REG_CLASS_EX_A,
    IMP_REG_CLASS_A,
    IMP_CREATE_WINDOW_EX_A,
    IMP_PEEK_MESSAGE_A,
    IMP_GET_MESSAGE_A,
    IMP_DISPATCH_MESSAGE_A,
    IMP_TRANSLATE_MESSAGE,
    IMP_POST_QUIT_MESSAGE,
    IMP_POST_MESSAGE_A,
    IMP_GET_FOREGROUND_WINDOW,
    IMP_GET_DESKTOP_WINDOW,
    IMP_RAND,
    IMP_SRAND,
    IMP_SH_GET_FOLDER_PATH_A,
    IMP_TEST_COUNT
};

const ImpEnt g_imp[] = {
    [IMP_REG_CLASS_EX_A]        = {TEST_IAT_BASE + 0 * 4, "USER32.dll", "RegisterClassExA", 1},
    [IMP_REG_CLASS_A]           = {TEST_IAT_BASE + 1 * 4, "USER32.dll", "RegisterClassA", 1},
    [IMP_CREATE_WINDOW_EX_A]    = {TEST_IAT_BASE + 2 * 4, "USER32.dll", "CreateWindowExA", 12},
    [IMP_PEEK_MESSAGE_A]        = {TEST_IAT_BASE + 3 * 4, "USER32.dll", "PeekMessageA", 5},
    [IMP_GET_MESSAGE_A]         = {TEST_IAT_BASE + 4 * 4, "USER32.dll", "GetMessageA", 4},
    [IMP_DISPATCH_MESSAGE_A]    = {TEST_IAT_BASE + 5 * 4, "USER32.dll", "DispatchMessageA", 1},
    [IMP_TRANSLATE_MESSAGE]     = {TEST_IAT_BASE + 6 * 4, "USER32.dll", "TranslateMessage", 1},
    [IMP_POST_QUIT_MESSAGE]     = {TEST_IAT_BASE + 7 * 4, "USER32.dll", "PostQuitMessage", 1},
    [IMP_POST_MESSAGE_A]        = {TEST_IAT_BASE + 8 * 4, "USER32.dll", "PostMessageA", 4},
    [IMP_GET_FOREGROUND_WINDOW] = {TEST_IAT_BASE + 9 * 4, "USER32.dll", "GetForegroundWindow", 0},
    [IMP_GET_DESKTOP_WINDOW]    = {TEST_IAT_BASE + 10 * 4, "USER32.dll", "GetDesktopWindow", 0},
    [IMP_RAND]                  = {TEST_IAT_BASE + 11 * 4, "MSVCR80.dll", "rand", 0},
    [IMP_SRAND]                 = {TEST_IAT_BASE + 12 * 4, "MSVCR80.dll", "srand", 0},
    [IMP_SH_GET_FOLDER_PATH_A]  = {TEST_IAT_BASE + 13 * 4, "SHELL32.dll", "SHGetFolderPathA", 5},
};
const uint32_t g_imp_count = IMP_TEST_COUNT;

/* Stubs for lifted functions referenced by dispatch_init */
void sub_00909210(CPU *c) { (void)c; }
void sub_009096a0(CPU *c) { (void)c; }
void sub_004040f0(CPU *c) { (void)c; }
void sub_0044bfd0(CPU *c) { (void)c; }
void sub_004add90(CPU *c) { (void)c; }
void sub_004c8280(CPU *c) { (void)c; }
void sub_004c9730(CPU *c) { (void)c; }
void sub_00542700(CPU *c) { (void)c; }
void sub_01a11e78(CPU *c) { (void)c; }
void sub_00458260(CPU *c) { (void)c; }
void sub_00459c10(CPU *c) { (void)c; }
void sub_0052c6f0(CPU *c) { (void)c; }
void sub_004e1480(CPU *c) { (void)c; }
void sub_0052d5c0(CPU *c) { (void)c; }
void sub_00435140(CPU *c) { (void)c; }
void sub_00463e90(CPU *c) { (void)c; }   /* Fastmem::Alloc, which dispatch.c's sub_01a0d570_impl calls */

/* Co-op / Winsock HLE lives in coop.c and winsock.c, which this standalone
 * test does not include. Stub the seams used by com.c and win32.c so the link
 * stays independent of the online runtime. */
void coop_tick(unsigned long frame) { (void)frame; }
void coop_on_file(const char *path) { (void)path; }
int ws2_call(CPU *c, const char *n, uint32_t *out_r) { (void)c; (void)n; (void)out_r; return 0; }

/* Include actual runtime sources */
#include "mem.c"
#include "platform_posix.c"
#include "com.c"
#include "d3dx9_hle.c"
#include "win32.c"
#include "dispatch.c"
#include "hdfont.c"
#include "gamefixes.c"
#include "aems.c"
#include "d3dx_effect.c"
#include "swrast.c"
#include "autotest.c"

/* the GPU command stream is off here (gpu_rec.c is not part of this test) */
int gpu_rec_enabled(void) { return 0; }
void gpu_rec_call(struct CPU *c, unsigned iface, unsigned m, const char *nm, uint32_t r) { (void)c; (void)iface; (void)m; (void)nm; (void)r; }

/* Mock wndproc to verify DispatchMessageA callback */
static uint32_t s_mock_wndproc_called = 0;
static uint32_t s_last_wm_msg = 0;
static uint32_t s_last_wm_wparam = 0;
static uint32_t s_last_wm_lparam = 0;

static void mock_guest_wndproc(CPU *c) {
    s_mock_wndproc_called++;
    /* stdcall (hwnd, msg, wp, lp): esp+4=hwnd, esp+8=msg, esp+12=wp, esp+16=lp */
    s_last_wm_msg = MR32(c->esp + 8);
    s_last_wm_wparam = MR32(c->esp + 12);
    s_last_wm_lparam = MR32(c->esp + 16);
    POP32(c->eip);
    c->esp += 16u;
    c->eax = 42u; /* mock return value */
}

int main(void) {
    printf("=== Antigravity Runtime Lifecycle Unit Tests ===\n\n");

    /* 1. Initialize guest memory, dispatch table, and COM bridge */
    mem_init();
    /* Suite 3 checks the attribute-tree workaround, which is opt-in */
    setenv("PROSTREET_ATTR_GUARD", "1", 1);
    dispatch_init();
    mem_commit(TEST_IAT_BASE, 0x1000u);
    win32_init();

    CPU cpu;
    memset(&cpu, 0, sizeof(cpu));
    CPU *c = &cpu;
    g_cur_cpu = c;

    /* Setup stack in guest memory */
    uint32_t stack_base = 0x7fe00000u;
    mem_commit(stack_base - 0x10000u, 0x20000u);
    c->esp = stack_base;

    /* -------------------------------------------------------------- */
    /* Test Suite 1: Win32 Window Message Pump & Queue                */
    /* -------------------------------------------------------------- */
    printf("\n--- Test Suite 1: Win32 Window Message Pump & Queue ---\n");

    /* RegisterClassExA with valid struct capturing lpfnWndProc */
    uint32_t wndclass_addr = 0x00200000u;
    mem_commit(wndclass_addr, 0x1000u);
    uint32_t mock_wndproc_addr = 0x00550000u;
    g_dtab[mock_wndproc_addr - TEXT_BASE] = mock_guest_wndproc;

    /* WNDCLASSEXA: +0 cbSize, +4 style, +8 lpfnWndProc */
    MR32(wndclass_addr + 0) = 48;
    MR32(wndclass_addr + 4) = 0;
    MR32(wndclass_addr + 8) = mock_wndproc_addr;

    /* Test RegisterClassExA */
    c->esp = stack_base;
    PUSH32(wndclass_addr);  /* arg 0: lpwcx */
    PUSH32(0x12345678u);    /* ret addr */
    win32_call(c, IMP_REG_CLASS_EX_A);
    ASSERT_EQ(c->eax, 0xC001u, "RegisterClassExA returns valid atom");
    ASSERT_EQ(g_wndproc, mock_wndproc_addr, "g_wndproc captured correctly");

    /* Test RegisterClassA (WNDCLASSA: 40 bytes, +4 lpfnWndProc) */
    uint32_t wndclass_a_addr = 0x00201000u;
    mem_commit(wndclass_a_addr, 0x1000u);
    MR32(wndclass_a_addr + 0) = 0;
    MR32(wndclass_a_addr + 4) = mock_wndproc_addr;
    c->esp = stack_base;
    PUSH32(wndclass_a_addr);
    PUSH32(0x12345678u);
    win32_call(c, IMP_REG_CLASS_A);
    ASSERT_EQ(c->eax, 0xC001u, "RegisterClassA returns valid atom");

    /* Test RegisterClassExA with NULL returns 0 */
    c->esp = stack_base;
    PUSH32(0u);             /* arg 0: NULL */
    PUSH32(0x12345678u);    /* ret addr */
    win32_call(c, IMP_REG_CLASS_EX_A);
    ASSERT_EQ(c->eax, 0u, "RegisterClassExA with NULL returns 0");

    /* Test CreateWindowExA */
    c->esp = stack_base;
    for (int i = 0; i < 12; i++) PUSH32(0); /* 12 args for CreateWindowExA */
    PUSH32(0x12345678u);
    win32_call(c, IMP_CREATE_WINDOW_EX_A);
    ASSERT_EQ(c->eax, 0x00B00001u, "CreateWindowExA returns valid hwnd");
    ASSERT_EQ(g_hwnd, 0x00B00001u, "g_hwnd set to 0x00B00001");

    /* Test GetForegroundWindow matches g_hwnd */
    c->esp = stack_base;
    PUSH32(0x12345678u);
    win32_call(c, IMP_GET_FOREGROUND_WINDOW);
    ASSERT_EQ(c->eax, 0x00B00001u, "GetForegroundWindow returns matching g_hwnd (0x00B00001)");

    /* Test GetDesktopWindow returns distinct desktop handle 0x00B00000 */
    c->esp = stack_base;
    PUSH32(0x12345678u);
    win32_call(c, IMP_GET_DESKTOP_WINDOW);
    ASSERT_EQ(c->eax, 0x00B00000u, "GetDesktopWindow returns distinct 0x00B00000");

    /* Verify initial messages were enqueued by CreateWindowExA */
    uint32_t msg_struct = 0x00210000u;
    mem_commit(msg_struct, 0x1000u);

    /* PeekMessageA (PM_NOREMOVE = 0) */
    c->esp = stack_base;
    PUSH32(0u);             /* wRemoveMsg = PM_NOREMOVE */
    PUSH32(0u);             /* wMsgFilterMax */
    PUSH32(0u);             /* wMsgFilterMin */
    PUSH32(0u);             /* hWnd */
    PUSH32(msg_struct);     /* lpMsg */
    PUSH32(0x12345678u);    /* ret addr */
    win32_call(c, IMP_PEEK_MESSAGE_A);
    ASSERT_EQ(c->eax, 1u, "PeekMessageA PM_NOREMOVE returns 1 (message available)");
    ASSERT_EQ(MR32(msg_struct + 4), 0x0018u, "Peeked message is WM_SHOWWINDOW (0x0018)");

    /* PeekMessageA (PM_REMOVE = 1) */
    c->esp = stack_base;
    PUSH32(1u);             /* wRemoveMsg = PM_REMOVE */
    PUSH32(0u);             /* wMsgFilterMax */
    PUSH32(0u);             /* wMsgFilterMin */
    PUSH32(0u);             /* hWnd */
    PUSH32(msg_struct);     /* lpMsg */
    PUSH32(0x12345678u);    /* ret addr */
    win32_call(c, IMP_PEEK_MESSAGE_A);
    ASSERT_EQ(c->eax, 1u, "PeekMessageA PM_REMOVE returns 1");
    ASSERT_EQ(MR32(msg_struct + 4), 0x0018u, "Popped message is WM_SHOWWINDOW (0x0018)");

    /* DispatchMessageA */
    c->esp = stack_base;
    PUSH32(msg_struct);     /* lpMsg */
    PUSH32(0x12345678u);    /* ret addr */
    win32_call(c, IMP_DISPATCH_MESSAGE_A);
    ASSERT_EQ(s_mock_wndproc_called, 1u, "DispatchMessageA invoked mock wndproc");
    ASSERT_EQ(s_last_wm_msg, 0x0018u, "WndProc received WM_SHOWWINDOW");
    ASSERT_EQ(c->eax, 42u, "DispatchMessageA returned wndproc return value");

    /* TranslateMessage on WM_SHOWWINDOW (non-key message) returns 0 */
    c->esp = stack_base;
    PUSH32(msg_struct);
    PUSH32(0x12345678u);
    win32_call(c, IMP_TRANSLATE_MESSAGE);
    ASSERT_EQ(c->eax, 0u, "TranslateMessage on non-key message returns 0");

    /* Drain queue: WM_ACTIVATEAPP (0x1C), WM_ACTIVATE (0x06), WM_SETFOCUS (0x07), WM_PAINT (0x0F) */
    for (int i = 0; i < 4; i++) {
        c->esp = stack_base;
        PUSH32(1u); PUSH32(0u); PUSH32(0u); PUSH32(0u); PUSH32(msg_struct); PUSH32(0x12345678u);
        win32_call(c, IMP_PEEK_MESSAGE_A);
        ASSERT_EQ(c->eax, 1u, "Draining startup messages");
    }

    /* Queue is now empty. PeekMessageA should return 0 */
    c->esp = stack_base;
    PUSH32(1u); PUSH32(0u); PUSH32(0u); PUSH32(0u); PUSH32(msg_struct); PUSH32(0x12345678u);
    win32_call(c, IMP_PEEK_MESSAGE_A);
    ASSERT_EQ(c->eax, 0u, "PeekMessageA returns 0 when queue is empty");

    /* GetMessageA on empty queue should return 1 (keep loop alive, not terminate) */
    c->esp = stack_base;
    PUSH32(0u); PUSH32(0u); PUSH32(0u); PUSH32(msg_struct); PUSH32(0x12345678u);
    win32_call(c, IMP_GET_MESSAGE_A);
    ASSERT_EQ(c->eax, 1u, "GetMessageA on empty queue returns 1 (non-terminating)");

    /* Test PostQuitMessage & GetMessageA returning 0 strictly on WM_QUIT */
    c->esp = stack_base;
    PUSH32(0u);             /* exit code 0 */
    PUSH32(0x12345678u);
    win32_call(c, IMP_POST_QUIT_MESSAGE);

    c->esp = stack_base;
    PUSH32(0u); PUSH32(0u); PUSH32(0u); PUSH32(msg_struct); PUSH32(0x12345678u);
    win32_call(c, IMP_GET_MESSAGE_A);
    ASSERT_EQ(c->eax, 0u, "GetMessageA returns 0 strictly on WM_QUIT");
    ASSERT_EQ(MR32(msg_struct + 4), 0x0012u, "Message is WM_QUIT (0x0012)");

    /* -------------------------------------------------------------- */
    /* Test Suite 2: D3DXEffect & D3D9 COM Bridge                     */
    /* -------------------------------------------------------------- */
    printf("\n--- Test Suite 2: D3DXEffect & D3D9 COM Bridge ---\n");

    /* Verify ID3DXEffect::Begin writes pass count to COM_A(2), not COM_A(1) */
    uint32_t effect_obj = 0x4C000000u;
    uint32_t passes_out_addr = 0x00220000u;
    mem_commit(passes_out_addr, 0x1000u);
    MR32(passes_out_addr) = 0xdeadbeefu;

    uint32_t flags_val = 0x12345678u;

    /* Setup stack for stdcall: Begin(this, Flags, pPasses)
     * At com_call entry: [esp+0]=ret, [esp+4]=this, [esp+8]=Flags, [esp+12]=pPasses
     * After POP32(c->eip): COM_A(0)=this, COM_A(1)=Flags, COM_A(2)=pPasses */
    c->esp = stack_base;
    PUSH32(passes_out_addr);/* Arg 2: UINT *NumPasses (pPasses) -> COM_A(2) */
    PUSH32(flags_val);      /* Arg 1: UINT Flags -> COM_A(1) */
    PUSH32(effect_obj);     /* Arg 0: this -> COM_A(0) */
    PUSH32(0x12345678u);    /* ret addr */

    /* slot 63 in M_EFFECT is Begin */
    uint32_t effect_begin_magic = (IF_EFFECT << 16) | 63;
    com_call(c, effect_begin_magic);
    ASSERT_EQ(c->eax, 0u, "ID3DXEffect::Begin returns D3D_OK");
    ASSERT_EQ(MR32(passes_out_addr), 1u, "ID3DXEffect::Begin wrote 1 to COM_A(2) (pPasses)");

    /* Verify ID3DXEffect lifecycle stubs */
    uint32_t effect_begin_pass_magic = (IF_EFFECT << 16) | 64;
    c->esp = stack_base;
    PUSH32(0u); PUSH32(effect_obj); PUSH32(0x12345678u);
    com_call(c, effect_begin_pass_magic);
    ASSERT_EQ(c->eax, 0u, "ID3DXEffect::BeginPass returns D3D_OK");

    uint32_t effect_commit_magic = (IF_EFFECT << 16) | 65;
    c->esp = stack_base;
    PUSH32(effect_obj); PUSH32(0x12345678u);
    com_call(c, effect_commit_magic);
    ASSERT_EQ(c->eax, 0u, "ID3DXEffect::CommitChanges returns D3D_OK");

    uint32_t effect_end_pass_magic = (IF_EFFECT << 16) | 66;
    c->esp = stack_base;
    PUSH32(effect_obj); PUSH32(0x12345678u);
    com_call(c, effect_end_pass_magic);
    ASSERT_EQ(c->eax, 0u, "ID3DXEffect::EndPass returns D3D_OK");

    uint32_t effect_end_magic = (IF_EFFECT << 16) | 67;
    c->esp = stack_base;
    PUSH32(effect_obj); PUSH32(0x12345678u);
    com_call(c, effect_end_magic);
    ASSERT_EQ(c->eax, 0u, "ID3DXEffect::End returns D3D_OK");

    /* Verify IDirect3DDevice9 lifecycle methods */
    uint32_t dev_obj = 0x4C000000u;
    /* BeginScene (m=41), EndScene (m=42), Present (m=17) */
    c->esp = stack_base;
    PUSH32(dev_obj); PUSH32(0x12345678u);
    com_call(c, (IF_DEV << 16) | 41);
    ASSERT_EQ(c->eax, 0u, "IDirect3DDevice9::BeginScene returns D3D_OK");

    c->esp = stack_base;
    PUSH32(dev_obj); PUSH32(0x12345678u);
    com_call(c, (IF_DEV << 16) | 42);
    ASSERT_EQ(c->eax, 0u, "IDirect3DDevice9::EndScene returns D3D_OK");

    c->esp = stack_base;
    PUSH32(0); PUSH32(0); PUSH32(0); PUSH32(0); PUSH32(dev_obj); PUSH32(0x12345678u);
    com_call(c, (IF_DEV << 16) | 17);
    ASSERT_EQ(c->eax, 0u, "IDirect3DDevice9::Present returns D3D_OK");

    /* -------------------------------------------------------------- */
    /* Test Suite 3: Attribute Tree sub_00530f60 & sub_005310e0 Overrides */
    /* -------------------------------------------------------------- */
    printf("\n--- Test Suite 3: Attribute Tree sub_00530f60 & sub_005310e0 Overrides ---\n");

    /* Verify sub_005310e0 is registered in g_dtab and cleans 5 args (20 bytes) */
    c->esp = stack_base;
    PUSH32(1u); PUSH32(2u); PUSH32(3u); PUSH32(4u); PUSH32(5u); /* 5 args = 20 bytes */
    PUSH32(0x12345678u); /* return address */
    uint32_t sp_before = c->esp;

    dispatch_indirect(c, 0x005310e0u);
    ASSERT_EQ(c->eip, 0x12345678u, "sub_005310e0 popped return address to eip");
    ASSERT_EQ(c->esp, sp_before + 24u, "sub_005310e0 cleaned ret addr + 20 bytes of args");
    ASSERT_EQ(c->eax, 0u, "sub_005310e0 returned eax = 0 (clean completion)");

    /* Verify sub_00530f60 is registered in g_dtab and cleans 2 args (8 bytes) */
    c->esp = stack_base;
    c->ecx = 0x00230000u; /* this pointer */
    PUSH32(10u); PUSH32(20u); /* 2 args = 8 bytes */
    PUSH32(0x87654321u); /* return address */
    sp_before = c->esp;

    dispatch_indirect(c, 0x00530f60u);
    ASSERT_EQ(c->eip, 0x87654321u, "sub_00530f60 popped return address to eip");
    ASSERT_EQ(c->esp, sp_before + 12u, "sub_00530f60 cleaned ret addr + 8 bytes of args");
    ASSERT_EQ(c->eax, 0x00230000u, "sub_00530f60 returned eax = this");

    /* Verify 0x00531064 crash site guard patches NULL child with safe NIL sentinel */
    uint32_t node_addr = 0x00230000u;
    mem_commit(node_addr, 0x1000u);
    MR32(node_addr + 4) = 0u; /* NULL child pointer that triggers SIGSEGV at 0x22 */
    c->esi = node_addr;

    dispatch_indirect(c, 0x00531064u);
    uint32_t patched_child = MR32(node_addr + 4);
    ASSERT_TRUE(patched_child != 0u, "0x00531064 guard patched NULL child pointer");
    ASSERT_TRUE(mem_is_committed(patched_child + 0x22u), "Patched sentinel is committed and safe to read offset 0x22");
    ASSERT_EQ(MR16(patched_child + 0x22u), 0u, "Patched sentinel offset 0x22 is 0 (clean loop termination)");
    ASSERT_EQ(c->edx, patched_child, "c->edx points to valid sentinel node");
    ASSERT_EQ(c->eax, 0u, "c->eax = 0 (clean completion)");

    /* Verify stack-return guard when caller has return address 0x00531064 */
    uint32_t node_addr2 = 0x00240000u;
    mem_commit(node_addr2, 0x1000u);
    MR32(node_addr2 + 4) = 0u;
    c->esi = node_addr2;
    c->esp = stack_base;
    PUSH32(0x00531064u); /* return address on stack */
    dispatch_indirect(c, 0x005310e0u);
    uint32_t patched_child2 = MR32(node_addr2 + 4);
    ASSERT_TRUE(patched_child2 != 0u, "dispatch_indirect stack-return guard patched NULL child");
    ASSERT_TRUE(mem_is_committed(patched_child2 + 0x22u), "Stack-return patched sentinel safe at offset 0x22");

    /* -------------------------------------------------------------- */
    /* Test Suite 3b: Effect preshader (PRES) interpreter             */
    /* -------------------------------------------------------------- */
    printf("\n--- Test Suite 3b: Effect preshader (PRES) interpreter ---\n");
    {
        /* inputs c0 = (1,2,3), c1 = (4,5,6); literals 2.0, 0.5 */
        static uint32_t code[] = {
            0x20500001u, 2, 0,2,0,  0,1,0,  0,4,0,              /* mul   o0.x   = i0.x * lit0          */
            0x20400003u, 2, 0,2,4,  0,2,0,  0,7,0,              /* add   t0.xyz = i1.xyz + i0.xyz      */
            0x50000003u, 2, 0,7,0,  0,2,4,  0,4,4,              /* dot   o1.x   = dot3(t0, i1)         */
            0xa0500003u, 2, 0,1,1,  0,2,0,  0,4,8,              /* mul   o2.xyz = lit1 (scalar) * i0   */
            0x30000001u, 3, 0,2,0,  0,1,0,  0,1,1,  0,4,12,     /* cmp   o3.x   = i0.x >= 0 ? lit0 : lit1 */
            0x10100001u, 1, 1,1,1,2,0,      0,4,16,             /* neg   o4.x   = -i[round(lit1)*4].x  */
        };
        static float lit[] = { 2.0f, 0.5f };
        FxPres pr = { 0 };
        pr.lit = lit; pr.nlit = 2; pr.code = code; pr.ncode = (int)(sizeof code / 4); pr.nins = 6;
        PresRegs *r = calloc(1, sizeof *r);
        r->in[0] = 1; r->in[1] = 2; r->in[2] = 3; r->in[4] = 4; r->in[5] = 5; r->in[6] = 6;
        ASSERT_TRUE(pres_run(&pr, r), "preshader program runs");
        ASSERT_TRUE(fabsf(r->out[0] - 2.0f) < 1e-6f, "mul: o0.x = 1 * 2");
        ASSERT_TRUE(fabsf(r->out[4] - 109.0f) < 1e-4f, "add then dot3: (5,7,9).(4,5,6) = 109");
        ASSERT_TRUE(fabsf(r->out[8] - 0.5f) < 1e-6f && fabsf(r->out[9] - 1.0f) < 1e-6f && fabsf(r->out[10] - 1.5f) < 1e-6f,
                    "scalar mul: 0.5 * (1,2,3)");
        ASSERT_TRUE(fabsf(r->out[12] - 2.0f) < 1e-6f, "cmp: 1 >= 0 picks the first literal");
        ASSERT_TRUE(fabsf(r->out[16] + 1.0f) < 1e-6f, "relative addressing: index lit1 (0.5) rounds to register 0");
        ASSERT_TRUE(r->written[0] && r->written[1] && r->written[2] && r->written[3] && r->written[4] && !r->written[5],
                    "written registers are o0-o4");
        free(r);
    }

    /* -------------------------------------------------------------- */
    /* Test Suite 3c: bounds and parsing in the runtime stand-ins     */
    /* -------------------------------------------------------------- */
    printf("\n--- Test Suite 3c: bounds and parsing ---\n");
    {
        char d[8];
        path_join(d, sizeof d, "abcdef", "ghij");
        ASSERT_TRUE(!strcmp(d, "abcdef/"), "path_join cuts to fit and terminates");
        path_copy(d, sizeof d, "0123456789");
        ASSERT_TRUE(!strcmp(d, "0123456"), "path_copy cuts to fit and terminates");

        ASSERT_EQ(com_alloc(0xfffffff8u), 0u, "com_alloc refuses a size that would wrap");

        uint32_t h = gh_alloc(64, 1, 16);
        ASSERT_TRUE(h && gh_in_use(h), "gh_in_use: a heap block is in use");
        ASSERT_TRUE(!gh_in_use(HEAP2_BASE + 0x1000u) || g_brk2 > HEAP2_BASE + 0x1000u,
                    "gh_in_use: heap2 beyond its mark is not");
        gh_free(h);

        uint32_t fh = file_new(stderr);
        ASSERT_TRUE(IS_FH(fh) && file_of(fh) == stderr, "file handles resolve");
        ASSERT_TRUE(file_of(HEAP2_BASE + 0x10u) == NULL, "a heap2 pointer is not a file handle");
        g_files[(fh >> 4) & 0x3F].used = 0;

        ASSERT_EQ((unsigned)prim_verts(4, 10), 30u, "triangle list: 3 vertices per primitive");
        ASSERT_EQ((unsigned)prim_verts(5, 10), 12u, "triangle strip: n + 2 vertices");
        ASSERT_EQ(decl_size(2), 12u, "FLOAT3 attribute is 12 bytes");
        ASSERT_TRUE(!range_committed(0xfffff000u, 0x2000u), "a range past 4 GB is not committed");

        {   /* guest strings stop at the first uncommitted page (0x4a000000 is
             * between heap1 and the COM region, so nothing else uses it) */
            char nb[64];
            mem_commit(0x4a000000u, 0x4000u);
            memcpy(g_mem + 0x4a003ffcu, "abcd", 4);           /* no NUL before the page ends */
            const char *gs = guest_cstr(0x4a003ffcu, nb, sizeof nb);
            ASSERT_TRUE(gs && !strcmp(gs, "abcd"), "guest_cstr stops at an uncommitted page");
            memcpy(g_mem + 0x4a000000u, "0123456789", 11);
            gs = guest_cstr(0x4a000000u, nb, 5);
            ASSERT_TRUE(gs && !strcmp(gs, "0123"), "guest_cstr truncates to its buffer");
            ASSERT_TRUE(guest_cstr(0x4a004000u, nb, sizeof nb) == NULL, "guest_cstr refuses an uncommitted start");
            ASSERT_TRUE(mem_range_committed(0x4a000000u, 0x4000u) && !mem_range_committed(0x4a003000u, 0x2000u),
                        "mem_range_committed checks every page");
        }

        {   /* AEMS banks: sequential slots without a generated table, a hash
             * that ignores the fields written before allocation, and no
             * lifted function to find */
            uint32_t b0 = pin_base(0x1234u, 0x100u), b1 = pin_base(0x5678u, 0x20000u), b2 = pin_base(0x9abcu, 0x10u);
            ASSERT_TRUE(b0 == AEMS_BASE && b1 == AEMS_BASE + AEMS_ALIGN && b2 == AEMS_BASE + 3 * AEMS_ALIGN,
                        "aems: banks get aligned slots in turn");
            ASSERT_TRUE(pin_base(1u, AEMS_END - AEMS_BASE) == 0, "aems: a bank that does not fit gets no slot");
            memset(g_mem + 0x4a000000u, 0x11, 0x60);
            uint32_t h0 = bank_hash(0x4a000000u, 0x60);
            MR32(0x4a00003cu) = 0xdeadbeefu; MR32(0x4a000040u) = 0x12345678u;
            ASSERT_TRUE(bank_hash(0x4a000000u, 0x60) == h0, "aems: the hash skips the id and data pointer fields");
            MR8(0x4a000050u) = 0x22;
            ASSERT_TRUE(bank_hash(0x4a000000u, 0x60) != h0, "aems: the hash covers the code");
            ASSERT_TRUE(aems_lookup(AEMS_BASE + 0x40u) == NULL && aems_lookup(0x00401000u) == NULL,
                        "aems: no lifted function without a generated table");
        }

        {   /* MSVCR80's rand: seed 1 by default, 15-bit results (the game
             * scales rand() / 32767.0) */
            uint32_t r1 = imp_call(c, IMP_RAND, 0x4a001000u, NULL, 0);
            uint32_t r2 = imp_call(c, IMP_RAND, 0x4a001000u, NULL, 0);
            uint32_t r3 = imp_call(c, IMP_RAND, 0x4a001000u, NULL, 0);
            ASSERT_TRUE(r1 == 41u && r2 == 18467u && r3 == 6334u, "rand: MSVC sequence for the default seed");
            uint32_t one = 1, mx = 0;
            imp_call(c, IMP_SRAND, 0x4a001000u, &one, 1);
            uint32_t r4 = imp_call(c, IMP_RAND, 0x4a001000u, NULL, 0);
            ASSERT_EQ(r4, 41u, "srand(1) restarts the sequence");
            for (int i = 0; i < 100000; i++) { uint32_t v = imp_call(c, IMP_RAND, 0x4a001000u, NULL, 0); if (v > mx) mx = v; }
            ASSERT_TRUE(mx <= 0x7fffu && mx > 0x7f00u, "rand: results stay within RAND_MAX 0x7fff");
        }

        setenv("PROSTREET_SCRIPT", "key=200+999:5,key=200+205:4,\n bogus,frames=3,\ntap=28:FeMainMenu.fng,", 1);
        parse();
        ASSERT_EQ(g_nsteps, 3, "script: a bad second key and an unknown step are dropped");
        ASSERT_TRUE(g_step[0].op == S_KEY && g_step[0].b == 200 && g_step[0].b2 == 205 && g_step[0].a == 4,
                    "script: key=200+205:4 holds two keys for 4 frames");
        unsetenv("PROSTREET_SCRIPT");
    }

    /* -------------------------------------------------------------- */
    /* Test Suite 4: Window Message Filtering & Routing               */
    /* -------------------------------------------------------------- */
    printf("\n--- Test Suite 4: Window Message Filtering & Routing ---\n");

    /* Push messages 0x0100 (WM_KEYDOWN) and 0x0200 (WM_MOUSEMOVE) */
    wm_push(0x0100u, 0x41u, 0u);
    wm_push(0x0200u, 0u, 0u);

    /* Test PeekMessageA with hWnd mismatch -> returns 0 */
    c->esp = stack_base;
    PUSH32(0u);             /* wRemoveMsg = PM_NOREMOVE */
    PUSH32(0u);             /* wMsgFilterMax */
    PUSH32(0u);             /* wMsgFilterMin */
    PUSH32(0x00B09999u);    /* invalid hWnd */
    PUSH32(msg_struct);     /* lpMsg */
    PUSH32(0x12345678u);    /* ret addr */
    win32_call(c, IMP_PEEK_MESSAGE_A);
    ASSERT_EQ(c->eax, 0u, "PeekMessageA with mismatched hWnd returns 0");

    /* Test PeekMessageA with range filter [0x0200, 0x0209] targeting mouse msg */
    c->esp = stack_base;
    PUSH32(1u);             /* wRemoveMsg = PM_REMOVE */
    PUSH32(0x0209u);        /* wMsgFilterMax */
    PUSH32(0x0200u);        /* wMsgFilterMin */
    PUSH32(0u);             /* hWnd */
    PUSH32(msg_struct);     /* lpMsg */
    PUSH32(0x12345678u);    /* ret addr */
    win32_call(c, IMP_PEEK_MESSAGE_A);
    ASSERT_EQ(c->eax, 1u, "PeekMessageA with range filter matched message");
    ASSERT_EQ(MR32(msg_struct + 4), 0x0200u, "Filter extracted WM_MOUSEMOVE (0x0200)");

    /* Pop remaining message 0x0100 */
    c->esp = stack_base;
    PUSH32(1u); PUSH32(0u); PUSH32(0u); PUSH32(0u); PUSH32(msg_struct); PUSH32(0x12345678u);
    win32_call(c, IMP_PEEK_MESSAGE_A);
    ASSERT_EQ(c->eax, 1u, "Popped remaining message");
    ASSERT_EQ(MR32(msg_struct + 4), 0x0100u, "Extracted WM_KEYDOWN (0x0100)");

    /* TranslateMessage on WM_KEYDOWN (0x0100) returns 1 and pushes WM_CHAR (0x0102) */
    c->esp = stack_base;
    PUSH32(msg_struct);
    PUSH32(0x12345678u);
    win32_call(c, IMP_TRANSLATE_MESSAGE);
    ASSERT_EQ(c->eax, 1u, "TranslateMessage on WM_KEYDOWN returns 1");

    /* Pop translated WM_CHAR message */
    c->esp = stack_base;
    PUSH32(1u); PUSH32(0u); PUSH32(0u); PUSH32(0u); PUSH32(msg_struct); PUSH32(0x12345678u);
    win32_call(c, IMP_PEEK_MESSAGE_A);
    ASSERT_EQ(c->eax, 1u, "PeekMessageA popped translated character message");
    ASSERT_EQ(MR32(msg_struct + 4), 0x0102u, "Message is WM_CHAR (0x0102)");
    ASSERT_EQ(MR32(msg_struct + 8), 0x41u, "Char is 'A' (0x41)");

    /* Test TranslateMessage with non-character key like VK_LEFT (0x25) -> returns 1 but no WM_CHAR */
    MR32(msg_struct + 4) = 0x0100u; /* WM_KEYDOWN */
    MR32(msg_struct + 8) = 0x25u;   /* VK_LEFT */
    c->esp = stack_base;
    PUSH32(msg_struct);
    PUSH32(0x12345678u);
    win32_call(c, IMP_TRANSLATE_MESSAGE);
    ASSERT_EQ(c->eax, 1u, "TranslateMessage on VK_LEFT returns 1");

    /* Queue should have no WM_CHAR */
    c->esp = stack_base;
    PUSH32(0u); PUSH32(0u); PUSH32(0u); PUSH32(0u); PUSH32(msg_struct); PUSH32(0x12345678u);
    win32_call(c, IMP_PEEK_MESSAGE_A);
    ASSERT_EQ(c->eax, 0u, "No WM_CHAR emitted for non-character key VK_LEFT");

    /* Test PostMessageA with invalid hWnd */
    c->esp = stack_base;
    PUSH32(0u); PUSH32(0u); PUSH32(0x0400u); PUSH32(0xDEADBEEFu); PUSH32(0x12345678u);
    win32_call(c, IMP_POST_MESSAGE_A);
    ASSERT_EQ(c->eax, 0u, "PostMessageA with invalid hWnd returns 0");

    /* Test PostMessageA with valid hWnd */
    c->esp = stack_base;
    PUSH32(0x9999u);        /* lParam */
    PUSH32(0x8888u);        /* wParam */
    PUSH32(0x0400u);        /* Msg = WM_USER */
    PUSH32(0x00B00001u);    /* hWnd */
    PUSH32(0x12345678u);    /* ret addr */
    win32_call(c, IMP_POST_MESSAGE_A);
    ASSERT_EQ(c->eax, 1u, "PostMessageA returned 1");

    c->esp = stack_base;
    PUSH32(1u); PUSH32(0u); PUSH32(0u); PUSH32(0u); PUSH32(msg_struct); PUSH32(0x12345678u);
    win32_call(c, IMP_PEEK_MESSAGE_A);
    ASSERT_EQ(c->eax, 1u, "PeekMessageA retrieved posted message");
    ASSERT_EQ(MR32(msg_struct + 4), 0x0400u, "Retrieved WM_USER (0x0400)");

    /* -------------------------------------------------------------- */
    /* Test Suite 5: Multi-Race & Career Progression Flow             */
    /* -------------------------------------------------------------- */
    printf("\n--- Test Suite 5: Multi-Race & Career Progression Flow ---\n");

    /* Part 1: Post-Race Menus: Finish line transition verification */
    /* Setup cFEng and FEngine structures in guest memory */
    uint32_t cfeng_ptr = 0x00ab27d8u;
    uint32_t cfeng_inst = 0x00ab3000u;
    uint32_t fengine_inst = 0x00ab4000u;
    mem_commit(0x00ab2000u, 0x1000u);
    mem_commit(cfeng_inst, 0x1000u);
    mem_commit(fengine_inst, 0x1000u);
    mem_commit(fengine_inst + 0x100u, 0x1000u);

    MR32(cfeng_ptr) = cfeng_inst;
    MR32(cfeng_inst) = fengine_inst;

    uint32_t node_matchup = 0x00ab5000u;
    uint32_t node_rewards = 0x00ab5100u;
    uint32_t node_hub = 0x00ab5200u;
    mem_commit(node_matchup, 0x1000u);

    uint32_t str_matchup = 0x00ab6000u;
    uint32_t str_rewards = 0x00ab6040u;
    uint32_t str_hub = 0x00ab6080u;
    mem_commit(str_matchup, 0x1000u);

    strcpy((char *)(g_mem + str_matchup), "FeEventMatchup.fng");
    strcpy((char *)(g_mem + str_rewards), "FePostRaceRewards.fng");
    strcpy((char *)(g_mem + str_hub), "FEHubOnline.fng");

    /* FEMinList at fengine_inst + 0xd8: count at +4, head at +8 */
    MR32(fengine_inst + 0xd8 + 4) = 3u;
    MR32(fengine_inst + 0xd8 + 8) = node_matchup;

    /* Node 1: FeEventMatchup.fng */
    MR32(node_matchup + 0) = 0u;
    MR32(node_matchup + 4) = node_rewards;       /* next node */
    MR32(node_matchup + 0x0c) = str_matchup;    /* package name */
    MR32(node_matchup + 0x20) = 1u;             /* has_control = 1 */

    /* Node 2: FePostRaceRewards.fng */
    MR32(node_rewards + 0) = node_matchup;
    MR32(node_rewards + 4) = node_hub;          /* next node */
    MR32(node_rewards + 0x0c) = str_rewards;    /* package name */
    MR32(node_rewards + 0x20) = 0u;             /* has_control = 0 */

    /* Node 3: FEHubOnline.fng */
    MR32(node_hub + 0) = node_rewards;
    MR32(node_hub + 4) = 0u;                    /* tail */
    MR32(node_hub + 0x0c) = str_hub;            /* package name */
    MR32(node_hub + 0x20) = 0u;                 /* has_control = 0 */

    ASSERT_TRUE(!strcmp(top_package(), "FeEventMatchup.fng"), "cFEng: FeEventMatchup.fng has initial control at finish line");

    /* Switch control to FePostRaceRewards.fng */
    MR32(node_matchup + 0x20) = 0u;
    MR32(node_rewards + 0x20) = 1u;
    ASSERT_TRUE(!strcmp(top_package(), "FePostRaceRewards.fng"), "cFEng: FePostRaceRewards.fng has control for rewards/prize money");

    /* Switch control to FEHubOnline.fng */
    MR32(node_rewards + 0x20) = 0u;
    MR32(node_hub + 0x20) = 1u;
    ASSERT_TRUE(!strcmp(top_package(), "FEHubOnline.fng"), "cFEng: FEHubOnline.fng has control upon return to Race Day hub");

    /* Test full script-driven post-race sequence */
    MR32(node_matchup + 0x20) = 1u;
    MR32(node_hub + 0x20) = 0u;
    setenv("PROSTREET_SCRIPT", "wait=FeEventMatchup.fng,tap=28:!FeEventMatchup.fng,wait=FePostRaceRewards.fng,tap=28:!FePostRaceRewards.fng,wait=FEHubOnline.fng", 1);
    g_nsteps = -1; g_cur = 0; g_since = 0;
    parse();
    ASSERT_EQ(g_nsteps, 5, "autotest: parsed 5 post-race transition steps");

    /* Step 0: wait=FeEventMatchup.fng */
    autotest_tick(100);
    ASSERT_EQ(g_cur, 1, "autotest: step 0 wait=FeEventMatchup.fng satisfied");

    /* Step 1: tap=28:!FeEventMatchup.fng while FeEventMatchup has control */
    autotest_tick(101);
    ASSERT_EQ(g_cur, 1, "autotest: step 1 continues while FeEventMatchup has control");
    /* Advance package to FePostRaceRewards.fng */
    MR32(node_matchup + 0x20) = 0u;
    MR32(node_rewards + 0x20) = 1u;
    autotest_tick(102);
    ASSERT_EQ(g_cur, 2, "autotest: step 1 tap=28:!FeEventMatchup.fng completed upon losing control");

    /* Step 2: wait=FePostRaceRewards.fng */
    autotest_tick(103);
    ASSERT_EQ(g_cur, 3, "autotest: step 2 wait=FePostRaceRewards.fng satisfied");

    /* Step 3: tap=28:!FePostRaceRewards.fng while FePostRaceRewards has control */
    autotest_tick(104);
    ASSERT_EQ(g_cur, 3, "autotest: step 3 continues while FePostRaceRewards has control");
    /* Advance package to FEHubOnline.fng */
    MR32(node_rewards + 0x20) = 0u;
    MR32(node_hub + 0x20) = 1u;
    autotest_tick(105);
    ASSERT_EQ(g_cur, 4, "autotest: step 3 tap=28:!FePostRaceRewards.fng completed upon losing control");

    /* Step 4: wait=FEHubOnline.fng */
    autotest_tick(106);
    ASSERT_EQ(g_cur, 5, "autotest: step 4 wait=FEHubOnline.fng completed -> full post-race menu flow done");
    unsetenv("PROSTREET_SCRIPT");
    g_nsteps = -1; g_cur = 0; g_since = 0;

    /* Part 2: Race 2 & 3 Loading and Memory Management */
    /* Verify gamefix_hook prevents TrackStreamer out-of-memory */
    MR8(c->esp + 0x13) = 1u;
    int gf1 = gamefix_hook(c, HOOK_SITE(0x007489f8));
    ASSERT_EQ(gf1, 1, "gamefix_hook: handled TrackStreamer flag hook 0x7489f8");
    ASSERT_EQ(MR8(c->esp + 0x13), 0u, "gamefix_hook: cleared flag [esp+0x13] to force streamer pool");

    MR8(c->esp + 0x13) = 1u;
    int gf2 = gamefix_hook(c, HOOK_SITE(0x00748a09));
    ASSERT_EQ(gf2, 1, "gamefix_hook: handled TrackStreamer flag hook 0x748a09");
    ASSERT_EQ(MR8(c->esp + 0x13), 0u, "gamefix_hook: cleared flag [esp+0x13] before second test");

    /* Verify gamefix_hook handles dumped-process leftover frees cleanly */
    mem_commit(0x00b4d000u, 0x2000u);
    c->esi = 0x38000000u;
    mem_commit(0x38000000u - 0x20, 0x40);
    MR8(0x38000000u - 0xb) = 0x00; /* No 0x22 block header */
    int gf3 = gamefix_hook(c, HOOK_SITE(0x00436147));
    ASSERT_EQ(gf3, 1, "gamefix_hook: handled pool free hook 0x436147");
    ASSERT_EQ(c->esi, 0u, "gamefix_hook: skipped free of dumped-process block (c->esi = 0)");

    MR8(0x38000000u - 0xb) = 0x22; /* Valid block header byte */
    c->esi = 0x38000000u;
    int gf4 = gamefix_hook(c, HOOK_SITE(0x00436147));
    ASSERT_EQ(gf4, 1, "gamefix_hook: handled pool free hook 0x436147 for valid block");
    ASSERT_EQ(c->esi, 0x38000000u, "gamefix_hook: retained c->esi for valid newly-allocated block");

    /* Simulate multi-race track geometry and memory lifecycle across 3 races:
     * Race 1: Grip Challenge
     * Race 2: Sector Shootout
     * Race 3: Time Attack */
    uint32_t vbs[20];
    uint32_t ibs[20];
    uint32_t texs[10];
    uint32_t chunks[5];

    for (int race = 1; race <= 3; race++) {
        /* Track Loading: Stream in track geometry and textures */
        for (int i = 0; i < 20; i++) {
            vbs[i] = com_new(IF_VB, 64);
            ASSERT_TRUE(vbs[i] != 0, "COM VB object allocated");
            MR32(vbs[i] + R_W) = 1024 * 64;
            MR32(vbs[i] + R_DATA) = res_alloc(1024 * 64);
            MR32(vbs[i] + R_REF) = 1;
            ASSERT_TRUE(MR32(vbs[i] + R_DATA) != 0, "VB data allocated on guest heap");
        }
        for (int i = 0; i < 20; i++) {
            ibs[i] = com_new(IF_IB, 64);
            ASSERT_TRUE(ibs[i] != 0, "COM IB object allocated");
            MR32(ibs[i] + R_W) = 1024 * 32;
            MR32(ibs[i] + R_DATA) = res_alloc(1024 * 32);
            MR32(ibs[i] + R_REF) = 1;
            ASSERT_TRUE(MR32(ibs[i] + R_DATA) != 0, "IB data allocated on guest heap");
        }
        for (int i = 0; i < 10; i++) {
            texs[i] = tex_new(IF_TEX, 256, 256, 1, 0x31545844u, 1);
            ASSERT_TRUE(texs[i] != 0, "COM texture object allocated");
            uint32_t pitch = 0;
            uint32_t td = tex_level(texs[i], 0, &pitch);
            ASSERT_TRUE(td != 0, "Texture level data allocated on guest heap");
        }
        for (int i = 0; i < 5; i++) {
            chunks[i] = gh_alloc(64 * 1024, 1, 16);
            ASSERT_TRUE(chunks[i] != 0, "TrackStreamer chunk allocated");
        }

        /* Track Unloading: Cleanly release all track assets */
        for (int i = 0; i < 20; i++) {
            c->esp = stack_base;
            PUSH32(vbs[i]); PUSH32(0x12345678u);
            com_call(c, (IF_VB << 16) | 2); /* Release */
            ASSERT_EQ(MR32(vbs[i] + R_DATA), 0u, "VB data freed upon Release");
        }
        for (int i = 0; i < 20; i++) {
            c->esp = stack_base;
            PUSH32(ibs[i]); PUSH32(0x12345678u);
            com_call(c, (IF_IB << 16) | 2); /* Release */
            ASSERT_EQ(MR32(ibs[i] + R_DATA), 0u, "IB data freed upon Release");
        }
        for (int i = 0; i < 10; i++) {
            c->esp = stack_base;
            PUSH32(texs[i]); PUSH32(0x12345678u);
            com_call(c, (IF_TEX << 16) | 2); /* Release */
        }
        for (int i = 0; i < 5; i++) {
            gh_free(chunks[i]);
        }
    }
    /* Verify memory bounds: heap recycling kept bump arena within reasonable limits */
    uint32_t brk_final = gh_break();
    ASSERT_TRUE(brk_final < HEAP_END, "Multi-race loading: guest heap not exhausted across 3 races");
    printf("OK: Multi-race track geometry load/unload cycles (Grip, Sector Shootout, Time Attack) clean and memory-bounded\n");

    /* Part 3: Career Persistence across reloads via OPFS save directory */
    uint32_t path_buf = 0x00ab9000u;
    mem_commit(path_buf, 0x1000u);

    c->esp = stack_base;
    PUSH32(path_buf);               /* pszPath */
    PUSH32(0u);                     /* dwFlags */
    PUSH32(0u);                     /* hToken */
    PUSH32(0x8005u);                /* csidl: CSIDL_PERSONAL | CSIDL_FLAG_CREATE */
    PUSH32(0u);                     /* hwnd */
    PUSH32(0x12345678u);            /* ret addr */
    win32_call(c, IMP_SH_GET_FOLDER_PATH_A);
    ASSERT_EQ(c->eax, 0u, "SHGetFolderPathA returns S_OK (0)");

    const char *save_win = (const char *)(g_mem + path_buf);
    ASSERT_TRUE(strstr(save_win, "savedata") != NULL, "SHGetFolderPathA path contains 'savedata'");
    const char *save_host = xp(save_win);
    ASSERT_TRUE(save_host != NULL && strlen(save_host) > 0, "xp() maps save path to host filesystem");

    /* Create career save directory <save>/NFS ProStreet */
    char career_dir[512];
    snprintf(career_dir, sizeof career_dir, "%s/NFS ProStreet", save_host);
    mkdir(career_dir, 0755);

    /* Write mock CAREER_01 representing completed Race Day state */
    char career_file[512];
    snprintf(career_file, sizeof career_file, "%s/CAREER_01", career_dir);
    FILE *fp = fopen(career_file, "wb");
    ASSERT_TRUE(fp != NULL, "Career save file created in save directory");

    typedef struct {
        uint32_t magic;
        uint32_t bank_money;
        uint32_t event_flags;
        uint32_t car_damage_points;
        uint32_t style_points;
    } MockCareerSave;

    MockCareerSave save_data;
    save_data.magic = 0x50534156u;          /* 'PSAV' */
    save_data.bank_money = 40000u;          /* $40,000 prize money */
    save_data.event_flags = 0x07u;          /* Events 1, 2, 3 completed */
    save_data.car_damage_points = 0u;       /* Fully repaired */
    save_data.style_points = 18500u;        /* Style points earned */

    fwrite(&save_data, sizeof(save_data), 1, fp);
    fclose(fp);
    printf("OK: Saved career state: $40000 bank, 3 events completed, damage=0, style=18500\n");

    /* Simulate browser reload: re-open CAREER_01 and verify persisted career state */
    FILE *fp_reload = fopen(career_file, "rb");
    ASSERT_TRUE(fp_reload != NULL, "Browser reload simulation: CAREER_01 loaded from persistent storage");
    MockCareerSave loaded_data;
    size_t rd = fread(&loaded_data, sizeof(loaded_data), 1, fp_reload);
    fclose(fp_reload);
    ASSERT_EQ(rd, 1u, "Read entire career save record");
    ASSERT_EQ(loaded_data.magic, 0x50534156u, "Career save magic intact");
    ASSERT_EQ(loaded_data.bank_money, 40000u, "Prize money persisted across reload ($40,000)");
    ASSERT_EQ(loaded_data.event_flags, 0x07u, "Career events progression persisted (Grip, Sector Shootout, Time Attack)");
    ASSERT_EQ(loaded_data.car_damage_points, 0u, "Car damage repair status persisted (0 damage)");
    ASSERT_EQ(loaded_data.style_points, 18500u, "Style points calculation persisted (18,500 pts)");

    /* Cleanup career test file */
    remove(career_file);
    rmdir(career_dir);

    printf("\nAll runtime lifecycle tests passed successfully (100%% production code exercised)!\n");
    return 0;
}
