import crypto from "crypto";

/** Swift 的 String(Double) 对整数值会保留 ".0"，跨端生成稳定 ID 时必须一致。 */
export function swiftDouble(value: number): string {
    if (!isFinite(value)) {
        return String(value);
    }
    return Number.isInteger(value) ? `${value}.0` : String(value);
}

export function swiftDateSeconds(date: Date): string {
    return swiftDouble(date.getTime() / 1000);
}

export function stableUuid(value: string): string {
    const digest = crypto.createHash("sha256").update(value, "utf8").digest();
    const bytes = Buffer.from(digest.subarray(0, 16));
    bytes[6] = (bytes[6] & 0x0f) | 0x50;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = bytes.toString("hex");
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`.toUpperCase();
}

export function stableRecordId(input: {
    date: Date;
    amount: number;
    typeRaw: string;
    category: string;
    subCategory: string;
    remark: string;
    countInBudget: boolean;
}): string {
    return stableUuid([
        "record",
        swiftDateSeconds(input.date),
        swiftDouble(Number(input.amount)),
        input.typeRaw,
        input.category,
        input.subCategory,
        input.remark,
        input.countInBudget ? "true" : "false",
    ].join("|"));
}

export function stableCategoryId(name: string, parent: string | null): string {
    return stableUuid(`category|${parent || ""}|${name}`);
}

export function stableBankId(name: string): string {
    return stableUuid(`bank|${name}`);
}

export function stableDepositId(input: {
    bankName: string;
    amount: number;
    startDate: Date;
    years: number;
    rate: number;
    interest: number;
    order: number;
}): string {
    return stableUuid([
        "deposit",
        input.bankName,
        swiftDouble(Number(input.amount)),
        swiftDateSeconds(input.startDate),
        swiftDouble(Number(input.years)),
        swiftDouble(Number(input.rate)),
        swiftDouble(Number(input.interest)),
        String(input.order),
    ].join("|"));
}

export function stableSalaryId(input: {
    date: Date;
    baseSalary: number;
    overtimePay: number;
    oneTimeBonus: number;
    socialInsurance: number;
    tax: number;
    taxRate: number;
}): string {
    return stableUuid([
        "salary",
        swiftDateSeconds(input.date),
        swiftDouble(Number(input.baseSalary)),
        swiftDouble(Number(input.overtimePay)),
        swiftDouble(Number(input.oneTimeBonus)),
        swiftDouble(Number(input.socialInsurance)),
        swiftDouble(Number(input.tax)),
        swiftDouble(Number(input.taxRate)),
    ].join("|"));
}

export function stableBonusId(input: {
    date: Date;
    bonus: number;
    tax: number;
    taxRate: number;
}): string {
    return stableUuid([
        "bonus",
        swiftDateSeconds(input.date),
        swiftDouble(Number(input.bonus)),
        swiftDouble(Number(input.tax)),
        swiftDouble(Number(input.taxRate)),
    ].join("|"));
}

export function stableBudgetId(name: string, amount: number): string {
    return stableUuid(`budget|${name}|${swiftDouble(Number(amount))}`);
}
