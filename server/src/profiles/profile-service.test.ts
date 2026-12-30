import { describe, expect, it } from "vitest";
import { displayedDestination } from "./profile-service.js";

describe("displayedDestination", () => {
  it.each([
    ["https://Example.com/a?token=1#x", "example.com"],
    ["https://bücher.example/", "xn--bcher-kva.example"],
    ["https://xn--bcher-kva.example/", "xn--bcher-kva.example"],
    ["https://аpple.com/", "xn--pple-43d.com"], // starts with a Cyrillic а
    ["https://google.com@evil.example/", "evil.example"],
    ["https://user:pw@example.com/", "example.com"],
    ["https://evil.example\\@google.com/", "evil.example"],
    ["https://example.com:443/", "example.com"],
    ["http://example.com:80/", "example.com"],
    ["https://example.com:8443/", "example.com:8443"],
    ["http://93.184.216.34/", "93.184.216.34"],
    ["http://2130706433/", "127.0.0.1"],
    ["http://0x7f.1/", "127.0.0.1"],
    ["http://[2606:4700::1111]:8080/", "[2606:4700::1111]:8080"],
    ["javascript:alert(1)", null],
    ["ftp://example.com/", null],
    ["not a url", null],
    ["", null],
  ])("shows %s as %s", (originalUrl, shown) => {
    expect(displayedDestination(originalUrl)).toBe(shown);
  });
});
