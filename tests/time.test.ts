import { describe, expect, it } from "vitest";
import { elapsedSeconds, formatDuration, formatKarachi, karachiYear } from "../src/lib/time";

describe("formatDuration", () => {
  it("formats the spec example", () => {
    expect(formatDuration(86400 + 3 * 3600 + 20 * 60)).toBe("1 day, 3 hours, 20 minutes");
  });
  it("handles singular/plural and zero parts", () => {
    expect(formatDuration(0)).toBe("0 seconds");
    expect(formatDuration(1)).toBe("1 second");
    expect(formatDuration(59)).toBe("59 seconds");
    expect(formatDuration(60)).toBe("1 minute");
    expect(formatDuration(3600)).toBe("1 hour");
    expect(formatDuration(2 * 86400 + 5 * 60)).toBe("2 days, 5 minutes");
    expect(formatDuration(3 * 86400)).toBe("3 days");
    expect(formatDuration(null)).toBe("—");
  });
  it("truncates seconds above one minute rather than rounding up", () => {
    expect(formatDuration(119)).toBe("1 minute");
  });
});

describe("elapsedSeconds", () => {
  it("counts real elapsed time across a weekend (Fri 18:00 PKT -> Mon 09:00 PKT)", () => {
    const fri = new Date("2026-12-04T13:00:00Z"); // Fri 18:00 PKT
    const mon = new Date("2026-12-07T04:00:00Z"); // Mon 09:00 PKT
    expect(elapsedSeconds(fri, mon)).toBe(2 * 86400 + 15 * 3600);
    expect(formatDuration(elapsedSeconds(fri, mon))).toBe("2 days, 15 hours");
  });
});

describe("Asia/Karachi display", () => {
  it("shows UTC instants in PKT (UTC+5)", () => {
    expect(formatKarachi(new Date("2026-12-08T19:30:00Z"))).toMatch(/09 Dec 2026, 12:30\s?am PKT/i);
  });
  it("uses Karachi year for references at New Year", () => {
    expect(karachiYear(new Date("2026-12-31T20:00:00Z"))).toBe("2027");
  });
});
