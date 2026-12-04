import { describe, it, expect } from "vitest";
import { planOrderDecrement, InsufficientStockError } from "../../app/services/inventory.server";
import { formatHeight, normalizeHeight } from "../../app/utils/height";
import { invKey, parseInvKey } from "../../app/utils/variantKey";
import { searchColors, parseColorInput } from "../../app/utils/color-search";

describe("height as a variant axis", () => {
    const inv = () => [
        { size: "XS-S", color: "black", height: "148-160", stock: 5 },
        { size: "XS-S", color: "black", height: "158-170", stock: 0 },
        { size: "M-L", color: "black", stock: 4 },
    ];

    it("decrements only the row of the ordered height", () => {
        const i = inv();
        const plan = planOrderDecrement("p", 9, i, {
            size: "XS-S",
            color: "black",
            height: "148-160",
            quantity: 2,
        });
        expect(plan.after).toBe(3);
        expect(plan.variantKey).toBe("XS-S/black/148-160");
        expect(i[1].stock).toBe(0);
    });

    it("refuses a sold-out height even though the size has stock in another", () => {
        expect(() =>
            planOrderDecrement("p", 9, inv(), {
                size: "XS-S",
                color: "black",
                height: "158-170",
                quantity: 1,
            }),
        ).toThrow(InsufficientStockError);
    });

    it("refuses an order without a height when the product is sold in heights", () => {
        expect(() =>
            planOrderDecrement("p", 9, inv(), { size: "XS-S", color: "black", quantity: 1 }),
        ).toThrow(InsufficientStockError);
    });

    it("products without heights behave as before", () => {
        const plan = planOrderDecrement("p", 4, inv(), {
            size: "M-L",
            color: "black",
            quantity: 1,
        });
        expect(plan.after).toBe(3);
        expect(plan.variantKey).toBe("M-L/black");
    });
});

describe("height helpers", () => {
    it("normalizes what the owner types", () => {
        expect(normalizeHeight("148-160")).toBe("148-160");
        expect(normalizeHeight(" 148 – 160 см")).toBe("148-160");
        expect(normalizeHeight("170")).toBe("170");
        expect(normalizeHeight("160-148")).toBeNull();
        expect(normalizeHeight("abc")).toBeNull();
    });
    it("formats for display", () => {
        expect(formatHeight("148-160")).toBe("148–160 см");
        expect(formatHeight("148-160", "cm")).toBe("148–160 cm");
    });
    it("round-trips grid keys", () => {
        const hs = ["148-160", "158-170"];
        expect(parseInvKey(invKey("black", "XS-S", "158-170"), hs)).toEqual({
            color: "black",
            size: "XS-S",
            height: "158-170",
        });
        expect(parseInvKey(invKey("#1f6f8b", "M-L"), hs)).toEqual({
            color: "#1f6f8b",
            size: "M-L",
            height: null,
        });
    });
});

describe("colour search", () => {
    it("finds in English, Russian and Ukrainian, shop palette first", () => {
        expect(searchColors("blue")[0]).toMatchObject({ code: "blue", palette: true });
        expect(searchColors("синий")[0].code).toBe("blue");
        expect(searchColors("бирюз")[0].palette).toBe(true);
        expect(searchColors("изумруд")[0].hex).toBe("#50c878");
        expect(searchColors("hotpink")[0].hex).toBe("#ff69b4");
    });
    it("parses hex and rgb", () => {
        expect(parseColorInput("#ABC")).toBe("#aabbcc");
        expect(parseColorInput("rgb(31, 111, 139)")).toBe("#1f6f8b");
        expect(parseColorInput("blue")).toBeNull();
    });
});
