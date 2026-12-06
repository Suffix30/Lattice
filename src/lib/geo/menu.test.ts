import { describe, expect, it } from "vitest";
import { geoCopies, geoWebUrl, nameOf } from "@/lib/geo/menu";

const host = (label: string, ip: string, ports: number[]) => ({ label, ip, ports });

describe("the right-click menu on the globe and map", () => {
  it("opens the web page a host serves, https first", () => {
    expect(geoWebUrl(host("www.example.com", "198.51.100.7", [80, 443]))).toBe(
      "https://www.example.com/",
    );
    expect(geoWebUrl(host("198.51.100.7", "198.51.100.7", [8080]))).toBe(
      "http://198.51.100.7:8080/",
    );
    expect(geoWebUrl(host("2001:db8::7", "2001:db8::7", [80]))).toBe("http://[2001:db8::7]/");
    expect(geoWebUrl(host("mail.example.com", "198.51.100.7", [22, 25]))).toBeNull();
  });

  it("copies the address, and the name when there is one", () => {
    expect(geoCopies(host("www.example.com", "198.51.100.7", []))).toEqual([
      { label: "Copy 198.51.100.7", text: "198.51.100.7" },
      { label: "Copy www.example.com", text: "www.example.com" },
    ]);
    // A hand-given name is not a host name.
    expect(nameOf(host("Pi5", "192.0.2.5", []))).toBeNull();
    expect(geoCopies(host("Your connection", "203.0.113.9", []))).toHaveLength(1);
  });
});
