import { BlockList, isIP } from "node:net";
import { type AddressRegistries, IANA_REGISTRIES, PROVIDER_INTERNAL_IPV4 } from "./address-registries.js";

const PUBLIC_IPV4_STATUSES = ["ALLOCATED", "LEGACY"];

function blockListOf(ranges: readonly string[], family: "ipv4" | "ipv6"): BlockList {
  const list = new BlockList();
  for (const range of ranges) {
    const [address = "", prefix] = range.split("/");
    list.addSubnet(address, Number(prefix), family);
  }
  return list;
}

/**
 * Builds the check that keeps the page fetcher away from private networks. An
 * address is public only if it is inside space the registries say is in use AND
 * outside every special-purpose range, so anything unrecognised is refused.
 *
 * Each family has its own lists because BlockList also applies IPv4 rules to
 * IPv4-mapped IPv6 addresses.
 */
export function createAddressCheck(registries: AddressRegistries): (address: string) => boolean {
  const ipv4InUse = new BlockList();
  for (const [first, last, status] of registries.ipv4Blocks) {
    if (PUBLIC_IPV4_STATUSES.includes(status)) ipv4InUse.addRange(`${first}.0.0.0`, `${last}.255.255.255`, "ipv4");
  }
  const ipv4Refused = blockListOf([...registries.ipv4Special, ...PROVIDER_INTERNAL_IPV4], "ipv4");
  const ipv6InUse = blockListOf(registries.ipv6Allocated, "ipv6");
  const ipv6Refused = blockListOf(registries.ipv6Special, "ipv6");

  return (address) => {
    // isIP accepts zone identifiers such as "fe80::1%en0"; they only make sense on a local network.
    if (address.includes("%")) return false;
    const version = isIP(address);
    if (version === 4) return ipv4InUse.check(address, "ipv4") && !ipv4Refused.check(address, "ipv4");
    if (version === 6) return ipv6InUse.check(address, "ipv6") && !ipv6Refused.check(address, "ipv6");
    return false;
  };
}

/** True only for an IP address on the public internet. Anything else, including a hostname, is false. */
export const isPublicAddress = createAddressCheck(IANA_REGISTRIES);
