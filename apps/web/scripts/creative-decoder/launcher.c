#define _GNU_SOURCE
#include <asm/unistd.h>
#include <errno.h>
#include <fcntl.h>
#include <linux/bpf.h>
#include <linux/capability.h>
#include <linux/keyctl.h>
#include <linux/perf_event.h>
#include <linux/sched.h>
#include <linux/seccomp.h>
#include <netinet/in.h>
#include <seccomp.h>
#include <signal.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mount.h>
#include <sys/prctl.h>
#include <sys/ptrace.h>
#include <sys/resource.h>
#include <sys/socket.h>
#include <sys/syscall.h>
#include <sys/types.h>
#include <sys/uio.h>
#include <unistd.h>

static scmp_filter_ctx make_filter(void) {
  scmp_filter_ctx ctx = seccomp_init(SCMP_ACT_ALLOW);
  if (!ctx) return NULL;
#if defined(__x86_64__)
  if (seccomp_arch_add(ctx, SCMP_ARCH_X86) < 0) goto fail;
  if (seccomp_arch_add(ctx, SCMP_ARCH_X32) < 0) goto fail;
#endif
  const char *blocked[] = {
      "socket", "socketpair", "connect", "bind", "listen", "accept",
      "accept4", "sendto", "recvfrom", "sendmsg", "recvmsg", "sendmmsg",
      "recvmmsg", "shutdown", "getsockname", "getpeername", "setsockopt",
      "getsockopt", "io_uring_setup", "io_uring_enter", "io_uring_register",
      "ptrace", "process_vm_readv", "process_vm_writev", "process_madvise",
      "pidfd_getfd", "keyctl", "add_key", "request_key", "bpf",
      "perf_event_open", "userfaultfd", "setsid", "setpgid", "unshare", "setns", "mount",
      "umount2", "pivot_root", "mount_setattr", "open_tree", "move_mount",
      "fsopen", "fsconfig", "fsmount", "fspick",
  };
  for (size_t i = 0; i < sizeof(blocked) / sizeof(blocked[0]); ++i) {
    int nr = seccomp_syscall_resolve_name(blocked[i]);
    if (nr == __NR_SCMP_ERROR) goto fail;
    if (seccomp_rule_add(ctx, SCMP_ACT_ERRNO(EPERM), nr, 0) < 0) goto fail;
  }
  if (seccomp_rule_add(ctx, SCMP_ACT_ERRNO(ENOSYS), SCMP_SYS(clone3), 0) < 0)
    goto fail;
#ifdef CLONE_NEWTIME
  uint64_t all_ns_bits[] = {CLONE_NEWNS, CLONE_NEWUTS, CLONE_NEWIPC, CLONE_NEWUSER,
                            CLONE_NEWPID, CLONE_NEWNET, CLONE_NEWCGROUP, CLONE_NEWTIME};
  for (size_t i = 0; i < sizeof(all_ns_bits) / sizeof(all_ns_bits[0]); ++i)
    if (seccomp_rule_add(ctx, SCMP_ACT_ERRNO(EPERM), SCMP_SYS(clone), 1,
                         SCMP_A0(SCMP_CMP_MASKED_EQ, all_ns_bits[i], all_ns_bits[i])) < 0)
      goto fail;
#else
  uint64_t ns_bits[] = {CLONE_NEWNS, CLONE_NEWUTS, CLONE_NEWIPC, CLONE_NEWUSER,
                        CLONE_NEWPID, CLONE_NEWNET, CLONE_NEWCGROUP};
  for (size_t i = 0; i < sizeof(ns_bits) / sizeof(ns_bits[0]); ++i)
    if (seccomp_rule_add(ctx, SCMP_ACT_ERRNO(EPERM), SCMP_SYS(clone), 1,
                         SCMP_A0(SCMP_CMP_MASKED_EQ, ns_bits[i], ns_bits[i])) < 0)
      goto fail;
#endif
  return ctx;
fail:
  seccomp_release(ctx);
  return NULL;
}

static int load_filter(void) {
  scmp_filter_ctx ctx = make_filter();
  if (!ctx) return -1;
  int rc = seccomp_load(ctx);
  seccomp_release(ctx);
  return rc;
}

static void close_extra_fds(void) {
#ifdef SYS_close_range
  if (syscall(SYS_close_range, 3u, ~0u, 0u) == 0) return;
#endif
  for (int fd = 3; fd < 65536; ++fd) close(fd);
}

static int valid_identity(void) {
  struct __user_cap_header_struct header = { .version = _LINUX_CAPABILITY_VERSION_3, .pid = 0 };
  struct __user_cap_data_struct data[2] = {{0}};
  if (syscall(SYS_capget, &header, data) != 0) return 0;
  for (int i = 0; i < 2; ++i)
    if (data[i].effective || data[i].permitted || data[i].inheritable) return 0;
  for (int i = 0; i <= CAP_LAST_CAP; ++i) {
    if (prctl(PR_CAPBSET_READ, i, 0, 0, 0) != 0) return 0;
    if (prctl(PR_CAP_AMBIENT, PR_CAP_AMBIENT_IS_SET, i, 0, 0) != 0) return 0;
  }
  return geteuid() == 1001 && getegid() == 1001 && getgroups(0, NULL) == 0 &&
         prctl(PR_GET_NO_NEW_PRIVS, 0, 0, 0, 0) == 1;
}

int main(int argc, char **argv) {
  if (!valid_identity()) return 65;
  if (argc < 2 || (strcmp(argv[1], "/usr/bin/ffprobe") && strcmp(argv[1], "/usr/bin/ffmpeg") && strcmp(argv[1], "/usr/bin/identify") && strcmp(argv[1], "/usr/bin/convert"))) return 64;
  close_extra_fds();
  if (load_filter() < 0) return 66;
  execv(argv[1], &argv[1]);
  return 127;
}
