import { describe, expect, it } from "vitest";

import { HttpError } from "../src/errors";
import { assertPublicUrl, guardedLookup, isPublicIp } from "../src/webhooks/ssrf";

describe("isPublicIp", () => {
  it.each([
    "127.0.0.1",
    "127.255.255.254",
    "10.0.0.1",
    "172.16.0.1",
    "172.31.255.255",
    "192.168.1.1",
    "169.254.169.254", // cloud metadata
    "100.64.0.1",
    "0.0.0.0",
    "224.0.0.1",
    "255.255.255.255",
    "198.18.0.1",
    "::1",
    "::",
    "fe80::1",
    "fc00::1",
    "fd12:3456::1",
    "ff02::1",
    "::ffff:127.0.0.1",
    "::ffff:7f00:1",
    "::ffff:10.0.0.1",
    "::ffff:a9fe:a9fe",
    "::127.0.0.1",
    "64:ff9b::7f00:1",
    "2002:7f00:1::1",
    "2001:db8::1",
    "not-an-ip",
    "",
  ])("%s is not public", (ip) => {
    expect(isPublicIp(ip)).toBe(false);
  });

  it.each(["1.1.1.1", "8.8.8.8", "172.32.0.1", "172.15.255.255", "192.169.0.1", "100.128.0.1", "2606:4700:4700::1111", "::ffff:8.8.8.8", "::ffff:808:808"])(
    "%s is public",
    (ip) => {
      expect(isPublicIp(ip)).toBe(true);
    },
  );
});

describe("assertPublicUrl", () => {
  const publicDns = async () => ["93.184.216.34"];
  const strict = { allowLocal: false, resolve: publicDns };

  async function code(url: unknown, options: Parameters<typeof assertPublicUrl>[1] = strict): Promise<string> {
    try {
      await assertPublicUrl(url, options);
      return "ok";
    } catch (e) {
      if (e instanceof HttpError) {
        expect(e.status).toBe(400);
        return e.code;
      }
      throw e;
    }
  }

  it("accepts a public https URL", async () => {
    expect(await code("https://hooks.example.com/omegafi?x=1")).toBe("ok");
    expect(await code("http://93.184.216.34:8080/hook")).toBe("ok");
  });

  it.each([
    "http://127.0.0.1/hook",
    "http://127.0.0.1:8545/",
    "http://localhost:3000/hook",
    "http://LOCALHOST/hook",
    "http://foo.localhost/hook",
    "http://[::1]/hook",
    "http://[::ffff:127.0.0.1]/hook",
    "http://10.1.2.3/hook",
    "http://192.168.0.10/hook",
    "http://169.254.169.254/latest/meta-data/",
    "http://0.0.0.0/",
    "http://2130706433/", // 127.0.0.1 as a decimal integer
    "http://0x7f.0.0.1/",
    "http://017700000001/",
    "http://127.1/",
    "http://printer.local/",
    "http://db.internal/",
    "http://intranet/",
    "http://localhost./",
  ])("refuses %s", async (url) => {
    expect(await code(url)).toBe("ForbiddenUrl");
  });

  it("refuses a public-looking name that resolves to a private address", async () => {
    expect(await code("https://rebind.example.com/", { allowLocal: false, resolve: async () => ["10.0.0.5"] })).toBe("ForbiddenUrl");
    // one bad address among good ones is enough
    expect(
      await code("https://rebind.example.com/", { allowLocal: false, resolve: async () => ["93.184.216.34", "::1"] }),
    ).toBe("ForbiddenUrl");
  });

  it("refuses other schemes, credentials, garbage and hosts that do not resolve", async () => {
    expect(await code("ftp://example.com/x")).toBe("InvalidUrl");
    expect(await code("file:///etc/passwd")).toBe("InvalidUrl");
    expect(await code("javascript:alert(1)")).toBe("InvalidUrl");
    expect(await code("https://user:pw@example.com/")).toBe("InvalidUrl");
    expect(await code("not a url")).toBe("InvalidUrl");
    expect(await code(42)).toBe("InvalidUrl");
    expect(await code(undefined)).toBe("InvalidUrl");
    const failing = async () => {
      throw new Error("ENOTFOUND");
    };
    expect(await code("https://nope.example.com/", { allowLocal: false, resolve: failing })).toBe("InvalidUrl");
    expect(await code("https://nope.example.com/", { allowLocal: false, resolve: async () => [] })).toBe("InvalidUrl");
  });

  it("ALLOW_LOCAL_WEBHOOKS lets local targets through, but still only http(s)", async () => {
    const lax = { allowLocal: true };
    expect(await code("http://127.0.0.1:9000/hook", lax)).toBe("ok");
    expect(await code("http://localhost:9000/hook", lax)).toBe("ok");
    expect(await code("file:///etc/passwd", lax)).toBe("InvalidUrl");
  });
});

describe("guardedLookup (connect-time check)", () => {
  const lookup = (allowLocal: boolean, host: string, all: boolean) =>
    new Promise<{ err: NodeJS.ErrnoException | null; address: unknown }>((resolve) => {
      guardedLookup(allowLocal)(host, { all }, (err, address) => resolve({ err, address }));
    });

  it("refuses localhost when local targets are not allowed", async () => {
    const { err } = await lookup(false, "localhost", true);
    expect(err?.code).toBe("ESSRF");
    expect((await lookup(false, "localhost", false)).err?.code).toBe("ESSRF");
  });

  it("resolves localhost when they are", async () => {
    const all = await lookup(true, "localhost", true);
    expect(all.err).toBeNull();
    expect(Array.isArray(all.address)).toBe(true);
    const one = await lookup(true, "localhost", false);
    expect(one.err).toBeNull();
    expect(typeof one.address).toBe("string");
  });
});
