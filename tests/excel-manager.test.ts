jest.mock("@/configs/CategoryParser", () => ({
    getCategories: jest.fn(() => []),
    defaultCategories: [],
    findCategoryColorByValue: jest.fn(() => ""),
    findCategoryIconCharByValue: jest.fn(() => ""),
    updateCurrentCategory: jest.fn(),
}));

jest.mock("@/utils/DataCenter", () => ({
    fetchAllRecords: jest.fn(),
    importRecords: jest.fn(),
    deleteRecords: jest.fn(),
    logError: jest.fn(),
    fetchPayrollData: jest.fn(async () => ({ salaries: [], bonuses: [], budgets: [] })),
    fetchDepositData: jest.fn(async () => ({ banks: [], deposits: [] })),
    createBank: jest.fn(),
    updateBank: jest.fn(),
    createDeposit: jest.fn(),
    saveCustomCategory: jest.fn(),
    fetchCategoryMeta: jest.fn(async () => []),
    saveCategoryMetaEntries: jest.fn(),
    fetchBudgetSettings: jest.fn(async () => null),
    fetchPayrollSettings: jest.fn(async () => ({ salaryTaxMonthMode: "current" })),
    fetchOverviewSettings: jest.fn(async () => ({ includePayroll: true })),
    saveBudgetSettings: jest.fn(),
    savePayrollSettings: jest.fn(),
    saveOverviewSettings: jest.fn(),
    deleteSalary: jest.fn(),
    deleteBonus: jest.fn(),
    saveBudgets: jest.fn(),
    deleteDeposit: jest.fn(),
    deleteBank: jest.fn(),
}));

import { addMonths, importExcelExtras } from "@/components/settings/Manager";
import { saveCustomCategory } from "@/utils/DataCenter";

const emptyPayload = {
    deposits: [],
    banks: [],
    categories: [],
    settings: {},
};

describe("excel import helpers", () => {
    beforeEach(() => {
        jest.clearAllMocks();
    });

    it("preserves custom categories when replace import has no category sheet", async () => {
        await importExcelExtras({ ...emptyPayload, categorySheetPresent: false }, "replace");
        expect(saveCustomCategory).not.toHaveBeenCalled();
    });

    it("clears custom categories when a category sheet is present", async () => {
        await importExcelExtras({ ...emptyPayload, categorySheetPresent: true }, "replace");
        expect(saveCustomCategory).toHaveBeenCalledWith({
            id: "全部",
            label: "全部",
            level: 0,
            children: [],
        });
    });

    it("clamps maturity dates to the last day of the target month", () => {
        expect(addMonths(new Date(2026, 0, 31), 1)).toEqual(new Date(2026, 1, 28));
        expect(addMonths(new Date(2024, 1, 29), 12)).toEqual(new Date(2025, 1, 28));
        expect(addMonths(new Date(2026, 2, 31), 6)).toEqual(new Date(2026, 8, 30));
    });
});
