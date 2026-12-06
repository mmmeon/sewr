// /proc samples for the monitor parsers. "p13": recorded in the x86-64 dev
// container (OpenWrt 25.12.5 userland; its network is podman's, so
// wlan0). "router": the same files as an ath79 router (big-endian MIPS,
// one CPU, eth0.2 for the WAN, br-lan, two radios) prints them, written
// from the kernel's formats with documentation addresses.

export const netdevP13 = `Inter-|   Receive                                                |  Transmit
 face |bytes    packets errs drop fifo frame compressed multicast|bytes    packets errs drop fifo colls carrier compressed
    lo:    2524      30    0    0    0     0          0         0     2524      30    0    0    0     0       0          0
 wlan0:     378       6    0    0    0     0          0         0      892      12    0    0    0     0       0          0
`;

export const netdevRouter = `Inter-|   Receive                                                |  Transmit
 face |bytes    packets errs drop fifo frame compressed multicast|bytes    packets errs drop fifo colls carrier compressed
    lo:  412833    3921    0    0    0     0          0         0   412833    3921    0    0    0     0       0          0
  eth0: 9182736455 8273645    0   12    0     0          0     12873 1827364554 3827364    0    0    0     0       0          0
eth0.1: 1827364554 3827364    0    0    0     0          0     11234 9012736455 8073645    0    0    0     0       0          0
eth0.2: 9012736455 8073645    0    0    0     0          0      1639 1527364554 3527364    0    0    0     0       0          0
br-lan: 1600000000 3000000    0    0    0     0          0     10000 8900000000 7900000    0    0    0     0       0          0
phy0-ap0: 300000000  900000    0    0    0     0          0         0 2100000000 1600000    0    0    0     0       0          0
phy1-ap0:  1200      10    0    0    0     0          0         0     3400      22    0    0    0     0       0          0
`;

export const meminfoRouter = `MemTotal:         119808 kB
MemFree:           42412 kB
MemAvailable:      61204 kB
Buffers:            3904 kB
Cached:            22788 kB
SwapCached:            0 kB
Active:            18348 kB
`;

// before Linux 3.14: no MemAvailable
export const meminfoOld = `MemTotal:         119808 kB
MemFree:           42412 kB
Buffers:            3904 kB
Cached:            22788 kB
`;

export const loadavgRouter = '1.62 1.21 1.09 2/71 3456\n';
export const statCpuP13 = 'cpu  1251450 3894 533370 59873844 55501 155246 60652 0 0 0';

// /proc/net/route as each byte order prints it
export const routeP13 = `Iface\tDestination\tGateway \tFlags\tRefCnt\tUse\tMetric\tMask\t\tMTU\tWindow\tIRTT
wlan0\t00000000\t010200C0\t0003\t0\t0\t600\t00000000\t0\t0\t0
wlan0\t000200C0\t00000000\t0001\t0\t0\t600\t00FFFFFF\t0\t0\t0
wlan0\t010200C0\t00000000\t0005\t0\t0\t600\tFFFFFFFF\t0\t0\t0
`;
export const routeRouterBE = `Iface\tDestination\tGateway \tFlags\tRefCnt\tUse\tMetric\tMask\t\tMTU\tWindow\tIRTT
eth0.2\t00000000\tCB007101\t0003\t0\t0\t0\t00000000\t0\t0\t0
br-lan\tC0A80100\t00000000\t0001\t0\t0\t0\tFFFFFF00\t0\t0\t0
eth0.2\tCB007100\t00000000\t0001\t0\t0\t0\tFFFFFF00\t0\t0\t0
wg0\t0A000000\t00000000\t0201\t0\t0\t0\tFF000000\t0\t0\t0
`;

export const ipv6Route = `fe800000000000000000000000000000 40 00000000000000000000000000000000 00 00000000000000000000000000000000 00000100 00000001 00000000 00000001    wlan0
00000000000000000000000000000000 00 00000000000000000000000000000000 00 fe800000000000000000000000000001 00000400 0000000b 00000000 00000003    wlan0
20010db8000000010000000000000000 40 00000000000000000000000000000000 00 00000000000000000000000000000000 00000400 00000001 00000000 00000001   br-lan
fd000000000000000000000000000000 30 00000000000000000000000000000000 00 00000000000000000000000000000000 00000000 00000001 00000000 00200200       lo
00000000000000000000000000000001 80 00000000000000000000000000000000 00 00000000000000000000000000000000 00000000 0000000e 00000000 80200001       lo
fe80000000000000000000fffe000001 80 00000000000000000000000000000000 00 00000000000000000000000000000000 00000000 0000000a 00000000 80200001    wlan0
ff000000000000000000000000000000 08 00000000000000000000000000000000 00 00000000000000000000000000000000 00000100 0000000e 00000000 00000001    wlan0
00000000000000000000000000000000 00 00000000000000000000000000000000 00 00000000000000000000000000000000 ffffffff 00000001 00000000 00200200       lo
`;

export const arpP13 = `IP address       HW type     Flags       HW address            Mask     Device
192.0.2.1        0x1         0x2         02:00:00:00:00:10     *        wlan0
`;
export const arpRouter = `IP address       HW type     Flags       HW address            Mask     Device
192.168.1.50     0x1         0x2         aa:bb:cc:00:00:01     *        br-lan
192.168.1.77     0x1         0x0         00:00:00:00:00:00     *        br-lan
203.0.113.1      0x1         0x2         00:11:22:33:44:55     *        eth0.2
`;

// busybox's ip neigh show (p13's first line), and IPv6 lines as iproute2 and
// busybox print them
export const ipNeigh = `192.0.2.1 dev wlan0 lladdr 02:00:00:00:00:10 used 0/0/0 probes 0 STALE
192.168.1.50 dev br-lan lladdr AA:BB:CC:00:00:01 REACHABLE
192.168.1.77 dev br-lan  FAILED
fe80::1 dev eth0.2 lladdr 00:11:22:33:44:55 router STALE
fd00::50 dev br-lan lladdr aa:bb:cc:00:00:01 used 3/3/1 probes 1 DELAY
2001:db8:1::9 dev br-lan lladdr aa:bb:cc:00:00:09 PROBE
fe80::99 dev br-lan  INCOMPLETE
`;

// /proc/net/nf_conntrack lines as nf_conntrack_standalone prints them (acct
// on; IPv6 addresses with %pI6: every group, four digits)
export const conntrack = `ipv4     2 tcp      6 7439 ESTABLISHED src=192.168.1.50 dst=198.51.100.10 sport=50422 dport=443 packets=12 bytes=1830 src=198.51.100.10 dst=203.0.113.7 sport=443 dport=50422 packets=10 bytes=58210 [ASSURED] mark=0 zone=0 use=2
ipv4     2 tcp      6 98 TIME_WAIT src=192.168.1.51 dst=198.51.100.20 sport=40000 dport=80 packets=6 bytes=400 src=198.51.100.20 dst=203.0.113.7 sport=80 dport=40000 packets=5 bytes=3000 [ASSURED] mark=0 zone=0 use=2
ipv4     2 udp      17 25 src=192.168.1.50 dst=192.168.1.1 sport=53000 dport=53 packets=1 bytes=72 src=192.168.1.1 dst=192.168.1.50 sport=53 dport=53000 packets=1 bytes=120 mark=0 zone=0 use=2
ipv4     2 udp      17 29 src=192.168.1.77 dst=203.0.113.99 sport=5000 dport=5000 packets=3 bytes=300 [UNREPLIED] src=203.0.113.99 dst=203.0.113.7 sport=5000 dport=5000 packets=0 bytes=0 mark=0 zone=0 use=2
ipv4     2 icmp     1 29 src=192.168.1.50 dst=198.51.100.53 type=8 code=0 id=37 packets=1 bytes=84 src=198.51.100.53 dst=203.0.113.7 type=0 code=0 id=37 packets=1 bytes=84 mark=0 zone=0 use=2
ipv6     10 tcp      6 431999 ESTABLISHED src=fd00:0000:0000:0000:0000:0000:0000:0050 dst=2001:0db8:0000:0000:0000:0000:0000:0080 sport=51000 dport=443 packets=4 bytes=500 src=2001:0db8:0000:0000:0000:0000:0000:0080 dst=fd00:0000:0000:0000:0000:0000:0000:0050 sport=443 dport=51000 packets=4 bytes=9000 [ASSURED] mark=0 zone=0 use=2
ipv4     2 gre      47 2 timeout=30, stream_timeout=180 src=192.168.1.51 dst=198.51.100.30 srckey=0x0 dstkey=0x0 packets=2 bytes=200 src=198.51.100.30 dst=203.0.113.7 srckey=0x0 dstkey=0x0 packets=0 bytes=0 mark=0 zone=0 use=2
ipv4     2 tcp      6 60 SYN_SENT src=198.51.100.66 dst=203.0.113.7 sport=33333 dport=2222 [UNREPLIED] src=192.168.1.50 dst=198.51.100.66 sport=22 dport=33333 mark=0 zone=0 use=2
`;

// busybox dmesg -r (an ath79 boot, shortened)
export const dmesg = `<5>[    0.000000] Linux version 6.12.94 (builder@buildhost) (mips-openwrt-linux-musl-gcc) #0 Mon Jun 29 12:59:20 2026
<6>[    0.000000] SoC: Qualcomm Atheros QCA956X ver 1 rev 0
<4>[    1.234567] spi-nor spi0.0: unrecognized JEDEC id bytes: 00 00 00
<6>[   12.500000] ath10k_pci 0000:00:00.0: qca988x hw2.0 target 0x4100016c chip_id 0x043202ff sub 0000:0000
<6>[   12.500001] ath10k_pci 0000:00:00.0: kconfig debug 0 debugfs 1 tracing 0 dfs 1 testmode 0
continued line
<3>[  300.000000] br-lan: port 2(phy0-ap0) entered disabled state
`;
