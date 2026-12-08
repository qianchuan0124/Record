export type ExcelImportMode = "merge" | "replace";

export interface ExcelImportPayload {
    records: any[];
    payroll: {
        salaries: any[];
        bonuses: any[];
        budgets: any[];
    };
    presentSheets: string[];
    [key: string]: any;
}

export interface ExcelImportDependencies {
    backupLocalBeforeImport(): Promise<string>;
    restoreLocalImportBackup(folder: string): Promise<void>;
    clearExcelData(sheets: Set<string>): Promise<void>;
    importData(records: any[]): Promise<void>;
    importPayroll(payload: any): Promise<void>;
    importExcelExtras(payload: any, mode: ExcelImportMode): Promise<any>;
}

export class ExcelImportError extends Error {
    restored: boolean;
    backupFolder: string;
    sidecarsSkipped: string[];

    constructor(cause: unknown, restored: boolean, backupFolder: string, sidecarsSkipped: string[] = []) {
        super(cause instanceof Error ? cause.message : String(cause));
        this.name = "ExcelImportError";
        this.restored = restored;
        this.backupFolder = backupFolder;
        this.sidecarsSkipped = sidecarsSkipped;
    }
}

export async function runExcelImport(
    payload: ExcelImportPayload,
    mode: ExcelImportMode,
    deps: ExcelImportDependencies
): Promise<{ extras: any; backupFolder: string }> {
    const backupFolder = await deps.backupLocalBeforeImport();
    try {
        if (mode === "replace") {
            await deps.clearExcelData(new Set(payload.presentSheets));
        }
        if (payload.records.length > 0) {
            await deps.importData(payload.records);
        }
        if (payload.payroll.salaries.length > 0 || payload.payroll.bonuses.length > 0 || payload.payroll.budgets.length > 0) {
            await deps.importPayroll({
                salaries: payload.payroll.salaries,
                bonuses: payload.payroll.bonuses,
                budgets: payload.payroll.budgets,
                preserveDuplicates: mode === "replace",
            });
        }
        const extras = await deps.importExcelExtras(payload, mode);
        return { extras, backupFolder };
    } catch (error) {
        let restored = false;
        let sidecarsSkipped: string[] = [];
        try {
            const result = await deps.restoreLocalImportBackup(backupFolder) as { sidecarsSkipped?: string[] } | void;
            restored = true;
            sidecarsSkipped = result && result.sidecarsSkipped ? result.sidecarsSkipped : [];
        } catch (restoreError) {
            // 恢复失败时保留原始错误，由调用方提示备份路径。
        }
        throw new ExcelImportError(error, restored, backupFolder, sidecarsSkipped);
    }
}
