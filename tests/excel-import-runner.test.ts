import { ExcelImportError, runExcelImport } from "@/utils/ExcelImportRunner";

const payload = {
    records: [{ id: 1 }],
    payroll: {
        salaries: [{ id: 1 }],
        bonuses: [],
        budgets: [],
    },
    presentSheets: ["工资"],
};

function dependencies(overrides: Record<string, any> = {}) {
    return {
        backupLocalBeforeImport: jest.fn(async () => "/tmp/backup"),
        restoreLocalImportBackup: jest.fn(async () => undefined),
        clearExcelData: jest.fn(async () => undefined),
        importData: jest.fn(async () => undefined),
        importPayroll: jest.fn(async () => undefined),
        importExcelExtras: jest.fn(async () => ({ failed: [] })),
        ...overrides,
    };
}

describe("excel import runner", () => {
    it("restores the pre-import backup when a merge step fails", async () => {
        const deps = dependencies({
            importPayroll: jest.fn(async () => {
                throw new Error("payroll failed");
            }),
        });

        await expect(runExcelImport(payload, "merge", deps)).rejects.toMatchObject({
            name: "ExcelImportError",
            restored: true,
            backupFolder: "/tmp/backup",
        } as Partial<ExcelImportError>);
        expect(deps.importData).toHaveBeenCalledTimes(1);
        expect(deps.restoreLocalImportBackup).toHaveBeenCalledWith("/tmp/backup");
    });

    it("does not restore after a successful merge import", async () => {
        const deps = dependencies();
        await expect(runExcelImport(payload, "merge", deps)).resolves.toMatchObject({
            extras: { failed: [] },
            backupFolder: "/tmp/backup",
        });
        expect(deps.restoreLocalImportBackup).not.toHaveBeenCalled();
    });

    it("clears selected sheets before replace import", async () => {
        const deps = dependencies();
        await runExcelImport({ ...payload, presentSheets: ["账单", "工资"] }, "replace", deps);
        expect(deps.clearExcelData).toHaveBeenCalledWith(new Set(["账单", "工资"]));
        expect(deps.importPayroll).toHaveBeenCalledWith(expect.objectContaining({ preserveDuplicates: true }));
    });
});
