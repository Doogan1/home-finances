import { describe, expect, it } from "vitest";
import { COLUMNS_SIZE, OTHER_KEY, donutSlices, trendColumns } from "@/features/spending/chart";

const group = (key: string, total: bigint) => ({ key, label: key, total });

describe("donutSlices", () => {
  it("gives each group its share, largest first, in series colours", () => {
    const slices = donutSlices([group("B", 2500n), group("A", 7500n)]);
    expect(slices.map((s) => [s.key, s.share, s.color])).toEqual([
      ["A", 0.75, 1],
      ["B", 0.25, 2],
    ]);
    expect(slices[0].path).toMatch(/^M80 0 A80 80 0 1 1 /); // starts at the top, sweeps more than half
  });

  it("folds everything past six into Other, and leaves out groups with more refunds than spending", () => {
    const slices = donutSlices([...[1, 2, 3, 4, 5, 6, 7, 8].map((i) => group(`G${i}`, BigInt(i * 100))), group("Back", -500n)]);
    expect(slices).toHaveLength(7);
    expect(slices.at(-1)).toMatchObject({ key: OTHER_KEY, label: "Other", total: 300n, color: 0 });
    expect(slices.reduce((t, s) => t + s.share, 0)).toBeCloseTo(1, 10);
  });

  it("draws one group as a whole ring, and nothing when nothing was spent", () => {
    const [only] = donutSlices([group("A", 100n)]);
    expect(only.share).toBe(1);
    expect(only.path.match(/M/g)).toHaveLength(2);
    expect(donutSlices([group("A", 0n), group("B", -10n)])).toEqual([]);
  });
});

describe("trendColumns", () => {
  it("scales the tallest month to the top, with round ticks, and draws nothing for empty months", () => {
    const { columns, ticks, baseY } = trendColumns([
      { month: "2026-10", total: 0n },
      { month: "2026-11", total: 20000n },
      { month: "2026-12", total: 10000n },
    ]);
    expect(baseY).toBe(COLUMNS_SIZE.height - COLUMNS_SIZE.padding);
    expect(columns[0].height).toBe(0);
    expect(columns[1].y).toBe(COLUMNS_SIZE.padding);
    expect(columns[2].height).toBeCloseTo(columns[1].height / 2, 1);
    expect(columns[0].x).toBeLessThan(columns[1].x);
    expect(ticks[0]).toEqual({ y: baseY, cents: 0n });
    expect(ticks.at(-1)?.cents).toBe(20000n);
  });
});
