import { describe, expect, it } from "vitest";
import { USER_AGENT_SAMPLES } from "../../test/user-agents.js";
import { browserOf, deviceOf } from "./user-agent.js";

describe("deviceOf and browserOf", () => {
  it.each(USER_AGENT_SAMPLES)("$name is $device, $browser", ({ userAgent, device, browser }) => {
    expect(deviceOf(userAgent)).toBe(device);
    expect(browserOf(userAgent)).toBe(browser);
  });

  it.each([null, "", "SomethingNew/1.0"])("a missing or unknown User-Agent (%j) is Other", (userAgent) => {
    expect(deviceOf(userAgent)).toBe("Other");
    expect(browserOf(userAgent)).toBe("Other");
  });

  // Stored User-Agents are cut at 512 characters. Here the cut falls inside "Safari/".
  it("still finds the device when the 512-character cut removes the browser name", () => {
    const start = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) Version/18.5 Mobile/15E148 ";
    const full = `${start.padEnd(509, "x")} Safari/604.1`;
    const stored = full.slice(0, 512);
    expect(stored).toHaveLength(512);
    expect(stored.endsWith(" Sa")).toBe(true);
    expect(browserOf(full)).toBe("Safari");
    expect(deviceOf(stored)).toBe("Mobile");
    expect(browserOf(stored)).toBe("Other");
  });
});

// Accepted limits of the plan: these browsers hide what they are.
describe("known limits", () => {
  it("counts a current iPad as Desktop, because it sends the same User-Agent as a Mac", () => {
    const ipad = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Safari/605.1.15";
    expect(deviceOf(ipad)).toBe("Desktop");
    expect(browserOf(ipad)).toBe("Safari");
  });

  it("counts Brave as Chrome, because it sends Chrome's User-Agent", () => {
    const brave = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36";
    expect(browserOf(brave)).toBe("Chrome");
  });
});
