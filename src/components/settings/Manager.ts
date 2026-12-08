import * as XLSX from 'xlsx';
import { getCategories, defaultCategories, CategoryItem, findCategoryColorByValue, findCategoryIconCharByValue } from "@/configs/CategoryParser"
import { categoryColor, categoryIconChar } from "@/configs/CategoryPalette"
import { updateCurrentCategory } from "@/configs/CategoryParser"
import L10n from "@/configs/L10n.json"
import { Record } from "@/models/Record";
import {
    fetchAllRecords,
    importRecords,
    deleteRecords,
    logError,
    fetchPayrollData,
    fetchDepositData,
    createBank,
    updateBank,
    createDeposit,
    saveCustomCategory,
    fetchCategoryMeta,
    saveCategoryMetaEntries,
    fetchBudgetSettings,
    fetchPayrollSettings,
    fetchOverviewSettings,
    saveBudgetSettings,
    savePayrollSettings,
    saveOverviewSettings,
    deleteSalary,
    deleteBonus,
    saveBudgets,
    deleteDeposit,
    deleteBank,
} from "@/utils/DataCenter"
import { AnnualBonus, BudgetItem, SalaryRecord, SalaryTaxMonthMode } from "@/models/Payroll"
import { BudgetIncomeMode } from "@/models/Budget"
import { DepositBank, DepositRecord } from "@/models/Deposit"
import { BANK_PRESETS, presetByName, presetByIcon } from "@/configs/BankPresets"
import { CategorySettingNode } from "@/models/CategorySettingNode"
import { categoryMetaKey } from "@/models/CategoryMeta"


export async function getCategorySettingNode(type: 'current' | 'default'): Promise<CategorySettingNode[]> {
    await updateCurrentCategory()
    const data = type == 'current' ? getCategories() : defaultCategories
    const categoryNodes = data.map((category: CategoryItem) => {
        return {
            id: category.value,
            label: category.label,
            level: 1,
            children: category.children?.map((subCategory: CategoryItem) => {
                return {
                    id: subCategory.value,
                    label: subCategory.label,
                    level: 2
                }
            })
        }
    })

    return [
        {
            id: L10n.all,
            label: L10n.all,
            level: 0,
            children: categoryNodes
        }
    ]
}

export async function exportAllData(): Promise<string[][]> {
    const result: string[][] = []
    const title = ["日期", "类型", L10n.category, L10n.sub_category, L10n.amount, L10n.remark, L10n.count_in_budget];
    result.push(title)
    try {
        const records = await fetchAllRecords();
        records.forEach((record: Record) => {
            const row = [
                formatExcelDate(record.date),
                record.type,
                record.category,
                record.subCategory,
                record.amount.toFixed(2),
                record.remark,
                Number(record.countInBudget ?? 1) === 0 ? "否" : "是"
            ]
            result.push(row)
        })
        return result
    }
    catch (error: unknown) {
        logError("Export data failed:" + error);
        throw error;
    }
}

export interface WorkbookSheet {
    name: string;
    rows: (string | number)[][];
    widths?: number[];
}

export async function exportWorkbookData(): Promise<WorkbookSheet[]> {
    try {
        const recordRows = await exportAllData();
        const [payroll, depositData, payrollSettings, budgetSettings, overviewSettings] = await Promise.all([
            fetchPayrollData(),
            fetchDepositData(),
            fetchPayrollSettings(),
            fetchBudgetSettings(),
            fetchOverviewSettings(),
        ]);

        const salaryRows: (string | number)[][] = [[
            "日期", L10n.base_salary, L10n.overtime_pay, L10n.one_time_bonus,
            L10n.social_insurance, "税前", "税率(%)", "税额", L10n.net_pay
        ]];
        payroll.salaries.forEach((item: SalaryRecord) => {
            const gross = Number(item.baseSalary) + Number(item.overtimePay) + Number(item.oneTimeBonus);
            salaryRows.push([
                formatExcelDate(new Date(item.date)),
                Number(item.baseSalary).toFixed(2),
                Number(item.overtimePay).toFixed(2),
                Number(item.oneTimeBonus).toFixed(2),
                Number(item.socialInsurance).toFixed(2),
                gross.toFixed(2),
                Number(item.taxRate).toFixed(2),
                Number(item.tax).toFixed(2),
                Number(item.netPay).toFixed(2)
            ]);
        });

        const bonusRows: (string | number)[][] = [[
            "日期", L10n.bonus, "税率(%)", "税额", L10n.net_pay
        ]];
        payroll.bonuses.forEach((item: AnnualBonus) => {
            bonusRows.push([
                formatExcelDate(new Date(item.date)),
                Number(item.bonus).toFixed(2),
                Number(item.taxRate).toFixed(2),
                Number(item.tax).toFixed(2),
                Number(item.netPay).toFixed(2)
            ]);
        });

        const budgetRows: (string | number)[][] = [[L10n.budget_name, L10n.budget_amount]];
        payroll.budgets.forEach((item: BudgetItem) => {
            budgetRows.push([item.name, Number(item.amount).toFixed(2)]);
        });

        const depositRows = buildDepositRows(depositData.banks, depositData.deposits);
        const bankRows = buildBankRows(depositData.banks);
        const categoryRows = await buildCategoryRows();
        const settingRows = buildSettingRows(payrollSettings, budgetSettings, overviewSettings);

        return [
            { name: "账单", rows: recordRows, widths: [22, 12, 18, 18, 14, 32, 12] },
            { name: "预算", rows: budgetRows, widths: [24, 14] },
            { name: "工资", rows: salaryRows, widths: [22, 14, 14, 16, 14, 14, 12, 14, 14] },
            { name: "年终奖", rows: bonusRows, widths: [22, 14, 12, 14, 14] },
            { name: "存款", rows: depositRows, widths: [22, 14, 22, 10, 12, 14, 22] },
            { name: "银行", rows: bankRows, widths: [28, 16, 12, 8, 10] },
            { name: "分类", rows: categoryRows, widths: [20, 20, 12, 12, 8, 8, 10] },
            { name: "设置", rows: settingRows, widths: [18, 36] },
        ];
    }
    catch (error: unknown) {
        logError("Export workbook data failed:" + error);
        throw error;
    }
}

function formatExcelDate(value: Date | number): string {
    const date = value instanceof Date ? value : new Date(value);
    const pad = (part: number) => String(part).padStart(2, "0");
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

export function addMonths(value: Date, months: number): Date {
    const date = new Date(value);
    const day = date.getDate();
    date.setDate(1);
    date.setMonth(date.getMonth() + months);
    const lastDay = new Date(date.getFullYear(), date.getMonth() + 1, 0).getDate();
    date.setDate(Math.min(day, lastDay));
    return date;
}

function bankNameForDeposit(
    deposit: DepositRecord,
    bankMap: Map<number, DepositBank>
): string {
    const key = String(deposit.bankKey || "");
    if (key.startsWith("c:")) {
        const bank = bankMap.get(Number(key.slice(2)));
        if (bank && String(bank.name || "").trim()) {
            return String(bank.name).trim();
        }
    }
    if (key.startsWith("b:")) {
        const preset = presetByIcon(key.slice(2));
        if (preset) {
            return preset.name;
        }
    }
    if (key.startsWith("n:")) {
        return key.slice(2);
    }
    const legacy = bankMap.get(Number(deposit.bankId) || 0);
    return legacy ? String(legacy.name || "").trim() : "";
}

function buildDepositRows(banks: DepositBank[], deposits: DepositRecord[]): (string | number)[][] {
    const bankMap = new Map<number, DepositBank>();
    banks.forEach((bank) => bankMap.set(Number(bank.id), bank));
    const rows: (string | number)[][] = [[
        "银行", "金额", "存款时间", "年限", "利率(%)", "利息", "到期时间"
    ]];
    deposits.forEach((item) => {
        const start = new Date(Number(item.startDate));
        const months = Math.max(1, Math.round((Number(item.years) || 0) * 12));
        rows.push([
            bankNameForDeposit(item, bankMap),
            Number(item.amount).toFixed(2),
            formatExcelDate(start),
            Number(item.years) || 0,
            Number(item.rate) || 0,
            Number(item.interest).toFixed(2),
            formatExcelDate(addMonths(start, months)),
        ]);
    });
    return rows;
}

function buildBankRows(customBanks: DepositBank[]): (string | number)[][] {
    const rows: (string | number)[][] = [["名称", "图标", "颜色", "排序", "类型"]];
    const customNames = new Set<string>();
    customBanks.forEach((bank) => {
        const name = String(bank.name || "").trim();
        if (name) {
            customNames.add(name);
        }
    });
    BANK_PRESETS.filter((preset) => !customNames.has(preset.name)).forEach((preset, index) => {
        rows.push([preset.name, preset.icon, "2E6BD6", index, "内置"]);
    });
    customBanks.forEach((bank, index) => {
        const name = String(bank.name || "").trim();
        if (!name) {
            return;
        }
        rows.push([
            name,
            String(bank.icon || "银"),
            String(bank.colorHex || "2E6BD6"),
            typeof bank.sortOrder === "number" ? bank.sortOrder : BANK_PRESETS.length + index,
            "自定义",
        ]);
    });
    return rows;
}

async function buildCategoryRows(): Promise<(string | number)[][]> {
    await updateCurrentCategory();
    const rows: (string | number)[][] = [["名称", "父分类", "图标", "颜色", "排序", "归档", "系统分类"]];
    const categories = getCategories();
    const metaMap = new Map(
        (await fetchCategoryMeta()).map((entry) => [categoryMetaKey(entry.parentName, entry.name), entry])
    );
    const systemValues = new Set<string>();
    defaultCategories.forEach((category) => {
        systemValues.add(category.value);
        systemValues.add(category.label);
        category.children?.forEach((child) => {
            systemValues.add(child.value);
            systemValues.add(child.label);
        });
    });
    let order = 0;
    categories.forEach((category) => {
        const rootMeta = metaMap.get(categoryMetaKey("", category.label));
        const rootOrder = typeof rootMeta?.order === "number" ? rootMeta.order : order;
        order = Math.max(order, rootOrder + 1);
        rows.push([
            category.label,
            "",
            rootMeta?.icon || categoryIconChar(category.label || category.value),
            rootMeta?.colorHex || categoryColor(category.label || category.value),
            rootOrder,
            rootMeta?.isArchived ? "是" : "否",
            rootMeta?.isSystem === true || systemValues.has(category.value) || systemValues.has(category.label) ? "是" : "否",
        ]);
        category.children?.forEach((child) => {
            const childMeta = metaMap.get(categoryMetaKey(category.label, child.label));
            const childOrder = typeof childMeta?.order === "number" ? childMeta.order : order;
            order = Math.max(order, childOrder + 1);
            rows.push([
                child.label,
                category.label,
                childMeta?.icon || findCategoryIconCharByValue(child.value),
                childMeta?.colorHex || findCategoryColorByValue(child.value),
                childOrder,
                childMeta?.isArchived ? "是" : "否",
                childMeta?.isSystem === true || systemValues.has(child.value) || systemValues.has(child.label) ? "是" : "否",
            ]);
        });
    });
    return rows;
}

function buildSettingRows(
    payrollSettings: { salaryTaxMonthMode: SalaryTaxMonthMode },
    budgetSettings: { cycleEnabled: boolean; startDay: number; endDay: number; incomeMode: BudgetIncomeMode } | null,
    overviewSettings: { includePayroll: boolean }
): (string | number)[][] {
    const budget = budgetSettings || { cycleEnabled: false, startDay: 1, endDay: 31, incomeMode: "current" as BudgetIncomeMode };
    return [
        ["设置项", "值"],
        ["导出时间", formatExcelDate(new Date())],
        ["算税月份", payrollSettings.salaryTaxMonthMode === "previous" ? "上月" : "当月"],
        ["预算周期", budget.cycleEnabled ? `${budget.startDay} 日至 ${budget.endDay} 日` : "自然月"],
        ["收入计算", budget.incomeMode === "next" ? "下月" : "当月"],
        ["计入总览", overviewSettings.includePayroll ? "是" : "否"],
    ];
}

export function downloadWorkbook(sheets: WorkbookSheet[], fileName: string) {
    const stringToBuff = (str: string) => {
        const buf = new ArrayBuffer(str.length);
        const view = new Uint8Array(buf);
        for (let i = 0; i !== str.length; ++i) {
            view[i] = str.charCodeAt(i) & 0xff;
        }
        return buf;
    };

    const workbook = XLSX.utils.book_new();
    sheets.forEach((sheet) => {
        const worksheet = XLSX.utils.aoa_to_sheet(sheet.rows as any[][]);
        worksheet['!cols'] = (sheet.widths || []).map((width) => ({ wch: width }));
        XLSX.utils.book_append_sheet(workbook, worksheet, sheet.name);
    });

    const xlsxBlob = new Blob(
        [stringToBuff(XLSX.write(workbook, { bookType: 'xlsx', bookSST: false, type: 'binary' }))],
        { type: 'application/octet-stream' }
    );

    const url = URL.createObjectURL(xlsxBlob);
    const downloadLink = document.createElement('a');
    downloadLink.href = url;
    downloadLink.download = `${fileName}.xlsx`;
    document.body.appendChild(downloadLink);
    downloadLink.click();
    document.body.removeChild(downloadLink);
    URL.revokeObjectURL(url);
}


export const downloadXlsx = (dataList: string[][], fileName: string) => {
    const stringToBuff = (str: string) => {
        const buf = new ArrayBuffer(str.length);
        const view = new Uint8Array(buf);
        for (let i = 0; i !== str.length; ++i) {
            view[i] = str.charCodeAt(i) & 0xff;
        }
        return buf;
    };

    // 创建表格
    const workbook = XLSX.utils.book_new();
    const worksheet = XLSX.utils.aoa_to_sheet(dataList);

    worksheet['!cols'] = [
        { wch: 30 },
        { wch: 20 },
        { wch: 20 },
        { wch: 20 },
        { wch: 20 },
        { wch: 30 },
    ];

    XLSX.utils.book_append_sheet(workbook, worksheet, 'sheet1');

    // 创建二进制对象写入转换好的字节流
    const xlsxBlob = new Blob(
        [stringToBuff(XLSX.write(workbook, { bookType: 'xlsx', bookSST: false, type: 'binary' }))],
        { type: 'application/octet-stream' }
    );

    // 创建下载链接并触发下载
    const url = URL.createObjectURL(xlsxBlob);
    const downloadLink = document.createElement('a');
    downloadLink.href = url;
    downloadLink.download = `${fileName}.xlsx`;
    document.body.appendChild(downloadLink);
    downloadLink.click();
    document.body.removeChild(downloadLink);
    URL.revokeObjectURL(url); // 清理资源
}


export interface ImportFailedResult {
    errorIndex: string,
    errorInfo: string
}


export function parseImportData(jsonData: any[]): [ImportFailedResult[], Record[]] {
    const successResult: Record[] = []
    const failedResult: ImportFailedResult[] = []
    jsonData.forEach((item: any, index: number) => {
        if (failedResult.length > 10) {
            return [failedResult, successResult];
        }
        const time = readCell(item, ["日期", L10n.time]);
        const date = parseFlexibleDate(time);
        const amount = toOptionalNumber(readValue(item, [L10n.amount]));
        const type = readCell(item, ["类型", L10n.type]);
        const category = readCell(item, [L10n.category]);
        const subCategory = readCell(item, [L10n.sub_category]);
        if (!date) {
            failedResult.push({
                errorIndex: `${L10n.index_prefix} ${(index + 1)} ${L10n.index_suffix}`,
                errorInfo: L10n.date_failed_reason
            })
            return
        } else if (amount === undefined || amount === null || isNaN(amount)) {
            failedResult.push({
                errorIndex: `${L10n.index_prefix} ${(index + 1)} ${L10n.index_suffix}`,
                errorInfo: L10n.amount_failed_reason
            })
            return
        } else if (type === undefined || type === null || type === "" || (type !== "支出" && type !== "收入")) {
            failedResult.push({
                errorIndex: `${L10n.index_prefix} ${(index + 1)} ${L10n.index_suffix}`,
                errorInfo: L10n.type_failed_reason
            })
            return
        } else if (category === undefined || category === null || category === "") {
            failedResult.push({
                errorIndex: `${L10n.index_prefix} ${(index + 1)} ${L10n.index_suffix}`,
                errorInfo: L10n.category_failed_reason
            })
            return
        } else if (subCategory === undefined || subCategory === null || subCategory === "") {
            failedResult.push({
                errorIndex: `${L10n.index_prefix} ${(index + 1)} ${L10n.index_suffix}`,
                errorInfo: L10n.sub_category_failed_reason
            })
            return
        } else {
            const record: Record = {
                id: 0,
                date: date,
                amount: amount,
                type: type,
                category: category,
                subCategory: subCategory,
                remark: readCell(item, [L10n.remark]).toString(),
                isDeleted: false,
                syncId: 0,
                countInBudget: parseCountInBudget(readCell(item, [L10n.count_in_budget]))
            }
            successResult.push(record)
        }
    });

    return [failedResult, successResult]
}

// 这里分段发送，每段100条数据，当数据量大于100条时，分段发送
export async function importData(records: Record[]) {
    const chunkSize = 100;
    const successIDs: Number[] = []
    for (let i = 0; i < records.length; i += chunkSize) {
        const chunk = records.slice(i, i + chunkSize)
        try {
            const records = await importRecords(chunk);
            if (records !== undefined && records.length > 0) {
                successIDs.push(...records.map((record) => record.id))
            }
        }
        catch (error: unknown) {
            logError("Import records failed:" + error);
            if (successIDs.length > 0) {
                await deleteRecords(successIDs);
            }
            throw error;
        }
    }
}

function parseCountInBudget(value: any): number {
    if (value === undefined || value === null || value === "") {
        return 1;
    }
    const text = String(value).trim();
    if (text === "否" || text === "0" || text.toLowerCase() === "false") {
        return 0;
    }
    return 1;
}

function readValue(row: any, keys: string[]): any {
    if (!row) {
        return undefined;
    }
    for (const key of keys) {
        if (Object.prototype.hasOwnProperty.call(row, key)) {
            const value = row[key];
            if (value !== undefined && value !== null && String(value).trim() !== "") {
                return value;
            }
        }
    }
    return undefined;
}

function readCell(row: any, keys: string[]): string {
    const value = readValue(row, keys);
    return value === undefined ? "" : String(value).trim();
}

function parseFlexibleDate(value: any): Date | null {
    if (value === undefined || value === null || value === "") {
        return null;
    }
    if (value instanceof Date) {
        return isNaN(value.getTime()) ? null : value;
    }
    if (typeof value === "number" && value > 0 && value < 100000) {
        return new Date(Math.round((value - 25569) * 86400000));
    }
    const text = String(value).trim();
    if (!text) {
        return null;
    }
    if (/^\d+(\.\d+)?$/.test(text)) {
        const serial = Number(text);
        if (serial > 0 && serial < 100000) {
            return new Date(Math.round((serial - 25569) * 86400000));
        }
    }
    let date: Date;
    if (text.includes(L10n.year_unit) && text.includes(L10n.month_unit) && text.includes(L10n.day_unit)) {
        const formatted = text.replace(/年|月/g, "-").replace(L10n.day_unit, "");
        date = new Date(formatted);
    } else {
        date = new Date(text);
    }
    return isNaN(date.getTime()) ? null : date;
}

function normalizeNumberText(value: any): string {
    return String(value ?? "")
        .replace(/,/g, "")
        .replace(/[¥￥]/g, "")
        .replace(/%/g, "")
        .trim();
}

function toNumber(value: any): number {
    const result = Number(normalizeNumberText(value));
    return isNaN(result) ? 0 : result;
}

function toOptionalNumber(value: any): number | undefined {
    const text = normalizeNumberText(value);
    if (!text) {
        return undefined;
    }
    const result = Number(text);
    return isNaN(result) ? undefined : result;
}

function round2(value: number): number {
    return Math.round(value * 100) / 100;
}

function parseBoolean(value: any): boolean {
    const text = String(value ?? "").trim().toLowerCase();
    return text === "是" || text === "1" || text === "true";
}

export interface PayrollImportResult {
    salaries: SalaryRecord[];
    bonuses: AnnualBonus[];
    budgets: BudgetItem[];
    failed: ImportFailedResult[];
}

export function parsePayrollRows(
    salaryRows: any[],
    bonusRows: any[],
    budgetRows: any[]
): PayrollImportResult {
    const salaries: SalaryRecord[] = [];
    const bonuses: AnnualBonus[] = [];
    const budgets: BudgetItem[] = [];
    const failed: ImportFailedResult[] = [];

    salaryRows.forEach((item: any, index: number) => {
        const date = parseFlexibleDate(readValue(item, ["日期", L10n.time]));
        if (!date) {
            failed.push({ errorIndex: `${L10n.index_prefix} ${index + 1} ${L10n.index_suffix}`, errorInfo: L10n.date_failed_reason });
            return;
        }
        const baseSalary = toNumber(readValue(item, [L10n.base_salary]));
        const overtimePay = toNumber(readValue(item, [L10n.overtime_pay]));
        const oneTimeBonus = toNumber(readValue(item, [L10n.one_time_bonus]));
        const socialInsurance = toNumber(readValue(item, [L10n.social_insurance]));
        const tax = toNumber(readValue(item, ["税额", "税", L10n.tax]));
        const netPay = toOptionalNumber(readValue(item, ["实际到手", L10n.net_pay]))
            ?? round2(baseSalary + overtimePay + oneTimeBonus - socialInsurance - tax);
        salaries.push({
            id: 0,
            date: date.getTime(),
            baseSalary,
            overtimePay,
            oneTimeBonus,
            socialInsurance,
            tax,
            taxRate: toNumber(readValue(item, ["税率(%)", "税率", L10n.tax_rate])),
            netPay,
        });
    });

    bonusRows.forEach((item: any, index: number) => {
        const date = parseFlexibleDate(readValue(item, ["日期", L10n.time]));
        if (!date) {
            failed.push({ errorIndex: `${L10n.index_prefix} ${index + 1} ${L10n.index_suffix}`, errorInfo: L10n.date_failed_reason });
            return;
        }
        const bonus = toNumber(readValue(item, [L10n.bonus]));
        const tax = toNumber(readValue(item, ["税额", "税", L10n.tax]));
        const netPay = toOptionalNumber(readValue(item, ["实际到手", L10n.net_pay])) ?? round2(bonus - tax);
        bonuses.push({
            id: 0,
            date: date.getTime(),
            bonus,
            tax,
            taxRate: toNumber(readValue(item, ["税率(%)", "税率", L10n.tax_rate])),
            netPay,
        });
    });

    budgetRows.forEach((item: any) => {
        const name = readCell(item, [L10n.budget_name]);
        if (!name) {
            return;
        }
        budgets.push({
            id: 0,
            name,
            amount: toNumber(readValue(item, [L10n.budget_amount])),
        });
    });

    return { salaries, bonuses, budgets, failed };
}

export interface ExcelDepositRow {
    bankName: string;
    amount: number;
    startDate: number;
    years: number;
    rate: number;
    interest: number;
}

export interface ExcelBankRow {
    name: string;
    icon: string;
    colorHex?: string;
    sortOrder?: number;
    isSystem: boolean;
}

export interface ExcelCategoryRow {
    name: string;
    parentName: string;
    icon?: string;
    color?: string;
    order: number;
    isArchived: boolean;
    isSystem: boolean;
}

export interface ExcelSettings {
    taxMonthMode?: SalaryTaxMonthMode;
    budgetCycleEnabled?: boolean;
    budgetStartDay?: number;
    budgetEndDay?: number;
    budgetIncomeMode?: BudgetIncomeMode;
    includePayroll?: boolean;
}

export interface ExcelExtrasPayload {
    deposits: ExcelDepositRow[];
    banks: ExcelBankRow[];
    categories: ExcelCategoryRow[];
    settings: ExcelSettings;
    categorySheetPresent?: boolean;
}

export interface ExcelExtrasImportResult {
    banks: number;
    deposits: number;
    categories: number;
    failed: ImportFailedResult[];
}

export function parseDepositRows(rows: any[]): { deposits: ExcelDepositRow[]; failed: ImportFailedResult[] } {
    const deposits: ExcelDepositRow[] = [];
    const failed: ImportFailedResult[] = [];
    rows.forEach((item: any, index: number) => {
        const bankName = readCell(item, ["银行"]);
        const startDate = parseFlexibleDate(readValue(item, ["存款时间", "时间"]));
        const amount = toOptionalNumber(readValue(item, [L10n.amount]));
        if (!bankName || !startDate || amount === undefined) {
            failed.push({
                errorIndex: `${L10n.index_prefix} ${index + 1} ${L10n.index_suffix}`,
                errorInfo: !bankName ? "银行不能为空" : (!startDate ? L10n.date_failed_reason : L10n.amount_failed_reason)
            });
            return;
        }
        const years = toNumber(readValue(item, ["年限", "存款年限"])) || 1;
        const rate = toNumber(readValue(item, ["利率(%)", "利率"]));
        const interest = toOptionalNumber(readValue(item, ["利息"])) ?? round2(amount * rate / 100 * years);
        deposits.push({
            bankName,
            amount: round2(amount),
            startDate: startDate.getTime(),
            years,
            rate,
            interest,
        });
    });
    return { deposits, failed };
}

export function parseBankRows(rows: any[]): ExcelBankRow[] {
    const banks: ExcelBankRow[] = [];
    rows.forEach((item: any) => {
        const name = readCell(item, ["名称", L10n.bank_name]);
        if (!name) {
            return;
        }
        const colorHex = readCell(item, ["颜色", "银行颜色"]);
        const sortOrder = toOptionalNumber(readValue(item, ["排序", "银行排序"]));
        banks.push({
            name,
            icon: readCell(item, ["图标", L10n.bank_icon]) || "银",
            colorHex: colorHex || undefined,
            sortOrder,
            isSystem: readCell(item, ["类型"]) === "内置",
        });
    });
    return banks;
}

export function parseCategoryRows(rows: any[]): ExcelCategoryRow[] {
    const categories: ExcelCategoryRow[] = [];
    rows.forEach((item: any, index: number) => {
        const name = readCell(item, ["名称"]);
        if (!name) {
            return;
        }
        categories.push({
            name,
            parentName: readCell(item, ["父分类"]),
            icon: readCell(item, ["图标"]) || undefined,
            color: readCell(item, ["颜色"]) || undefined,
            order: toOptionalNumber(readValue(item, ["排序"])) ?? index,
            isArchived: parseBoolean(readValue(item, ["归档"])),
            isSystem: parseBoolean(readValue(item, ["系统分类"])),
        });
    });
    return categories;
}

export function parseSettingsRows(rows: any[]): ExcelSettings {
    const values = new Map<string, string>();
    rows.forEach((item: any) => {
        const key = readCell(item, ["设置项"]);
        if (key) {
            values.set(key, readCell(item, ["值"]));
        }
    });
    const settings: ExcelSettings = {};
    const taxMonth = values.get("算税月份");
    if (taxMonth !== undefined) {
        settings.taxMonthMode = taxMonth.includes("上") ? "previous" : "current";
    }
    const cycle = values.get("预算周期");
    if (cycle !== undefined) {
        if (cycle.includes("自然月")) {
            settings.budgetCycleEnabled = false;
        } else {
            const days = cycle.match(/\d+/g)?.map(Number) || [];
            if (days.length >= 2) {
                settings.budgetCycleEnabled = true;
                settings.budgetStartDay = days[0];
                settings.budgetEndDay = days[1];
            }
        }
    }
    const income = values.get("收入计算");
    if (income !== undefined) {
        settings.budgetIncomeMode = income.includes("下月") ? "next" : "current";
    }
    const overview = values.get("计入总览");
    if (overview !== undefined) {
        settings.includePayroll = parseBoolean(overview);
    }
    return settings;
}

export async function clearExcelData(presentSheets: Set<string>): Promise<void> {
    if (presentSheets.has("账单") || presentSheets.has(L10n.record_list)) {
        const records = await fetchAllRecords();
        if (records.length > 0) {
            await deleteRecords(records.map((item) => Number(item.id)));
        }
    }

    if (presentSheets.has("工资")) {
        const payroll = await fetchPayrollData();
        for (const item of payroll.salaries) {
            await deleteSalary(Number(item.id));
        }
    }
    if (presentSheets.has("年终奖")) {
        const payroll = await fetchPayrollData();
        for (const item of payroll.bonuses) {
            await deleteBonus(Number(item.id));
        }
    }
    if (presentSheets.has("预算")) {
        await saveBudgets([]);
    }

    if (presentSheets.has("存款") || presentSheets.has("银行")) {
        const depositData = await fetchDepositData();
        if (presentSheets.has("存款")) {
            for (const item of depositData.deposits) {
                await deleteDeposit(Number(item.id));
            }
        }
        if (presentSheets.has("银行")) {
            const remaining = presentSheets.has("存款") ? [] : depositData.deposits;
            for (const bank of depositData.banks) {
                const bankKey = `c:${bank.id}`;
                if (remaining.some((item) => String(item.bankKey || "") === bankKey)) {
                    continue;
                }
                await deleteBank(Number(bank.id));
            }
        }
    }

    if (presentSheets.has("分类")) {
        await saveCustomCategory({ id: L10n.all, label: L10n.all, level: 0, children: [] });
        await updateCurrentCategory();
    }
}

export async function importExcelExtras(payload: ExcelExtrasPayload, mode: "merge" | "replace" = "merge"): Promise<ExcelExtrasImportResult> {
    const result: ExcelExtrasImportResult = { banks: 0, deposits: 0, categories: 0, failed: [] };
    const current = await fetchDepositData();
    const bankIds = new Map<string, number>();
    current.banks.forEach((bank) => {
        const name = String(bank.name || "").trim();
        if (name) {
            bankIds.set(name, Number(bank.id));
        }
    });

    for (const bank of payload.banks) {
        if (presetByName(bank.name)) {
            continue;
        }
        const existingId = bankIds.get(bank.name);
        if (existingId) {
            await updateBank({
                id: existingId,
                name: bank.name,
                icon: bank.icon,
                colorHex: bank.colorHex,
                sortOrder: bank.sortOrder,
            });
            continue;
        }
        const id = await createBank({
            id: 0,
            name: bank.name,
            icon: bank.icon,
            colorHex: bank.colorHex,
            sortOrder: bank.sortOrder,
        });
        bankIds.set(bank.name, id);
        result.banks += 1;
    }

    const existingDeposits = current.deposits.map((item) => ({
        bankKey: String(item.bankKey || ""),
        startDate: Number(item.startDate),
        amount: round2(Number(item.amount)),
        years: Number(item.years) || 0,
        rate: round2(Number(item.rate)),
        interest: round2(Number(item.interest)),
    }));
    for (const item of payload.deposits) {
        const preset = presetByName(item.bankName);
        let bankKey = "";
        if (preset) {
            bankKey = `b:${preset.icon}`;
        } else {
            let bankId = bankIds.get(item.bankName);
            if (!bankId) {
                bankId = await createBank({ id: 0, name: item.bankName, icon: "" });
                bankIds.set(item.bankName, bankId);
                result.banks += 1;
            }
            bankKey = `c:${bankId}`;
        }
        const duplicate = existingDeposits.some((row) =>
            row.bankKey === bankKey &&
            Math.abs(row.startDate - item.startDate) < 24 * 60 * 60 * 1000 &&
            row.amount === item.amount &&
            row.years === item.years &&
            row.rate === item.rate &&
            row.interest === item.interest
        );
        if (duplicate) {
            continue;
        }
        await createDeposit({
            id: 0,
            bankId: 0,
            bankKey,
            startDate: item.startDate,
            amount: item.amount,
            years: item.years,
            rate: item.rate,
            interest: item.interest,
            sortOrder: 0,
        });
        existingDeposits.push({ bankKey, ...item });
        result.deposits += 1;
    }

    if (payload.categorySheetPresent || payload.categories.length > 0) {
        const roots = new Map<string, CategorySettingNode>();
        const rootOrder: string[] = [];
        if (mode === "merge") {
            await updateCurrentCategory();
            getCategories().forEach((category) => {
                roots.set(category.label, {
                    id: category.value,
                    label: category.label,
                    level: 1,
                    children: category.children?.map((child) => ({ id: child.value, label: child.label, level: 2 })) || [],
                });
                rootOrder.push(category.label);
            });
        }
        for (const row of payload.categories) {
            if (!row.parentName) {
                if (!roots.has(row.name)) {
                    roots.set(row.name, { id: row.name, label: row.name, level: 1, children: [] });
                    rootOrder.push(row.name);
                }
                continue;
            }
            let root = roots.get(row.parentName);
            if (!root) {
                root = { id: row.parentName, label: row.parentName, level: 1, children: [] };
                roots.set(row.parentName, root);
                rootOrder.push(row.parentName);
            }
            if (!root.children?.some((child) => child.label === row.name)) {
                root.children?.push({ id: row.name, label: row.name, level: 2 });
            }
        }
        await saveCustomCategory({
            id: L10n.all,
            label: L10n.all,
            level: 0,
            children: rootOrder.map((name) => roots.get(name)).filter((node): node is CategorySettingNode => !!node),
        });
        await updateCurrentCategory();
        result.categories = payload.categories.length;
    }
    if (payload.categorySheetPresent || payload.categories.length > 0) {
        await saveCategoryMetaEntries(
            payload.categories.map((row) => ({
                parentName: row.parentName,
                name: row.name,
                icon: row.icon,
                colorHex: row.color,
                order: row.order,
                isArchived: row.isArchived,
                isSystem: row.isSystem,
            })),
            mode === "replace"
        );
    }

    const settings = payload.settings;
    if (settings.taxMonthMode) {
        const currentPayroll = await fetchPayrollSettings();
        await savePayrollSettings({ ...currentPayroll, salaryTaxMonthMode: settings.taxMonthMode });
    }
    if (
        settings.budgetCycleEnabled !== undefined ||
        settings.budgetStartDay !== undefined ||
        settings.budgetEndDay !== undefined ||
        settings.budgetIncomeMode !== undefined
    ) {
        const currentBudget = await fetchBudgetSettings() || {
            cycleEnabled: false,
            startDay: 1,
            endDay: 31,
            incomeMode: "current" as BudgetIncomeMode,
        };
        await saveBudgetSettings({
            ...currentBudget,
            ...(settings.budgetCycleEnabled !== undefined ? { cycleEnabled: settings.budgetCycleEnabled } : {}),
            ...(settings.budgetStartDay !== undefined ? { startDay: settings.budgetStartDay } : {}),
            ...(settings.budgetEndDay !== undefined ? { endDay: settings.budgetEndDay } : {}),
            ...(settings.budgetIncomeMode !== undefined ? { incomeMode: settings.budgetIncomeMode } : {}),
        });
    }
    if (settings.includePayroll !== undefined) {
        await saveOverviewSettings({ includePayroll: settings.includePayroll });
    }

    return result;
}
