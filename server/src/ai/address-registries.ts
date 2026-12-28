// Copies of the official IANA address registries, used by public-address.ts to
// decide which addresses the server may connect to. All were read on 2026-12-28.
// Nothing is downloaded at runtime: compare this file with IANA before a release.

export interface AddressRegistries {
  /** Runs of /8 blocks: first block, last block, status. */
  ipv4Blocks: readonly (readonly [first: number, last: number, status: string])[];
  ipv4Special: readonly string[];
  ipv6Allocated: readonly string[];
  ipv6Special: readonly string[];
}

export const IANA_REGISTRIES: AddressRegistries = {
  // https://www.iana.org/assignments/ipv4-address-space/ (updated 2025-10-10)
  // LEGACY blocks were handed out before the regional registries existed. They
  // are in normal public use: 8.8.8.8 is in one.
  ipv4Blocks: [
    [0, 0, "RESERVED"], [1, 2, "ALLOCATED"], [3, 4, "LEGACY"], [5, 5, "ALLOCATED"],
    [6, 9, "LEGACY"], [10, 10, "RESERVED"], [11, 13, "LEGACY"], [14, 14, "ALLOCATED"],
    [15, 22, "LEGACY"], [23, 24, "ALLOCATED"], [25, 26, "LEGACY"], [27, 27, "ALLOCATED"],
    [28, 30, "LEGACY"], [31, 31, "ALLOCATED"], [32, 35, "LEGACY"], [36, 37, "ALLOCATED"],
    [38, 38, "LEGACY"], [39, 39, "ALLOCATED"], [40, 40, "LEGACY"], [41, 42, "ALLOCATED"],
    [43, 45, "LEGACY"], [46, 46, "ALLOCATED"], [47, 48, "LEGACY"], [49, 50, "ALLOCATED"],
    [51, 57, "LEGACY"], [58, 126, "ALLOCATED"], [127, 127, "RESERVED"], [128, 172, "LEGACY"],
    [173, 187, "ALLOCATED"], [188, 188, "LEGACY"], [189, 190, "ALLOCATED"], [191, 192, "LEGACY"],
    [193, 195, "ALLOCATED"], [196, 196, "LEGACY"], [197, 197, "ALLOCATED"], [198, 198, "LEGACY"],
    [199, 213, "ALLOCATED"], [214, 215, "LEGACY"], [216, 223, "ALLOCATED"], [224, 255, "RESERVED"],
  ],

  // https://www.iana.org/assignments/iana-ipv4-special-registry/ (updated 2026-12-08)
  ipv4Special: [
    "0.0.0.0/8", // "this network"
    "0.0.0.0/32",
    "10.0.0.0/8", // private use
    "100.64.0.0/10", // shared address space (carrier NAT)
    "127.0.0.0/8", // loopback
    "169.254.0.0/16", // link local, including cloud metadata services
    "172.16.0.0/12", // private use
    "192.0.0.0/24", // IETF protocol assignments
    "192.0.0.0/29",
    "192.0.0.8/32",
    "192.0.0.9/32",
    "192.0.0.10/32",
    "192.0.0.170/32",
    "192.0.0.171/32",
    "192.0.2.0/24", // documentation
    "192.31.196.0/24", // AS112
    "192.52.193.0/24", // AMT
    "192.88.99.0/24", // deprecated 6to4 relay
    "192.88.99.2/32",
    "192.168.0.0/16", // private use
    "192.175.48.0/24", // AS112
    "198.18.0.0/15", // benchmarking
    "198.51.100.0/24", // documentation
    "203.0.113.0/24", // documentation
    "240.0.0.0/4", // reserved
    "255.255.255.255/32", // broadcast
  ],

  // https://www.iana.org/assignments/ipv6-unicast-address-assignments/ (updated 2025-10-10)
  // Only blocks allocated to a regional registry (APNIC, ARIN, RIPE NCC, LACNIC, AFRINIC).
  ipv6Allocated: [
    "2001:200::/23", "2001:400::/23", "2001:600::/23", "2001:800::/22", "2001:c00::/23", "2001:e00::/23",
    "2001:1200::/23", "2001:1400::/22", "2001:1800::/23", "2001:1a00::/23", "2001:1c00::/22", "2001:2000::/19",
    "2001:4000::/23", "2001:4200::/23", "2001:4400::/23", "2001:4600::/23", "2001:4800::/23", "2001:4a00::/23",
    "2001:4c00::/23", "2001:5000::/20", "2001:8000::/19", "2001:a000::/20", "2001:b000::/20", "2003::/18",
    "2400::/12", "2410::/12", "2600::/12", "2610::/23", "2620::/23", "2630::/12", "2800::/12", "2a00::/12",
    "2a10::/12", "2c00::/12",
  ],

  // https://www.iana.org/assignments/iana-ipv6-special-registry/ (updated 2025-10-09)
  ipv6Special: [
    "::1/128", // loopback
    "::/128", // unspecified
    "::ffff:0:0/96", // IPv4-mapped
    "64:ff9b::/96", // NAT64
    "64:ff9b:1::/48", // local-use NAT64
    "100::/64", // discard only
    "100:0:0:1::/64", // dummy prefix
    "2001::/23", // IETF protocol assignments
    "2001::/32", // Teredo
    "2001:1::1/128",
    "2001:1::2/128",
    "2001:1::3/128",
    "2001:2::/48", // benchmarking
    "2001:3::/32", // AMT
    "2001:4:112::/48", // AS112
    "2001:10::/28", // deprecated ORCHID
    "2001:20::/28", // ORCHIDv2
    "2001:30::/28", // drone remote ID
    "2001:db8::/32", // documentation
    "2002::/16", // 6to4
    "2620:4f:8000::/48", // AS112
    "3fff::/20", // documentation
    "5f00::/16", // segment routing
    "fc00::/7", // unique local (private)
    "fe80::/10", // link local
  ],
};

// Not in any IANA registry, so listed separately. Azure answers its own virtual
// machines on this address, although it looks public:
// https://learn.microsoft.com/azure/virtual-network/what-is-ip-address-168-63-129-16
export const PROVIDER_INTERNAL_IPV4: readonly string[] = ["168.63.129.16/32"];
