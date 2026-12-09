import sqlite3 from "sqlite3";
import path from "path";
import { ipcMain } from "electron";
import { app } from 'electron';
import { Record } from "@/models/Record";
import { PayrollData, SalaryRecord, AnnualBonus, BudgetItem, PayrollSettings, OverviewSettings } from "@/models/Payroll";
import { DepositBank, DepositData, DepositRecord } from "@/models/Deposit";
import { BudgetSettings } from "@/models/Budget";
import { presetByIcon, presetByName } from "@/configs/BankPresets";
import { calcSalaryTax } from "@/utils/PayrollTax";
import { IpcResponse, IpcType } from "@/models/IpcResponse";
import fs from "fs/promises";
import { ErrorType } from "./ErrorInfo";
import { logError, logInfo } from "@/utils/Log";
import { stableBankId, stableBonusId, stableBudgetId, stableCategoryId, stableDepositId, stableRecordId, stableSalaryId, stableUuid } from "@/utils/StableUUID";

export const userDataPath = app.getPath('userData');
export const dbPath = path.join(userDataPath, "records.db");
export const customCategoryPath = path.join(userDataPath, "category-custom.json");
const categoryMetaPath = path.join(userDataPath, "category-sync-meta.json");
const syncTombstonePath = path.join(userDataPath, "sync-tombstones-v2.json");

logInfo("dbPath: " + dbPath);

const createTableSql = `
CREATE TABLE record (
    id INTEGER PRIMARY KEY,
    amount INTEGER NOT NULL,
    type TEXT NOT NULL,
    date Date NOT NULL,
    category TEXT NOT NULL,
    subCategory TEXT NOT NULL,
    remark TEXT NOT NULL,
    isDeleted BOOLEAN Default 0,
    syncId INTEGER DEFAULT 0,
    countInBudget BOOLEAN DEFAULT 1
);
`

// 薪酬相关表。云端恢复旧快照时也会走这里的 IF NOT EXISTS，保证表结构始终可用。
const createPayrollTableSql = `
CREATE TABLE IF NOT EXISTS salary_record (
    id INTEGER PRIMARY KEY,
    date INTEGER NOT NULL,
    baseSalary REAL NOT NULL DEFAULT 0,
    overtimePay REAL NOT NULL DEFAULT 0,
    oneTimeBonus REAL NOT NULL DEFAULT 0,
    socialInsurance REAL NOT NULL DEFAULT 0,
    tax REAL NOT NULL DEFAULT 0,
    taxRate REAL NOT NULL DEFAULT 0,
    netPay REAL NOT NULL DEFAULT 0,
    taxManual BOOLEAN DEFAULT 0,
    isDeleted BOOLEAN DEFAULT 0,
    syncId INTEGER DEFAULT 0
);

CREATE TABLE IF NOT EXISTS annual_bonus (
    id INTEGER PRIMARY KEY,
    date INTEGER NOT NULL,
    bonus REAL NOT NULL DEFAULT 0,
    tax REAL NOT NULL DEFAULT 0,
    taxRate REAL NOT NULL DEFAULT 0,
    netPay REAL NOT NULL DEFAULT 0,
    isDeleted BOOLEAN DEFAULT 0,
    syncId INTEGER DEFAULT 0
);

CREATE TABLE IF NOT EXISTS budget_item (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    amount REAL NOT NULL DEFAULT 0,
    isDeleted BOOLEAN DEFAULT 0,
    syncId INTEGER DEFAULT 0
);

CREATE TABLE IF NOT EXISTS deposit_bank (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    icon TEXT DEFAULT '',
    isDeleted BOOLEAN DEFAULT 0,
    syncId INTEGER DEFAULT 0
);

CREATE TABLE IF NOT EXISTS deposit_record (
    id INTEGER PRIMARY KEY,
    bankId INTEGER NOT NULL DEFAULT 0,
    bankKey TEXT DEFAULT '',
    startDate INTEGER NOT NULL,
    amount REAL NOT NULL DEFAULT 0,
    years REAL NOT NULL DEFAULT 0,
    rate REAL NOT NULL DEFAULT 0,
    interest REAL NOT NULL DEFAULT 0,
    sortOrder INTEGER DEFAULT 0,
    isDeleted BOOLEAN DEFAULT 0,
    syncId INTEGER DEFAULT 0
);

CREATE TABLE IF NOT EXISTS app_setting (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL DEFAULT '',
    syncId INTEGER DEFAULT 0
);
`

// 数据库连接实例，需要支持云端恢复后替换整个数据库文件，因此保持可变
let db: sqlite3.Database;

export function getDb(): sqlite3.Database {
    return db;
}

// 连接到数据库，如果数据库不存在则会被创建，并确保表结构已是最新
function openDatabase(): Promise<void> {
    return new Promise((resolve, reject) => {
        db = new sqlite3.Database(dbPath, (err) => {
            if (err) {
                logError("Connected database failed, error:" + err.message);
                reject(err);
                return;
            }
            logInfo("Connected to the records database.");
            // 检查record表是否存在
            db.get(
                "SELECT name FROM sqlite_master WHERE type='table' AND name='record';",
                (err, row) => {
                    if (err) {
                        logError("check table failed, error:" + err.message);
                        reject(err);
                        return;
                    }
                    if (row) {
                        logInfo('Table "record" already exists.');
                        upgrateDatabase().then(resolve).catch(reject);
                    } else {
                        logInfo('Table "record" does not exist. Creating table...');
                        // 读取schema.sql文件并执行SQL语句创建表
                        db.exec(createTableSql, (err) => {
                            if (err) {
                                logError("Create table failed, error:" + err.message);
                                reject(err);
                                return;
                            }
                            db.exec(createPayrollTableSql, (payrollErr) => {
                                if (payrollErr) {
                                    logError("Create payroll tables failed, error:" + payrollErr.message);
                                    reject(payrollErr);
                                    return;
                                }
                                logInfo('Table "record" has been created.');
                                // 新库同样要补齐 v2 同步列/触发器和唯一索引；
                                // 否则首次安装后 syncUuid/updatedAt 等字段不存在。
                                upgrateDatabase().then(resolve).catch(reject);
                            });
                        });
                    }
                }
            );
        });
    });
}

// 应用启动时立即建立连接，保留即用即查的行为
let databaseInitError: Error | null = null;
const dbReady = openDatabase().catch((err) => {
    databaseInitError = err instanceof Error ? err : new Error(String(err));
    logError("init database failed, error:" + err);
});

export function whenDatabaseReady(): Promise<void> {
    return dbReady;
}

// 数据库打开失败时，界面层需要知道原因（IPC handler 可能因此没注册）
export function getDatabaseInitError(): Error | null {
    return databaseInitError;
}

export function closeDatabase(): Promise<void> {
    return new Promise((resolve) => {
        if (!db) {
            resolve();
            return;
        }
        db.close(() => resolve());
    });
}

// 云端恢复会用快照文件整体覆盖本地数据库，覆盖后需要重新打开连接
export async function reopenDatabase(): Promise<void> {
    await closeDatabase();
    await openDatabase();
    clearOverviewSettingsCache();
}

function execSql(sql: string): Promise<void> {
    return new Promise((resolve, reject) => {
        db.exec(sql, (err) => {
            if (err) {
                logError("exec sql failed: " + err.message);
                reject(err);
            } else {
                resolve();
            }
        });
    });
}

async function ensureColumn(table: string, column: string, definition: string): Promise<void> {
    const rows = await dbAll(`PRAGMA table_info(${table});`, []) as { name: string }[];
    if (rows.some((row) => row.name === column)) {
        return;
    }
    await new Promise<void>((resolve, reject) => {
        db.run(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition};`, (err) => {
            if (err) {
                logError(`Add ${table}.${column} failed: ` + err.message);
                reject(err);
            } else {
                logInfo(`${table}.${column} added.`);
                resolve();
            }
        });
    });
}

async function migrateDepositBankKeys(): Promise<void> {
    await ensureColumn("deposit_record", "bankKey", "TEXT DEFAULT ''");
    await ensureColumn("deposit_record", "amount", "REAL NOT NULL DEFAULT 0");
    // 历史数据没有本金时，用 利息 / (利率 × 年限) 反推本金
    await runDatabase(
        `UPDATE deposit_record
         SET amount = ROUND(interest / (rate / 100.0 * years), 2)
         WHERE amount = 0 AND interest > 0 AND rate > 0 AND years > 0`
    );
    const rows = await dbAll(
        `SELECT d.id AS id, d.bankId AS bankId, IFNULL(b.name, '') AS name
         FROM deposit_record d LEFT JOIN deposit_bank b ON b.id = d.bankId
         WHERE IFNULL(d.bankKey, '') = ''`,
        []
    ) as { id: number; bankId: number; name: string }[];
    for (const row of rows) {
        const preset = presetByName(row.name);
        const key = preset ? `b:${preset.icon}` : (row.bankId ? `c:${row.bankId}` : "");
        await runDatabase("UPDATE deposit_record SET bankKey = ? WHERE id = ?", [key, row.id]);
    }

    // 内置银行信息保存在安装包内，不再作为同步数据保留
    const banks = await dbAll("SELECT id, name FROM deposit_bank WHERE isDeleted = 0", []) as { id: number; name: string }[];
    for (const bank of banks) {
        if (!presetByName(bank.name)) {
            continue;
        }
        const used = await dbGet(
            "SELECT COUNT(*) AS total FROM deposit_record WHERE isDeleted = 0 AND bankKey = ?",
            [`c:${bank.id}`]
        ) as { total: number };
        if (Number((used as { total: number }).total) === 0) {
            // 内置银行不落库、不参与同步，迁移时直接移除历史记录
            await runDatabase("DELETE FROM deposit_bank WHERE id = ?", [bank.id]);
        }
    }
}

const SYNC_TABLES = [
    { table: "record", key: "id", hasDeleted: true },
    { table: "salary_record", key: "id", hasDeleted: true },
    { table: "annual_bonus", key: "id", hasDeleted: true },
    { table: "budget_item", key: "id", hasDeleted: true },
    { table: "deposit_bank", key: "id", hasDeleted: true },
    { table: "deposit_record", key: "id", hasDeleted: true },
    { table: "app_setting", key: "key", hasDeleted: false },
];

const SQL_UUID = `upper(hex(randomblob(4))) || '-' || upper(hex(randomblob(2))) || '-4' || substr(upper(hex(randomblob(2))), 2) || '-' || substr('89AB', (abs(random()) % 4) + 1, 1) || substr(upper(hex(randomblob(2))), 2) || '-' || upper(hex(randomblob(6)))`;
const SQL_NOW = "CAST(strftime('%s','now') AS INTEGER) * 1000";

function uniqueSyncId(candidate: string, used: Set<string>, prefix: string, rowId: any): string {
    let value = String(candidate || "");
    if (!value || used.has(value)) {
        value = stableUuid(`${prefix}|legacy-duplicate|${rowId}|${candidate || ""}`);
    }
    used.add(value);
    return value;
}

// 新插入的行没有 syncUuid 时要等下次启动迁移才补；如果同一个会话里出现两条内容相同的记录，
// 导出时会按字段派生出相同的 ID。这里在任何导出/合并前先把缺失的 ID 补成随机 UUID。
export async function stampMissingSyncIdentity(): Promise<void> {
    for (const item of SYNC_TABLES) {
        if (!item.hasDeleted) {
            continue; // app_setting 没有 syncUuid 列
        }
        await runDatabase(
            `UPDATE ${item.table} SET
                 syncUuid = COALESCE(NULLIF(syncUuid, ''), ${SQL_UUID}),
                 updatedAt = COALESCE(updatedAt, ${SQL_NOW}),
                 originPlatform = COALESCE(originPlatform, 'desktop')
             WHERE syncUuid IS NULL OR syncUuid = ''`,
            []
        );
    }
}

async function normalizeSyncUuidCase(): Promise<void> {
    for (const item of SYNC_TABLES) {
        const keyColumn = item.key;
        const rows = await dbAll(
            `SELECT ${keyColumn} AS rowKey, syncUuid FROM ${item.table} WHERE syncUuid IS NOT NULL`,
            []
        ) as any[];
        const used = new Map<string, any>();
        for (const row of rows) {
            const current = String(row.syncUuid || "");
            const upper = current.toUpperCase();
            if (!upper) {
                // 空字符串会参与唯一索引；按行生成稳定 fallback，避免迁移卡死。
                const fallback = stableUuid(`${item.table}|empty-sync-uid|${row.rowKey}`);
                await runDatabase(
                    `UPDATE ${item.table} SET syncUuid = ? WHERE ${keyColumn} = ?`,
                    [fallback, row.rowKey]
                );
                used.set(fallback, row.rowKey);
                continue;
            }
            if (used.has(upper) && String(used.get(upper)) !== String(row.rowKey)) {
                const fallback = stableUuid(`${item.table}|case-collision|${row.rowKey}|${current}`);
                await runDatabase(
                    `UPDATE ${item.table} SET syncUuid = ? WHERE ${keyColumn} = ?`,
                    [fallback, row.rowKey]
                );
                used.set(fallback, row.rowKey);
            } else if (current !== upper) {
                await runDatabase(
                    `UPDATE ${item.table} SET syncUuid = ? WHERE ${keyColumn} = ?`,
                    [upper, row.rowKey]
                );
                used.set(upper, row.rowKey);
            } else {
                used.set(upper, row.rowKey);
            }
        }
    }
}

async function migrateSyncMetadata(): Promise<void> {
    const now = Date.now();
    const recordRows = await dbAll(
        `SELECT id, date, amount, type, category, subCategory, remark, countInBudget, syncUuid, updatedAt, deletedAt, originPlatform, isDeleted
         FROM record
         WHERE syncUuid IS NULL OR updatedAt IS NULL OR originPlatform IS NULL OR (isDeleted = 1 AND deletedAt IS NULL)`,
        []
    ) as any[];
    const recordUsed = new Set<string>();
    for (const row of recordRows) {
        const date = new Date(Number(row.date) || now);
        const typeRaw = row.type === "收入" ? "income" : "expense";
        const updatedAt = Number(row.updatedAt) || Number(row.date) || now;
        const syncUuid = uniqueSyncId(row.syncUuid || stableRecordId({
            date,
            amount: Number(row.amount) || 0,
            typeRaw,
            category: String(row.category || ""),
            subCategory: String(row.subCategory || ""),
            remark: String(row.remark || ""),
            countInBudget: Number(row.countInBudget === undefined || row.countInBudget === null ? 1 : row.countInBudget) !== 0,
        }), recordUsed, "record", row.id);
        await runDatabase(
            "UPDATE record SET syncUuid = ?, updatedAt = ?, deletedAt = ?, originPlatform = ? WHERE id = ?",
            [syncUuid, updatedAt, Number(row.isDeleted) === 1 ? (Number(row.deletedAt) || updatedAt) : null, row.originPlatform || "desktop", row.id]
        );
    }

    const salaryRows = await dbAll(
        `SELECT id, date, baseSalary, overtimePay, oneTimeBonus, socialInsurance, tax, taxRate, syncUuid, updatedAt, deletedAt, originPlatform, isDeleted
         FROM salary_record
         WHERE syncUuid IS NULL OR updatedAt IS NULL OR originPlatform IS NULL OR (isDeleted = 1 AND deletedAt IS NULL)`,
        []
    ) as any[];
    const salaryUsed = new Set<string>();
    for (const row of salaryRows) {
        const date = new Date(Number(row.date) || now);
        const updatedAt = Number(row.updatedAt) || Number(row.date) || now;
        const syncUuid = uniqueSyncId(row.syncUuid || stableSalaryId({
            date,
            baseSalary: Number(row.baseSalary) || 0,
            overtimePay: Number(row.overtimePay) || 0,
            oneTimeBonus: Number(row.oneTimeBonus) || 0,
            socialInsurance: Number(row.socialInsurance) || 0,
            tax: Number(row.tax) || 0,
            taxRate: Number(row.taxRate) || 0,
        }), salaryUsed, "salary", row.id);
        await runDatabase(
            "UPDATE salary_record SET syncUuid = ?, updatedAt = ?, deletedAt = ?, originPlatform = ? WHERE id = ?",
            [syncUuid, updatedAt, Number(row.isDeleted) === 1 ? (Number(row.deletedAt) || updatedAt) : null, row.originPlatform || "desktop", row.id]
        );
    }

    const bonusRows = await dbAll(
        `SELECT id, date, bonus, tax, taxRate, syncUuid, updatedAt, deletedAt, originPlatform, isDeleted
         FROM annual_bonus
         WHERE syncUuid IS NULL OR updatedAt IS NULL OR originPlatform IS NULL OR (isDeleted = 1 AND deletedAt IS NULL)`,
        []
    ) as any[];
    const bonusUsed = new Set<string>();
    for (const row of bonusRows) {
        const date = new Date(Number(row.date) || now);
        const updatedAt = Number(row.updatedAt) || Number(row.date) || now;
        const syncUuid = uniqueSyncId(row.syncUuid || stableBonusId({
            date,
            bonus: Number(row.bonus) || 0,
            tax: Number(row.tax) || 0,
            taxRate: Number(row.taxRate) || 0,
        }), bonusUsed, "bonus", row.id);
        await runDatabase(
            "UPDATE annual_bonus SET syncUuid = ?, updatedAt = ?, deletedAt = ?, originPlatform = ? WHERE id = ?",
            [syncUuid, updatedAt, Number(row.isDeleted) === 1 ? (Number(row.deletedAt) || updatedAt) : null, row.originPlatform || "desktop", row.id]
        );
    }

    const budgetRows = await dbAll(
        `SELECT id, name, amount, syncUuid, updatedAt, deletedAt, originPlatform, isDeleted
         FROM budget_item
         WHERE syncUuid IS NULL OR updatedAt IS NULL OR originPlatform IS NULL OR (isDeleted = 1 AND deletedAt IS NULL)`,
        []
    ) as any[];
    const budgetUsed = new Set<string>();
    for (const row of budgetRows) {
        const updatedAt = Number(row.updatedAt) || now;
        const syncUuid = uniqueSyncId(row.syncUuid || stableBudgetId(String(row.name || ""), Number(row.amount) || 0), budgetUsed, "budget", row.id);
        await runDatabase(
            "UPDATE budget_item SET syncUuid = ?, updatedAt = ?, deletedAt = ?, originPlatform = ? WHERE id = ?",
            [syncUuid, updatedAt, Number(row.isDeleted) === 1 ? (Number(row.deletedAt) || updatedAt) : null, row.originPlatform || "desktop", row.id]
        );
    }

    const bankRows = await dbAll(
        `SELECT id, name, syncUuid, updatedAt, deletedAt, originPlatform, isDeleted
         FROM deposit_bank
         WHERE syncUuid IS NULL OR updatedAt IS NULL OR originPlatform IS NULL OR (isDeleted = 1 AND deletedAt IS NULL)`,
        []
    ) as any[];
    const bankUsed = new Set<string>();
    for (const row of bankRows) {
        const updatedAt = Number(row.updatedAt) || now;
        const syncUuid = uniqueSyncId(row.syncUuid || stableBankId(String(row.name || "")), bankUsed, "bank", row.id);
        await runDatabase(
            "UPDATE deposit_bank SET syncUuid = ?, updatedAt = ?, deletedAt = ?, originPlatform = ? WHERE id = ?",
            [syncUuid, updatedAt, Number(row.isDeleted) === 1 ? (Number(row.deletedAt) || updatedAt) : null, row.originPlatform || "desktop", row.id]
        );
    }

    const depositRows = await dbAll(
        `SELECT d.id, d.startDate, d.amount, d.years, d.rate, d.interest, d.sortOrder, d.bankKey,
                COALESCE(b.name, '') AS bankName, d.syncUuid, d.updatedAt, d.deletedAt, d.originPlatform, d.isDeleted
         FROM deposit_record d
         LEFT JOIN deposit_bank b ON b.id = CASE
             WHEN d.bankKey LIKE 'c:%' THEN CAST(substr(d.bankKey, 3) AS INTEGER)
             ELSE d.bankId END
         WHERE d.syncUuid IS NULL OR d.updatedAt IS NULL OR d.originPlatform IS NULL OR (d.isDeleted = 1 AND d.deletedAt IS NULL)`,
        []
    ) as any[];
    const depositUsed = new Set<string>();
    for (const row of depositRows) {
        const startDate = new Date(Number(row.startDate) || now);
        const updatedAt = Number(row.updatedAt) || Number(row.startDate) || now;
        const bankKey = String(row.bankKey || "");
        const preset = bankKey.startsWith("b:") ? presetByIcon(bankKey.slice(2)) : undefined;
        const bankName = String(row.bankName || "").trim() || (preset ? preset.name : "");
        const syncUuid = uniqueSyncId(row.syncUuid || stableDepositId({
            bankName,
            amount: Number(row.amount) || 0,
            startDate,
            years: Number(row.years) || 0,
            rate: Number(row.rate) || 0,
            interest: Number(row.interest) || 0,
            order: Number(row.sortOrder) || 0,
        }), depositUsed, "deposit", row.id);
        await runDatabase(
            "UPDATE deposit_record SET syncUuid = ?, updatedAt = ?, deletedAt = ?, originPlatform = ? WHERE id = ?",
            [syncUuid, updatedAt, Number(row.isDeleted) === 1 ? (Number(row.deletedAt) || updatedAt) : null, row.originPlatform || "desktop", row.id]
        );
    }

    const settings = await dbAll(
        `SELECT key, updatedAt, originPlatform
         FROM app_setting
         WHERE syncUuid IS NULL OR updatedAt IS NULL OR originPlatform IS NULL`,
        []
    ) as any[];
    const settingUsed = new Set<string>();
    for (const row of settings) {
        await runDatabase(
            "UPDATE app_setting SET syncUuid = ?, updatedAt = ?, originPlatform = ? WHERE key = ?",
            [uniqueSyncId(stableUuid(`setting|${row.key}`), settingUsed, "setting", row.key), Number(row.updatedAt) || now, row.originPlatform || "desktop", row.key]
        );
    }
}

async function installSyncTriggers(): Promise<void> {
    for (const item of SYNC_TABLES) {
        const key = `NEW.${item.key}`;
        const oldKey = `OLD.${item.key}`;
        const keyCondition = `${item.key} = ${key}`;
        const deleteInsert = item.hasDeleted
            ? `, deletedAt = CASE WHEN NEW.isDeleted = 1 AND NEW.deletedAt IS NULL THEN COALESCE(NEW.updatedAt, ${SQL_NOW}) ELSE NEW.deletedAt END`
            : "";
        await execSql(`
            DROP TRIGGER IF EXISTS trg_${item.table}_sync_insert;
            CREATE TRIGGER trg_${item.table}_sync_insert AFTER INSERT ON ${item.table}
            WHEN NEW.syncUuid IS NULL OR NEW.updatedAt IS NULL OR NEW.originPlatform IS NULL
            BEGIN
                UPDATE ${item.table}
                SET syncUuid = COALESCE(NEW.syncUuid, ${SQL_UUID}),
                    updatedAt = COALESCE(NEW.updatedAt, ${SQL_NOW}),
                    originPlatform = COALESCE(NEW.originPlatform, 'desktop')${deleteInsert}
                WHERE ${keyCondition};
            END;
        `);
        const updateGuard = item.hasDeleted
            ? "AND (NEW.isDeleted IS NULL OR NEW.isDeleted = 0)"
            : "";
        await execSql(`
            DROP TRIGGER IF EXISTS trg_${item.table}_sync_touch;
            CREATE TRIGGER trg_${item.table}_sync_touch AFTER UPDATE ON ${item.table}
            WHEN NEW.updatedAt IS OLD.updatedAt ${updateGuard}
            BEGIN
                UPDATE ${item.table} SET updatedAt = ${SQL_NOW} WHERE ${keyCondition};
            END;
        `);
        if (item.hasDeleted) {
            await execSql(`
                DROP TRIGGER IF EXISTS trg_${item.table}_sync_deleted;
                CREATE TRIGGER trg_${item.table}_sync_deleted AFTER UPDATE OF isDeleted ON ${item.table}
                WHEN NEW.isDeleted IS NOT OLD.isDeleted
                BEGIN
                    UPDATE ${item.table}
                    SET deletedAt = CASE WHEN NEW.isDeleted = 1 THEN COALESCE(NEW.deletedAt, ${SQL_NOW}) ELSE NULL END
                    WHERE ${keyCondition};
                END;
            `);
        }
        await execSql(`CREATE UNIQUE INDEX IF NOT EXISTS idx_${item.table}_sync_uuid ON ${item.table}(syncUuid) WHERE syncUuid IS NOT NULL;`);
    }
}

async function migrateSyncSchema(): Promise<void> {
    const definitions: { [key: string]: string } = {
        syncUuid: "TEXT",
        updatedAt: "INTEGER",
        deletedAt: "INTEGER",
        originPlatform: "TEXT",
    };
    for (const item of SYNC_TABLES) {
        for (const [column, definition] of Object.entries(definitions)) {
            if (item.table === "app_setting" && column === "deletedAt") {
                continue;
            }
            await ensureColumn(item.table, column, definition);
        }
    }
    await ensureColumn("deposit_bank", "colorHex", "TEXT DEFAULT ''");
    await ensureColumn("deposit_bank", "sortOrder", "INTEGER DEFAULT 0");
    await normalizeSyncUuidCase();
    await migrateSyncMetadata();
    await installSyncTriggers();
}

async function upgrateDatabase(): Promise<void> {
    try {
        await execSql(createPayrollTableSql);
        await ensureColumn("salary_record", "taxManual", "BOOLEAN DEFAULT 0");
        await ensureColumn("record", "syncId", "INTEGER DEFAULT 0");
        await ensureColumn("record", "countInBudget", "BOOLEAN DEFAULT 1");
        await migrateDepositBankKeys();
        await migrateSyncSchema();
    } catch (error) {
        logError("upgrade database failed: " + error);
        throw error;
    }
}

async function clearAllLocalData(): Promise<void> {
    await execSql("BEGIN IMMEDIATE");
    try {
        for (const item of SYNC_TABLES) {
            await runDatabase(`DELETE FROM ${item.table}`);
        }
        await execSql("COMMIT");
    } catch (error) {
        try {
            await execSql("ROLLBACK");
        } catch (rollbackError) {
            logError("clear all data rollback failed: " + rollbackError);
        }
        throw error;
    }
    clearOverviewSettingsCache();
    for (const file of [customCategoryPath, categoryMetaPath, syncTombstonePath]) {
        try {
            await fs.unlink(file);
        } catch (error: any) {
            if (error && error.code !== "ENOENT") {
                logError("clear all data file failed: " + file + ", " + error);
            }
        }
    }
    logInfo("all local data cleared");
}

export function databaseListen() {
    ipcMain.handle(IpcType.TOTAL_AMOUNT_BY_Filter, async (event, filter) => {
        logInfo("fetch total amount by date range");
        try {
            const result = await fetchTotalAmountByFilter(filter);
            return handleResult(result);
        }
        catch (error: unknown) {
            logError("Fetching total amount by date range failed:" + error);
            return handleError(error);
        }
    })

    ipcMain.handle(IpcType.CREATE_RECORD, async (event, record) => {
        logInfo("will create record");
        try {
            const result = await createRecord(JSON.parse(record));
            return handleResult(result);
        }
        catch (error: unknown) {
            logError("Creating record failed:" + error);
            return handleError(error);
        }
    });

    ipcMain.handle(IpcType.FETCH_RECORDS_BY_FILTER, async (event, filter) => {
        logInfo("will get all records");
        try {
            const result = await fetchRecordsByFilter(filter);
            logInfo("get all records success");
            return handleResult(result);
        }
        catch (error: unknown) {
            logError("Fetching records failed:" + error);
            return handleError(error);
        }
    });

    ipcMain.handle(IpcType.TOTAL_AMOUNT, async (event) => {
        logInfo("will fetch total amount");
        try {
            const result = await fetchTotalAmount();
            return handleResult(result);
        }
        catch (error: unknown) {
            logError("Fetching total amount failed:" + error);
            return handleError(error);
        }
    });

    ipcMain.handle(IpcType.UPDATE_RECORD, async (event, record) => {
        logInfo("will update record");
        try {
            const result = await updateRecord(JSON.parse(record) as Record, true);
            logInfo("update record success");
            return handleResult(result);
        }
        catch (error: unknown) {
            logError("Updating record failed:" + error);
            return handleError(error);
        }
    });

    ipcMain.handle(IpcType.DELETE_RECORD, async (event, record) => {
        logInfo("will delete record");
        try {
            const realRecord = JSON.parse(record) as Record;
            const result = await updateRecord({ ...realRecord, isDeleted: true }, true);
            logInfo("delete record success");
            return handleResult(result);
        }
        catch (error: unknown) {
            logError("Deleting record failed:" + error);
            return handleError(error);
        }
    })

    ipcMain.handle(IpcType.YEARLY_DATA, async (event, years, recordType) => {
        logInfo("will fetch yearly data");
        try {
            const result = await yearlyData(JSON.parse(years) as number[], normalizeRecordType(recordType));
            logInfo("fetch yearly data success");
            return handleResult(result);
        }
        catch (error: unknown) {
            logError("Fetching yearly data failed:" + error);
            return handleError(error);
        }
    })

    ipcMain.handle(IpcType.TOTAL_CATEGORY_AMOUNT, async (event) => {
        logInfo("will fetch total amount by category");
        try {
            const result = await getTopCategoryByAmount()
            logInfo("fetch total amount by category success");
            return handleResult(result);
        }
        catch (error: unknown) {
            logError("Fetching total amount by category failed:" + error);
            return handleError(error);
        }
    })

    ipcMain.handle(IpcType.CATGORY_DATA, async (event, category) => {
        logInfo("will fetch total amount by category");
        try {
            const result = await getTopSubCategoryByAmount(category)
            logInfo("fetch total amount by category success");
            return handleResult(result);
        }
        catch (error: unknown) {
            logError("Fetching total amount by category failed:" + error);
            return handleError(error);
        }
    })

    ipcMain.handle(IpcType.YEARLY_CATEGORY_DATA, async (event, year, category, recordType) => {
        logInfo("will fetch total amount by category in years");
        try {
            const result = await getTopSubCategoryByYear(year, category, normalizeRecordType(recordType));
            logInfo("fetch total amount by category in years success");
            return handleResult(result);
        }
        catch (error: unknown) {
            logError("Fetching total amount by category in years failed:" + error);
            return handleError(error);
        }
    })

    ipcMain.handle(IpcType.YEARLY_TOTAL_CATEGORY, async (event, year, recordType) => {
        logInfo("will fetch total amount by category in years");
        try {
            const result = await getYearlyTotalInfo(year, normalizeRecordType(recordType));
            logInfo("fetch total amount by category in years success");
            return handleResult(result);
        }
        catch (error: unknown) {
            logError("Fetching total amount by category in years failed:" + error);
            return handleError(error);
        }
    })

    ipcMain.handle(IpcType.TIME_LINE_DATA, async () => {
        logInfo("will fetch time line data");
        try {
            const result = await getTimeLineByYears();
            logInfo("fetch time line data success");
            return handleResult(result);
        }
        catch (error: unknown) {
            logError("Fetching time line data failed:" + error);
            return handleError(error);
        }
    })

    ipcMain.handle(IpcType.IMPORT_RECORDS, async (event, records) => {
        logInfo("will import records");
        try {
            const result = await batchInsertRecords(JSON.parse(records) as Record[]);
            logInfo("import records success");
            return handleResult(result);
        }
        catch (error: unknown) {
            logError("Importing records failed:" + error);
            return handleError(error);
        }
    })


    ipcMain.handle(IpcType.PATCH_DELETE_RECORDS, async (event, ids) => {
        logInfo("will delete records by ids");
        try {
            const result = await batchDeleteRecords(JSON.parse(ids) as number[]);
            logInfo("delete records by ids success");
            return handleResult(result);
        }
        catch (error: unknown) {
            logError("Deleting records by ids failed:" + error);
            return handleError(error);
        }
    })


    ipcMain.handle(IpcType.ALL_RECORDS_DESC, async (event) => {
        logInfo("will fetch all records");
        try {
            const result = await fetchAllRecords();
            logInfo("fetch all records success");
            return handleResult(result);
        }
        catch (error: unknown) {
            logError("Fetching all records failed:" + error);
            return handleError(error);
        }
    })

    ipcMain.handle(IpcType.SAVE_CUSTOM_CATEGORY, async (event, newCategory) => {
        logInfo("will save custom category");
        try {
            const result = await saveCustomCategory(newCategory);
            logInfo("save custom category success");
            return handleResult(result);
        }
        catch (error: unknown) {
            logError("Saving custom category failed:" + error);
            return handleError(error);
        }
    })

    ipcMain.handle(IpcType.FETCH_CUSTOM_CATEGORY, async (event) => {
        logInfo("will read custom category");
        try {
            const result = await readCustomCategory();
            logInfo("read custom category success");
            return handleResult(result);
        }
        catch (error: unknown) {
            logError("Reading custom category failed:" + error);
            return handleError(error);
        }
    })

    ipcMain.handle(IpcType.FETCH_PAYROLL_DATA, async () => {
        try {
            return handleResult(await fetchPayrollData());
        } catch (error: unknown) {
            logError("Fetching payroll data failed:" + error);
            return handleError(error);
        }
    })

    ipcMain.handle(IpcType.FETCH_BUDGET_SETTINGS, async () => {
        try {
            return handleResult(await fetchBudgetSettings());
        } catch (error: unknown) {
            logError("Fetching budget settings failed:" + error);
            return handleError(error);
        }
    })

    ipcMain.handle(IpcType.SAVE_BUDGET_SETTINGS, async (event, settings) => {
        try {
            const parsed = typeof settings === "string" ? JSON.parse(settings) : settings;
            return handleResult(await saveBudgetSettings(parsed));
        } catch (error: unknown) {
            logError("Saving budget settings failed:" + error);
            return handleError(error);
        }
    })

    ipcMain.handle(IpcType.FETCH_PAYROLL_SETTINGS, async () => {
        try {
            return handleResult(await fetchPayrollSettings());
        } catch (error: unknown) {
            logError("Fetching payroll settings failed:" + error);
            return handleError(error);
        }
    })

    ipcMain.handle(IpcType.SAVE_PAYROLL_SETTINGS, async (event, settings) => {
        try {
            const parsed = typeof settings === "string" ? JSON.parse(settings) : settings;
            return handleResult(await savePayrollSettings(parsed));
        } catch (error: unknown) {
            logError("Saving payroll settings failed:" + error);
            return handleError(error);
        }
    })

    ipcMain.handle(IpcType.FETCH_OVERVIEW_SETTINGS, async () => {
        try {
            return handleResult(await fetchOverviewSettings());
        } catch (error: unknown) {
            logError("Fetching overview settings failed:" + error);
            return handleError(error);
        }
    })

    ipcMain.handle(IpcType.SAVE_OVERVIEW_SETTINGS, async (event, settings) => {
        try {
            const parsed = typeof settings === "string" ? JSON.parse(settings) : settings;
            return handleResult(await saveOverviewSettings(parsed));
        } catch (error: unknown) {
            logError("Saving overview settings failed:" + error);
            return handleError(error);
        }
    })

    ipcMain.handle(IpcType.CREATE_SALARY, async (event, salary) => {
        try {
            const parsed = JSON.parse(salary) as SalaryRecord;
            const id = await createSalary(parsed);
            await recalculateSalaryYear(new Date(dayStart(parsed.date)).getFullYear());
            return handleResult(id);
        } catch (error: unknown) {
            logError("Creating salary failed:" + error);
            return handleError(error);
        }
    })

    ipcMain.handle(IpcType.UPDATE_SALARY, async (event, salary) => {
        try {
            const parsed = JSON.parse(salary) as SalaryRecord;
            const previous = await dbGet(
                "SELECT date FROM salary_record WHERE id = ?",
                [parsed.id]
            ) as { date: number } | undefined;
            const id = await updateSalary(parsed);
            const newYear = new Date(dayStart(parsed.date)).getFullYear();
            const years = new Set<number>([newYear]);
            if (previous && previous.date) {
                years.add(new Date(Number(previous.date)).getFullYear());
            }
            for (const year of years) {
                await recalculateSalaryYear(year);
            }
            return handleResult(id);
        } catch (error: unknown) {
            logError("Updating salary failed:" + error);
            return handleError(error);
        }
    })

    ipcMain.handle(IpcType.DELETE_SALARY, async (event, id) => {
        try {
            const previous = await dbGet(
                "SELECT date FROM salary_record WHERE id = ?",
                [Number(id)]
            ) as { date: number } | undefined;
            await deleteSalary(Number(id));
            if (previous && previous.date) {
                await recalculateSalaryYear(new Date(Number(previous.date)).getFullYear());
            }
            return handleResult(Number(id));
        } catch (error: unknown) {
            logError("Deleting salary failed:" + error);
            return handleError(error);
        }
    })

    ipcMain.handle(IpcType.CREATE_BONUS, async (event, bonus) => {
        try {
            return handleResult(await createBonus(JSON.parse(bonus) as AnnualBonus));
        } catch (error: unknown) {
            logError("Creating bonus failed:" + error);
            return handleError(error);
        }
    })

    ipcMain.handle(IpcType.UPDATE_BONUS, async (event, bonus) => {
        try {
            return handleResult(await updateBonus(JSON.parse(bonus) as AnnualBonus));
        } catch (error: unknown) {
            logError("Updating bonus failed:" + error);
            return handleError(error);
        }
    })

    ipcMain.handle(IpcType.DELETE_BONUS, async (event, id) => {
        try {
            return handleResult(await deleteBonus(Number(id)));
        } catch (error: unknown) {
            logError("Deleting bonus failed:" + error);
            return handleError(error);
        }
    })

    ipcMain.handle(IpcType.SAVE_BUDGETS, async (event, budgets) => {
        try {
            return handleResult(await saveBudgets(JSON.parse(budgets) as BudgetItem[]));
        } catch (error: unknown) {
            logError("Saving budgets failed:" + error);
            return handleError(error);
        }
    })

    ipcMain.handle(IpcType.FETCH_BUDGET_EXPENSE, async (event, start, end) => {
        try {
            return handleResult(await fetchBudgetExpense(Number(start), Number(end)));
        } catch (error: unknown) {
            logError("Fetching budget expense failed:" + error);
            return handleError(error);
        }
    })

    ipcMain.handle(IpcType.FETCH_DEPOSIT_DATA, async () => {
        try {
            return handleResult(await fetchDepositData());
        } catch (error: unknown) {
            logError("Fetching deposit data failed:" + error);
            return handleError(error);
        }
    })

    ipcMain.handle(IpcType.CREATE_BANK, async (event, bank) => {
        try {
            return handleResult(await createBank(JSON.parse(bank) as DepositBank));
        } catch (error: unknown) {
            logError("Creating bank failed:" + error);
            return handleError(error);
        }
    })

    ipcMain.handle(IpcType.UPDATE_BANK, async (event, bank) => {
        try {
            return handleResult(await updateBank(JSON.parse(bank) as DepositBank));
        } catch (error: unknown) {
            logError("Updating bank failed:" + error);
            return handleError(error);
        }
    })

    ipcMain.handle(IpcType.DELETE_BANK, async (event, id) => {
        try {
            return handleResult(await deleteBank(Number(id)));
        } catch (error: unknown) {
            logError("Deleting bank failed:" + error);
            return handleError(error);
        }
    })

    ipcMain.handle(IpcType.CREATE_DEPOSIT, async (event, deposit) => {
        try {
            return handleResult(await createDeposit(JSON.parse(deposit) as DepositRecord));
        } catch (error: unknown) {
            logError("Creating deposit failed:" + error);
            return handleError(error);
        }
    })

    ipcMain.handle(IpcType.UPDATE_DEPOSIT, async (event, deposit) => {
        try {
            return handleResult(await updateDeposit(JSON.parse(deposit) as DepositRecord));
        } catch (error: unknown) {
            logError("Updating deposit failed:" + error);
            return handleError(error);
        }
    })

    ipcMain.handle(IpcType.DELETE_DEPOSIT, async (event, id) => {
        try {
            return handleResult(await deleteDeposit(Number(id)));
        } catch (error: unknown) {
            logError("Deleting deposit failed:" + error);
            return handleError(error);
        }
    })

    ipcMain.handle(IpcType.REORDER_DEPOSITS, async (event, ids) => {
        try {
            return handleResult(await reorderDeposits(JSON.parse(ids) as number[]));
        } catch (error: unknown) {
            logError("Reordering deposits failed:" + error);
            return handleError(error);
        }
    })

    ipcMain.handle(IpcType.IMPORT_PAYROLL, async (event, payload) => {
        try {
            return handleResult(await importPayroll(JSON.parse(payload)));
        } catch (error: unknown) {
            logError("Importing payroll failed:" + error);
            return handleError(error);
        }
    })

    ipcMain.handle(IpcType.CLEAR_ALL_DATA, async () => {
        try {
            await clearAllLocalData();
            return handleResult({ cleared: true });
        } catch (error: unknown) {
            logError("Clearing all local data failed:" + error);
            return handleError(error);
        }
    })
}

// 年度分析支持按收入/支出切换，这里统一收敛入参
function normalizeRecordType(recordType: unknown): "支出" | "收入" {
    return recordType === "收入" ? "收入" : "支出";
}

async function fetchTotalAmountByFilter(filter: string) {
    const { types, categorys, startTime, endTime, keyword } = JSON.parse(filter);
    const keywordText = String(keyword || "").trim();
    const hasKeyword = keywordText.length > 0;
    let sql = ` SELECT
                SUM(CASE WHEN type = '收入' THEN amount ELSE 0 END) AS income,
                SUM(CASE WHEN type = '支出' THEN amount ELSE 0 END) AS outcome FROM record WHERE isDeleted = 0`;
    let params: any[] = [];

    if (types && types.length > 0) {
        sql += ` AND type IN (${types.map(() => '?').join(',')})`;
        params = params.concat(types);
    }
    if (categorys && categorys.length > 0) {
        sql += ` AND subCategory IN (${categorys.map(() => '?').join(',')})`;
        params = params.concat(categorys);
    }
    if (!hasKeyword && startTime) {
        sql += " AND date >= ?";
        params.push(new Date(startTime).getTime());
    }
    if (!hasKeyword && endTime) {
        sql += " AND date <= ?";
        params.push(new Date(endTime).getTime());
    }
    if (hasKeyword) {
        const keywordPattern = `%${keywordText}%`;
        sql += " AND (remark LIKE ? OR type LIKE ? OR subCategory LIKE ? OR amount LIKE ?)";
        params.push(keywordPattern, keywordPattern, keywordPattern, keywordPattern);
    }

    logInfo("fetch total amount by filter sql:" + sql);

    const recordTotal = await new Promise<{ income: number; outcome: number }>((resolve, reject) => {
        db.get(sql, params, (err, row: any) => {
            if (err) {
                reject(new Error(ErrorType.DATA_BASE_ERROR));
            } else {
                resolve({ income: row.income || 0, outcome: row.outcome || 0 });
            }
        });
    });

    // 工资/年终奖的实际到手计入总览收入；按类别或关键字筛选时不做叠加。
    const includePayroll = (!types || types.length === 0 || types.includes("收入"))
        && (!categorys || categorys.length === 0)
        && !hasKeyword
        && await includePayrollInOverview();
    if (includePayroll) {
        const payrollIncome = await fetchPayrollIncomeInRange(
            startTime ? new Date(startTime).getTime() : undefined,
            endTime ? new Date(endTime).getTime() : undefined
        );
        recordTotal.income += payrollIncome;
    }
    return recordTotal;
}

async function fetchPayrollIncomeInRange(startTime?: number, endTime?: number): Promise<number> {
    const start = startTime === undefined ? 0 : startTime;
    const end = endTime === undefined ? Number.MAX_SAFE_INTEGER : endTime;
    const row = await dbGet(
        `SELECT
            (SELECT IFNULL(SUM(netPay), 0) FROM salary_record WHERE isDeleted = 0 AND date >= ? AND date <= ?) +
            (SELECT IFNULL(SUM(netPay), 0) FROM annual_bonus WHERE isDeleted = 0 AND date >= ? AND date <= ?) AS total`,
        [start, end, start, end]
    ) as { total: number };
    return Number((row as { total: number }).total) || 0;
}

/** 判断待确认账单是否已存在于正式账单：本地自然日 + 金额 + 收支 + 大类 + 子类 */
export async function findDuplicateRecordForPending(input: {
    date: string;
    amount: number;
    typeRaw: "expense" | "income";
    category: string;
    subCategory: string;
}): Promise<number | null> {
    const dateObj = new Date(input.date);
    if (isNaN(dateObj.getTime())) {
        return null;
    }
    dateObj.setHours(0, 0, 0, 0);
    const type = input.typeRaw === "income" ? "收入" : "支出";
    const amount = Number(input.amount);
    if (!amount || !input.category || !input.subCategory) {
        return null;
    }
    const row = await dbGet(
        `SELECT id FROM record
         WHERE isDeleted = 0
           AND date = ?
           AND ABS(amount - ?) < 0.005
           AND type = ?
           AND category = ?
           AND subCategory = ?
         ORDER BY id DESC
         LIMIT 1`,
        [dateObj.getTime(), amount, type, input.category, input.subCategory]
    ) as { id: number } | undefined;
    return row ? Number(row.id) : null;
}

export async function createRecord(record: Record): Promise<number> {
    const { date, type, subCategory, category, amount, remark } = record;
    const dateObj = new Date(date);
    dateObj.setHours(0, 0, 0, 0);
    if (!dateObj) {
        throw new Error(ErrorType.DATE_NOT_EMPTY);
    }
    if (!type) {
        throw new Error(ErrorType.TYPE_NOT_EMPTY);
    }
    if (!subCategory) {
        throw new Error(ErrorType.SUB_CATEGORY_NOT_EMPTY);
    }
    if (!category) {
        throw new Error(ErrorType.CATEGORY_NOT_EMPTY);
    }
    if (!amount) {
        throw new Error(ErrorType.AMOUNT_NOT_EMPTY);
    }
    const timestamp = dateObj.getTime();
    const row = await new Promise((resolve, reject) => {
        db.run(
            "INSERT INTO record (date, type, subCategory, category, amount, remark, countInBudget) VALUES (?, ?, ?, ?, ?, ?, ?)",
            [timestamp, type, subCategory, category, amount, remark, record.countInBudget === 0 ? 0 : 1],
            function (err) {
                if (err) {
                    reject(new Error(ErrorType.DATA_BASE_ERROR));
                } else {
                    resolve(this.lastID);
                }
            }
        );
    }) as number;
    return row;
}

async function fetchRecordsByFilter(filter: string): Promise<Record[]> {
    const { types, categorys, startTime, endTime, keyword } = JSON.parse(filter);
    const keywordText = String(keyword || "").trim();
    const hasKeyword = keywordText.length > 0;
    let sql = "SELECT * FROM record WHERE isDeleted = 0";
    let params: any[] = [];

    if (types && types.length > 0) {
        sql += ` AND type IN (${types.map(() => '?').join(',')})`;
        params = params.concat(types);
    }
    if (categorys && categorys.length > 0) {
        sql += ` AND subCategory IN (${categorys.map(() => '?').join(',')})`;
        params = params.concat(categorys);
    }
    if (!hasKeyword && startTime) {
        sql += " AND date >= ?";
        params.push(new Date(startTime).getTime());
    }
    if (!hasKeyword && endTime) {
        sql += " AND date <= ?";
        params.push(new Date(endTime).getTime());
    }
    if (hasKeyword) {
        const keywordPattern = `%${keywordText}%`;
        sql += " AND (remark LIKE ? OR type LIKE ? OR subCategory LIKE ? OR amount LIKE ?)";
        params.push(keywordPattern, keywordPattern, keywordPattern, keywordPattern);
    }

    logInfo("fetch records by filter sql:" + sql);

    return new Promise((resolve, reject) => {
        db.all(sql, params, (err, rows) => {
            if (err) {
                reject(new Error(ErrorType.DATA_BASE_ERROR));
            } else {
                resolve(rows as Record[]);
            }
        });
    });
}

async function fetchTotalAmount(): Promise<{ income: number; outcome: number }> {
    const total = await new Promise<{ income: number; outcome: number }>((resolve, reject) => {
        const sql = `
            SELECT
                SUM(CASE WHEN type = '收入' THEN amount ELSE 0 END) AS income,
                SUM(CASE WHEN type = '支出' THEN amount ELSE 0 END) AS outcome
            FROM record
            WHERE isDeleted = 0
        `;
        db.get(sql, (err, row: any) => {
            if (err) {
                reject(new Error(ErrorType.DATA_BASE_ERROR));
            } else {
                resolve({ income: row.income || 0, outcome: row.outcome || 0 });
            }
        });
    });
    if (await includePayrollInOverview()) {
        total.income += await fetchPayrollIncomeInRange();
    }
    return total;
}

async function updateRecord(record: Record, addSyncId: Boolean): Promise<number> {
    const { id, date, type, subCategory, category, amount, remark } = record;
    if (!id) {
        logError("Record id is empty");
        throw new Error(ErrorType.RECORD_NOT_EXIST);
    }
    const dateObj = new Date(date);
    if (!dateObj) {
        logError("Record date is empty");
        throw new Error(ErrorType.DATE_NOT_EMPTY);
    }
    if (!type) {
        logError("Record type is empty");
        throw new Error(ErrorType.TYPE_NOT_EMPTY);
    }
    if (!subCategory) {
        logError("Record subCategory is empty");
        throw new Error(ErrorType.SUB_CATEGORY_NOT_EMPTY);
    }
    if (!category) {
        logError("Record category is empty");
        throw new Error(ErrorType.CATEGORY_NOT_EMPTY);
    }
    if (!amount) {
        logError("Record amount is empty");
        throw new Error(ErrorType.AMOUNT_NOT_EMPTY);
    }

    const timestamp = dateObj.getTime();

    logInfo("update record, record id:" + id);

    const newSyncId = addSyncId ? record.syncId + 1 : record.syncId;

    const row = await new Promise((resolve, reject) => {
        db.run(
            "UPDATE record SET date = ?, type = ?, subCategory = ?, category = ?, amount = ?, remark = ?, isDeleted = ?, syncId = ?, countInBudget = ? WHERE id = ? and isDeleted = 0",
            [timestamp, type, subCategory, category, amount, remark, record.isDeleted, newSyncId, record.countInBudget === 0 ? 0 : 1, id],
            function (err) {
                if (err) {
                    reject(new Error(ErrorType.DATA_BASE_ERROR));
                } else {
                    resolve(id as number);
                }
            }
        );
    }) as number;
    return row;
}

// 收入分析里把薪酬（工资/年终奖的到手金额）作为一类单独展示，
// 否则只统计 record 表时，只有工资收入的用户切到「收入」会是一片空白。
const PAYROLL_CATEGORY = "薪酬";

async function payrollIncomeTotal(year: number): Promise<number> {
    const start = new Date(year, 0, 1).getTime();
    const end = new Date(year, 11, 31, 23, 59, 59, 999).getTime();
    const row = await dbGet(
        `SELECT ROUND(
            IFNULL((SELECT SUM(netPay) FROM salary_record WHERE isDeleted = 0 AND date >= ? AND date <= ?), 0) +
            IFNULL((SELECT SUM(netPay) FROM annual_bonus WHERE isDeleted = 0 AND date >= ? AND date <= ?), 0)
        , 2) AS total`,
        [start, end, start, end]
    ) as { total: number };
    return Number((row && row.total) || 0);
}

async function getPayrollYearlyCategory(year: number) {
    const start = new Date(year, 0, 1).getTime();
    const end = new Date(year, 11, 31, 23, 59, 59, 999).getTime();
    const salaries = await dbAll(
        "SELECT * FROM salary_record WHERE isDeleted = 0 AND date >= ? AND date <= ? ORDER BY date ASC",
        [start, end]
    ) as SalaryRecord[];
    const bonuses = await dbAll(
        "SELECT * FROM annual_bonus WHERE isDeleted = 0 AND date >= ? AND date <= ? ORDER BY date ASC",
        [start, end]
    ) as AnnualBonus[];

    type Bucket = { subCategory: string; total: number; records: Record[] };
    const months = Array.from({ length: 12 }, (_, index) => ({
        month: index + 1,
        total: 0,
        buckets: new Map<string, Bucket>(),
    }));

    const incomeRecord = (id: number, date: number, subCategory: string, amount: number): Record => ({
        id,
        amount,
        type: "收入",
        date: new Date(date),
        category: PAYROLL_CATEGORY,
        subCategory,
        remark: subCategory,
        isDeleted: false,
        syncId: 0,
        countInBudget: 1,
    });

    for (const salary of salaries) {
        const date = Number(salary.date);
        const month = new Date(date).getMonth();
        const amount = Number(salary.netPay) || 0;
        const bucket = months[month].buckets.get("工资") || { subCategory: "工资", total: 0, records: [] };
        bucket.total = Math.round((bucket.total + amount) * 100) / 100;
        bucket.records.push(incomeRecord(1000000 + salary.id, date, "工资", amount));
        months[month].buckets.set("工资", bucket);
        months[month].total = Math.round((months[month].total + amount) * 100) / 100;
    }

    for (const bonus of bonuses) {
        const date = Number(bonus.date);
        const month = new Date(date).getMonth();
        const amount = Number(bonus.netPay) || 0;
        const bucket = months[month].buckets.get("年终奖") || { subCategory: "年终奖", total: 0, records: [] };
        bucket.total = Math.round((bucket.total + amount) * 100) / 100;
        bucket.records.push(incomeRecord(2000000 + bonus.id, date, "年终奖", amount));
        months[month].buckets.set("年终奖", bucket);
        months[month].total = Math.round((months[month].total + amount) * 100) / 100;
    }

    const monthList = months.map((item) => ({
        month: item.month,
        total: item.total,
        subCategory: Array.from(item.buckets.values()).map((bucket) => ({
            ...bucket,
            records: bucket.records.sort((a, b) => Number(b.amount) - Number(a.amount)),
        })),
    }));

    return {
        year,
        category: PAYROLL_CATEGORY,
        total: monthList.reduce((sum, item) => sum + item.total, 0),
        months: monthList,
    };
}

async function yearlyData(years: number[], recordType: "支出" | "收入" = "支出") {
    try {
        const queries = years.map((year) => {
            return new Promise((resolve, reject) => {
                db.all(
                    "SELECT category, ROUND(SUM(amount), 2) as total FROM record where date >= ? and date <= ? and isDeleted = 0 AND type = ? group by category",
                    [
                        new Date(year, 0, 1).getTime(),
                        new Date(year, 11, 31, 23, 59, 59, 999).getTime(),
                        recordType,
                    ],
                    (err, rows) => {
                        if (err) {
                            reject(new Error(ErrorType.DATA_BASE_ERROR));
                        } else {
                            resolve({ year, items: rows });
                        }
                    }
                );
            });
        });

        const result = await Promise.all(queries) as { year: number; items: { category: string; total: number }[] }[];
        if (recordType === "收入" && await includePayrollInOverview()) {
            await Promise.all(result.map(async (item) => {
                const total = await payrollIncomeTotal(Number(item.year));
                if (total > 0) {
                    item.items.push({ category: PAYROLL_CATEGORY, total });
                }
            }));
        }
        return result;
    } catch (error) {
        throw new Error(ErrorType.DATA_BASE_ERROR); // 抛出具体的错误类型
    }

}

async function getTopCategoryByAmount() {
    try {
        const row = await new Promise((resolve, reject) => {
            db.all(
                "SELECT category as name, ROUND(SUM(amount), 2) as value FROM record where isDeleted = 0 and type = '支出' group by name order by value DESC",
                (err, row) => {
                    if (err) {
                        reject(new Error(ErrorType.DATA_BASE_ERROR));
                    } else {
                        resolve(row);
                    }
                }
            );
        });
        return row;
    } catch (error) {
        throw new Error(ErrorType.DATA_BASE_ERROR);
    }
}

async function getTopSubCategoryByAmount(category: string) {
    try {
        // Get total amount for the category
        const totalAmount = await dbGet(
            "SELECT ROUND(SUM(amount), 2) as total FROM record where category = ? and isDeleted = 0 AND type = '支出'",
            [category]
        ) as { total: number };

        // Get subcategories and their totals
        const subCategories = await dbAll(
            "SELECT subCategory, total FROM (SELECT subCategory, ROUND(SUM(amount), 2) as total FROM record WHERE category = ? AND isDeleted = 0 AND type = '支出' GROUP BY subCategory) AS groupedData ORDER BY CAST(total AS REAL) DESC",
            [category]
        ) as { subCategory: string; total: Number, records: Record[] }[]

        // For each subcategory, get the records
        for (const subCategory of subCategories) {
            const records = await dbAll(
                "SELECT * FROM record where category = ? and subCategory = ? and isDeleted = 0 AND type = '支出' order by amount DESC",
                [category, subCategory.subCategory]
            );
            subCategory.records = records as Record[];
        }

        return {
            category: category,
            total: totalAmount.total || 0,
            subCategory: subCategories,
        };
    } catch (error) {
        throw new Error(ErrorType.DATA_BASE_ERROR);
    }
}

// 获取某一年所有分类的支出信息
async function getYearlyTotalInfo(year: number, recordType: "支出" | "收入" = "支出") {
    // 获取某一年所有分类的收入/支出信息
    const start = new Date(year, 0, 1).getTime();
    const end = new Date(year, 11, 31, 23, 59, 59, 999).getTime();
    const sql = `
        SELECT category, ROUND(SUM(amount), 2) as total 
        FROM record 
        WHERE date >= ? AND date <= ? AND isDeleted = 0 AND type = ? 
        GROUP BY category
    `;
    const rows = await dbAll(sql, [start, end, recordType]) as { category: string; total: number }[];
    if (recordType === "收入" && await includePayrollInOverview()) {
        const payrollTotal = await payrollIncomeTotal(year);
        if (payrollTotal > 0) {
            rows.push({ category: PAYROLL_CATEGORY, total: payrollTotal });
        }
    }
    return rows;
}

async function getTopSubCategoryByYear(year: number, category: string, recordType: "支出" | "收入" = "支出") {
    if (recordType === "收入" && category === PAYROLL_CATEGORY) {
        return await getPayrollYearlyCategory(year);
    }

    // 封装数据库查询函数
    async function queryDb(sql: string, params: any[]) {
        return dbAll(sql, params);
    }

    // 获取月份数据
    async function getMonthData(month: number) {
        const start = new Date(year, month, 1).getTime();
        const end = new Date(year, month + 1, 0, 23, 59, 59, 999).getTime();

        const totalAmount = await dbGet(
            "SELECT ROUND(SUM(amount), 2) as total FROM record WHERE category = ? AND date >= ? AND date <= ? AND isDeleted = 0 AND type = ?",
            [category, start, end, recordType]
        ) as { total: number };

        const subCategories = await queryDb(
            "SELECT subCategory, ROUND(SUM(amount), 2) as total FROM record WHERE category = ? AND date >= ? AND date <= ? AND isDeleted = 0 AND type = ? GROUP BY subCategory ORDER BY total DESC",
            [category, start, end, recordType]
        ) as { subCategory: string; total: Number }[]

        const subCategoryDetails = await Promise.all(
            subCategories.map((subCategory) =>
                queryDb(
                    "SELECT * FROM record WHERE category = ? AND subCategory = ? AND date >= ? AND date <= ? AND isDeleted = 0 AND type = ? ORDER BY amount DESC",
                    [category, subCategory.subCategory, start, end, recordType]
                ).then((records) => ({ ...subCategory, records }))
            )
        );

        return {
            month: month + 1,
            total: totalAmount.total || 0,
            subCategory: subCategoryDetails,
        };
    }

    const monthList = await Promise.all(
        Array.from({ length: 12 }, (_, i) => getMonthData(i))
    );

    const yearStart = new Date(year, 0, 1).getTime();
    const yearEnd = new Date(year, 11, 31, 23, 59, 59, 999).getTime();
    const totalAmount = await dbGet(
        "SELECT ROUND(SUM(amount), 2) as total FROM record WHERE category = ? AND date >= ? AND date <= ? AND isDeleted = 0 AND type = ?",
        [category, yearStart, yearEnd, recordType]
    ) as { total: number };

    return {
        year,
        category,
        total: totalAmount.total || 0,
        months: monthList,
    };
}

async function getTimeLineByYears() {
    try {
        const minMaxYear = await dbGet(
            "SELECT MIN(date) as min, MAX(date) as max FROM record WHERE isDeleted = 0 AND type = '支出'", []
        ) as { min: number; max: number }

        const minYear = new Date(minMaxYear.min).getFullYear();
        const maxYear = new Date(minMaxYear.max).getFullYear();

        const years = Array.from(
            { length: maxYear - minYear + 1 },
            (_, i) => minYear + i
        );

        const yearList = await Promise.all(
            years.map(async (year) => {
                const start = new Date(year, 0, 1).getTime();
                const end = new Date(year, 11, 31, 23, 59, 59, 999).getTime();

                const totalAmount = await dbGet(
                    "SELECT ROUND(SUM(amount), 2) as total FROM record WHERE date >= ? AND date <= ? AND isDeleted = 0 AND type = '支出'",
                    [start, end]
                ) as { total: number };

                const earliestRecord = await dbGet(
                    "SELECT * FROM record WHERE date >= ? AND date <= ? AND isDeleted = 0 AND type = '支出' ORDER BY date ASC LIMIT 1",
                    [start, end]
                );

                const latestRecord = await dbGet(
                    "SELECT * FROM record WHERE date >= ? AND date <= ? AND isDeleted = 0 AND type = '支出' ORDER BY date DESC LIMIT 1",
                    [start, end]
                );

                const largestAmountRecord = await dbGet(
                    "SELECT * FROM record WHERE date >= ? AND date <= ? AND isDeleted = 0 AND type = '支出' ORDER BY amount DESC LIMIT 1",
                    [start, end]
                );

                const totalRecords = await dbGet(
                    "SELECT COUNT(*) as total FROM record WHERE date >= ? AND date <= ? AND isDeleted = 0 AND type = '支出'",
                    [start, end]
                ) as { total: number };

                const incomeTotal = await dbGet(
                    "SELECT ROUND(SUM(amount), 2) as total FROM record WHERE date >= ? AND date <= ? AND isDeleted = 0 AND type = '收入'",
                    [start, end]
                ) as { total: number };

                const topExpenses = await dbAll(
                    "SELECT * FROM record WHERE date >= ? AND date <= ? AND isDeleted = 0 AND type = '支出' ORDER BY amount DESC, date DESC LIMIT 3",
                    [start, end]
                ) as Record[];

                const largestIncome = await dbGet(
                    "SELECT * FROM record WHERE date >= ? AND date <= ? AND isDeleted = 0 AND type = '收入' ORDER BY amount DESC, date DESC LIMIT 1",
                    [start, end]
                ) as Record | undefined;

                return {
                    year,
                    total: totalAmount.total,
                    earliestRecord,
                    latestRecord,
                    largestAmountRecord,
                    topExpenses,
                    largestIncome: largestIncome || null,
                    totalRecords: totalRecords.total,
                    incomeTotal: incomeTotal.total || 0,
                };
            })
        );
        return yearList;
    } catch (error) {
        throw new Error(ErrorType.DATA_BASE_ERROR)
    }
}

async function batchInsertRecords(records: Record[]) {
    if (!records || records.length === 0) {
        throw new Error(ErrorType.RECORD_NOT_EXIST);
    }
    const sql =
        "INSERT INTO record(amount, type, category, subCategory, remark, date, countInBudget) VALUES (?, ?, ?, ?, ?, ?, ?)";
    const inserted: Record[] = [];
    await new Promise<void>((resolve, reject) => {
        db.run("BEGIN IMMEDIATE", (error: Error | null) => (error ? reject(new Error(ErrorType.DATA_BASE_ERROR)) : resolve()));
    });
    try {
        for (const record of records) {
            const id = await new Promise<number>((resolve, reject) => {
                db.run(
                    sql,
                    [
                        record.amount,
                        record.type,
                        record.category,
                        record.subCategory,
                        record.remark,
                        getDaliyStart(record.date),
                        Number(record.countInBudget) === 0 ? 0 : 1,
                    ],
                    function (err) {
                        if (err) {
                            reject(new Error(ErrorType.DATA_BASE_ERROR));
                        } else {
                            resolve(this.lastID);
                        }
                    }
                );
            });
            inserted.push({ ...record, id });
        }
        await new Promise<void>((resolve, reject) => {
            db.run("COMMIT", (error: Error | null) => (error ? reject(new Error(ErrorType.DATA_BASE_ERROR)) : resolve()));
        });
        return inserted;
    } catch (error) {
        await new Promise<void>((resolve) => {
            db.run("ROLLBACK", () => resolve());
        });
        throw error;
    }
}

async function batchDeleteRecords(ids: number[]) {
    if (!ids || ids.length === 0) {
        throw new Error(ErrorType.RECORD_NOT_EXIST);
    }
    const chunkSize = 500;
    for (let index = 0; index < ids.length; index += chunkSize) {
        const chunk = ids.slice(index, index + chunkSize);
        const placeholders = chunk.map(() => "?").join(",");
        await new Promise<void>((resolve, reject) => {
            db.run(
                `UPDATE record SET isDeleted = 1, syncId = COALESCE(syncId, 0) + 1 WHERE id IN (${placeholders})`,
                chunk,
                (err) => (err ? reject(new Error(ErrorType.DATA_BASE_ERROR)) : resolve())
            );
        });
    }
    return ids;
}

async function fetchAllRecords(): Promise<Record[]> {
    return new Promise((resolve, reject) => {
        db.all("SELECT * FROM record WHERE isDeleted = 0 order by date desc", (err, rows) => {
            if (err) {
                reject(err);
            } else {
                resolve(rows as Record[]);
            }
        });
    });
}

export async function getRecordsCount(): Promise<Number> {
    return new Promise((resolve, reject) => {
        db.get("SELECT COUNT(*) as total FROM record", (err, row: any) => {
            if (err) {
                reject(err);
            } else {
                resolve(row.total as number);
            }
        });
    })
}

export async function insertRecordsIfNeeded(records: Record[]): Promise<void> {
    return new Promise((resolve, reject) => {
        const sql = "SELECT * FROM record WHERE date = ? AND type = ? AND category = ? AND subCategory = ? AND amount = ? AND remark = ?";
        const stmt = db.prepare(sql);
        let insert = 0
        let skip = 0
        let update = 0
        records.forEach((record) => {
            const dateObj = new Date(record.date);
            dateObj.setHours(0, 0, 0, 0);
            const timestamp = dateObj.getTime();
            stmt.get([timestamp, record.type, record.category, record.subCategory, record.amount, record.remark], (err, row: any) => {
                if (err) {
                    reject(err);
                } else {
                    if (!row) {
                        createRecord(record);
                        console.log("Record sync - Record not exists, create it, record id:" + record.id);
                        insert += 1
                    } else if (row.syncId < record.syncId) {
                        record.id = row.id;
                        updateRecord(record, false);
                        console.log("Record sync - Record exists, update it, record id:" + record.id);
                        update += 1
                    } else {
                        console.log("Record sync - Record already exists, ignore it, record id:" + row.id);
                        skip += 1
                    }
                }
            });
        });
        console.log("Record sync - Insert:" + insert + ", Update:" + update + ", Skip:" + skip);
        resolve();
    });
}

export async function getRecordsByLimit(limit: Number, offset: Number): Promise<Record[]> {
    return new Promise((resolve, reject) => {
        db.all("SELECT * FROM record order by date desc limit ? offset ?", [limit, offset], (err, rows) => {
            if (err) {
                reject(err);
            } else {
                resolve(rows as Record[]);
            }
        });
    });
}

async function saveCustomCategory(newCategory: string): Promise<string> {
    logInfo("save custom category to:" + customCategoryPath);
    try {
        await fs.writeFile(customCategoryPath, newCategory);
        return newCategory;
    } catch (err: any) {
        throw new Error(ErrorType.FILE_WIRTE_FAIL);
    }
}

async function readCustomCategory(): Promise<string> {
    logInfo("read custom category from:" + customCategoryPath);
    try {
        const data = await fs.readFile(customCategoryPath, 'utf8');
        return data;
    } catch (err: any) {
        if (err.code === 'ENOENT') {
            logInfo("File does not exist:" + customCategoryPath);
            return ""
        } else {
            logError("Read custom category failed:" + err);
            throw new Error(ErrorType.FILE_READ_FAIL); // 抛出异常供调用者处理
        }
    }
}

// ---------- 存款 ----------

export async function fetchDepositData(): Promise<DepositData> {
    const banks = await dbAll(
        "SELECT * FROM deposit_bank WHERE isDeleted = 0 AND TRIM(name) <> '' ORDER BY id ASC",
        []
    ) as DepositBank[];
    const deposits = await dbAll(
        "SELECT * FROM deposit_record WHERE isDeleted = 0 ORDER BY sortOrder ASC, startDate ASC, id ASC",
        []
    ) as DepositRecord[];
    return { banks, deposits };
}

export async function createBank(bank: DepositBank): Promise<number> {
    const name = String(bank.name || "").trim();
    if (!name) {
        throw new Error("银行名称不能为空");
    }
    const row = await new Promise<number>((resolve, reject) => {
        db.run(
            "INSERT INTO deposit_bank (name, icon, colorHex, sortOrder) VALUES (?, ?, ?, ?)",
            [
                name,
                String(bank.icon || ""),
                String(bank.colorHex || ""),
                bank.sortOrder === undefined ? 0 : Number(bank.sortOrder) || 0,
            ],
            function (err) {
                if (err) {
                    reject(new Error(ErrorType.DATA_BASE_ERROR));
                } else {
                    resolve(this.lastID);
                }
            }
        );
    });
    return row;
}

export async function updateBank(bank: DepositBank): Promise<number> {
    if (!bank.id) {
        throw new Error(ErrorType.RECORD_NOT_EXIST);
    }
    const name = String(bank.name || "").trim();
    if (!name) {
        throw new Error("银行名称不能为空");
    }
    await new Promise<void>((resolve, reject) => {
        db.run(
            "UPDATE deposit_bank SET name = ?, icon = ?, colorHex = COALESCE(?, colorHex), sortOrder = COALESCE(?, sortOrder), syncId = syncId + 1 WHERE id = ? AND isDeleted = 0",
            [
                name,
                String(bank.icon || ""),
                bank.colorHex === undefined ? null : String(bank.colorHex || ""),
                bank.sortOrder === undefined ? null : Number(bank.sortOrder) || 0,
                bank.id,
            ],
            (err) => (err ? reject(new Error(ErrorType.DATA_BASE_ERROR)) : resolve())
        );
    });
    return bank.id;
}

async function deleteBank(id: number): Promise<number> {
    const used = await dbGet(
        "SELECT COUNT(*) AS total FROM deposit_record WHERE bankKey = ? AND isDeleted = 0",
        [`c:${id}`]
    ) as { total: number };
    if (Number((used as { total: number }).total) > 0) {
        throw new Error("该银行还有存款记录，请先删除存款");
    }
    await new Promise<void>((resolve, reject) => {
        db.run(
            "UPDATE deposit_bank SET isDeleted = 1, syncId = syncId + 1 WHERE id = ?",
            [id],
            (err) => (err ? reject(new Error(ErrorType.DATA_BASE_ERROR)) : resolve())
        );
    });
    return id;
}

async function createDeposit(deposit: DepositRecord): Promise<number> {
    if (!deposit.bankKey) {
        throw new Error("请选择银行");
    }
    if (!deposit.startDate) {
        throw new Error(ErrorType.DATE_NOT_EMPTY);
    }
    const maxOrder = await dbGet(
        "SELECT IFNULL(MAX(sortOrder), 0) AS maxOrder FROM deposit_record WHERE isDeleted = 0",
        []
    ) as { maxOrder: number };
    const hasCustomOrder = Number((maxOrder as { maxOrder: number }).maxOrder) > 0;
    const sortOrder = hasCustomOrder
        ? Number((maxOrder as { maxOrder: number }).maxOrder) + 1
        : 0;
    const row = await new Promise<number>((resolve, reject) => {
        db.run(
            `INSERT INTO deposit_record (bankId, bankKey, startDate, amount, years, rate, interest, sortOrder)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
            [
                0,
                deposit.bankKey,
                dayStart(deposit.startDate),
                round2(deposit.amount),
                Number(deposit.years) || 0,
                round2(deposit.rate),
                round2(deposit.interest),
                sortOrder,
            ],
            function (err) {
                if (err) {
                    reject(new Error(ErrorType.DATA_BASE_ERROR));
                } else {
                    resolve(this.lastID);
                }
            }
        );
    });
    return row;
}

async function updateDeposit(deposit: DepositRecord): Promise<number> {
    if (!deposit.id) {
        throw new Error(ErrorType.RECORD_NOT_EXIST);
    }
    await new Promise<void>((resolve, reject) => {
        db.run(
            `UPDATE deposit_record SET bankId = 0, bankKey = ?, startDate = ?, amount = ?, years = ?, rate = ?, interest = ?,
             syncId = syncId + 1 WHERE id = ? AND isDeleted = 0`,
            [
                deposit.bankKey,
                dayStart(deposit.startDate),
                round2(deposit.amount),
                Number(deposit.years) || 0,
                round2(deposit.rate),
                round2(deposit.interest),
                deposit.id,
            ],
            (err) => (err ? reject(new Error(ErrorType.DATA_BASE_ERROR)) : resolve())
        );
    });
    return deposit.id;
}

async function deleteDeposit(id: number): Promise<number> {
    await new Promise<void>((resolve, reject) => {
        db.run(
            "UPDATE deposit_record SET isDeleted = 1, syncId = syncId + 1 WHERE id = ?",
            [id],
            (err) => (err ? reject(new Error(ErrorType.DATA_BASE_ERROR)) : resolve())
        );
    });
    return id;
}

async function reorderDeposits(ids: number[]): Promise<number[]> {
    for (let index = 0; index < ids.length; index += 1) {
        const id = Number(ids[index]);
        if (!id) {
            continue;
        }
        await new Promise<void>((resolve, reject) => {
            db.run(
                "UPDATE deposit_record SET sortOrder = ?, syncId = syncId + 1 WHERE id = ? AND isDeleted = 0",
                [index + 1, id],
                (err) => (err ? reject(new Error(ErrorType.DATA_BASE_ERROR)) : resolve())
            );
        });
    }
    return ids;
}

// ---------- 薪酬 ----------

function round2(value: number): number {
    return Math.round((Number(value) || 0) * 100) / 100;
}

function dayStart(timestamp: number | string | Date): number {
    let value: number;
    if (timestamp instanceof Date) {
        value = timestamp.getTime();
    } else if (typeof timestamp === "number") {
        value = timestamp;
    } else {
        // 日期选择器在 IPC 序列化后可能变成 ISO 字符串
        value = new Date(timestamp).getTime();
    }
    const date = new Date(value);
    date.setHours(0, 0, 0, 0);
    return date.getTime();
}

export async function fetchPayrollData(): Promise<PayrollData> {
    const salaries = await dbAll(
        "SELECT * FROM salary_record WHERE isDeleted = 0 ORDER BY date DESC, id DESC",
        []
    ) as SalaryRecord[];
    const bonuses = await dbAll(
        "SELECT * FROM annual_bonus WHERE isDeleted = 0 ORDER BY date DESC, id DESC",
        []
    ) as AnnualBonus[];
    const budgets = await dbAll(
        "SELECT * FROM budget_item WHERE isDeleted = 0 ORDER BY id ASC",
        []
    ) as BudgetItem[];
    return { salaries, bonuses, budgets };
}

async function recalculateSalaryYear(year: number): Promise<void> {
    const payrollSettings = await fetchPayrollSettings();
    const start = new Date(year, 0, 1).getTime();
    const end = new Date(year, 11, 31, 23, 59, 59, 999).getTime();
    const rows = await dbAll(
        "SELECT * FROM salary_record WHERE isDeleted = 0 AND date >= ? AND date <= ? ORDER BY date ASC, id ASC",
        [start, end]
    ) as SalaryRecord[];

    const prior: SalaryRecord[] = [];
    for (const row of rows) {
        // 手动微调过的记录保持原值，但仍作为后续月份已缴税额的基数
        if (Number(row.taxManual) === 1) {
            prior.push(row);
            continue;
        }
        const result = calcSalaryTax(row, prior, payrollSettings.salaryTaxMonthMode);
        if (round2(row.tax) !== result.tax || round2(row.taxRate) !== result.taxRate || round2(row.netPay) !== result.netPay) {
            row.tax = result.tax;
            row.taxRate = result.taxRate;
            row.netPay = result.netPay;
            await new Promise<void>((resolve, reject) => {
                db.run(
                    "UPDATE salary_record SET tax = ?, taxRate = ?, netPay = ?, syncId = syncId + 1 WHERE id = ?",
                    [result.tax, result.taxRate, result.netPay, row.id],
                    (err) => (err ? reject(new Error(ErrorType.DATA_BASE_ERROR)) : resolve())
                );
            });
        }
        prior.push(row);
    }
}

async function createSalary(salary: SalaryRecord): Promise<number> {
    const row = await new Promise<number>((resolve, reject) => {
        db.run(
            `INSERT INTO salary_record
             (date, baseSalary, overtimePay, oneTimeBonus, socialInsurance, tax, taxRate, netPay, taxManual, syncUuid)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
                dayStart(salary.date),
                round2(salary.baseSalary),
                round2(salary.overtimePay),
                round2(salary.oneTimeBonus),
                round2(salary.socialInsurance),
                round2(salary.tax),
                round2(salary.taxRate),
                round2(salary.netPay),
                Number(salary.taxManual) === 1 ? 1 : 0,
                salary.syncUuid || null,
            ],
            function (err) {
                if (err) {
                    logError("insert salary failed: " + err.message + ", date=" + salary.date);
                    reject(new Error(ErrorType.DATA_BASE_ERROR));
                } else {
                    resolve(this.lastID);
                }
            }
        );
    });
    return row;
}

async function updateSalary(salary: SalaryRecord): Promise<number> {
    if (!salary.id) {
        throw new Error(ErrorType.RECORD_NOT_EXIST);
    }
    await new Promise<void>((resolve, reject) => {
        db.run(
            `UPDATE salary_record SET date = ?, baseSalary = ?, overtimePay = ?, oneTimeBonus = ?,
             socialInsurance = ?, tax = ?, taxRate = ?, netPay = ?, taxManual = ?, syncId = syncId + 1
             WHERE id = ? AND isDeleted = 0`,
            [
                dayStart(salary.date),
                round2(salary.baseSalary),
                round2(salary.overtimePay),
                round2(salary.oneTimeBonus),
                round2(salary.socialInsurance),
                round2(salary.tax),
                round2(salary.taxRate),
                round2(salary.netPay),
                Number(salary.taxManual) === 1 ? 1 : 0,
                salary.id,
            ],
            (err) => (err ? reject(new Error(ErrorType.DATA_BASE_ERROR)) : resolve())
        );
    });
    return salary.id;
}

async function deleteSalary(id: number): Promise<number> {
    await new Promise<void>((resolve, reject) => {
        db.run(
            "UPDATE salary_record SET isDeleted = 1, syncId = syncId + 1 WHERE id = ?",
            [id],
            (err) => (err ? reject(new Error(ErrorType.DATA_BASE_ERROR)) : resolve())
        );
    });
    return id;
}

async function createBonus(bonus: AnnualBonus): Promise<number> {
    const row = await new Promise<number>((resolve, reject) => {
        db.run(
            `INSERT INTO annual_bonus (date, bonus, tax, taxRate, netPay, syncUuid)
             VALUES (?, ?, ?, ?, ?, ?)`,
            [
                dayStart(bonus.date),
                round2(bonus.bonus),
                round2(bonus.tax),
                round2(bonus.taxRate),
                round2(bonus.netPay),
                bonus.syncUuid || null,
            ],
            function (err) {
                if (err) {
                    reject(new Error(ErrorType.DATA_BASE_ERROR));
                } else {
                    resolve(this.lastID);
                }
            }
        );
    });
    return row;
}

async function updateBonus(bonus: AnnualBonus): Promise<number> {
    if (!bonus.id) {
        throw new Error(ErrorType.RECORD_NOT_EXIST);
    }
    await new Promise<void>((resolve, reject) => {
        db.run(
            `UPDATE annual_bonus SET date = ?, bonus = ?, tax = ?, taxRate = ?, netPay = ?,
             syncId = syncId + 1 WHERE id = ? AND isDeleted = 0`,
            [
                dayStart(bonus.date),
                round2(bonus.bonus),
                round2(bonus.tax),
                round2(bonus.taxRate),
                round2(bonus.netPay),
                bonus.id,
            ],
            (err) => (err ? reject(new Error(ErrorType.DATA_BASE_ERROR)) : resolve())
        );
    });
    return bonus.id;
}

async function deleteBonus(id: number): Promise<number> {
    await new Promise<void>((resolve, reject) => {
        db.run(
            "UPDATE annual_bonus SET isDeleted = 1, syncId = syncId + 1 WHERE id = ?",
            [id],
            (err) => (err ? reject(new Error(ErrorType.DATA_BASE_ERROR)) : resolve())
        );
    });
    return id;
}

async function saveBudgets(items: BudgetItem[]): Promise<BudgetItem[]> {
    const existing = await dbAll(
        "SELECT id FROM budget_item WHERE isDeleted = 0",
        []
    ) as { id: number }[];
    const keepIds = items.filter((item) => item.id > 0).map((item) => item.id);

    for (const item of items) {
        if (!item.name || !item.name.trim()) {
            continue;
        }
        const name = item.name.trim();
        const amount = round2(item.amount);
        if (item.id > 0) {
            await new Promise<void>((resolve, reject) => {
                db.run(
                    "UPDATE budget_item SET name = ?, amount = ?, syncId = syncId + 1 WHERE id = ? AND isDeleted = 0",
                    [name, amount, item.id],
                    (err) => (err ? reject(new Error(ErrorType.DATA_BASE_ERROR)) : resolve())
                );
            });
        } else {
            await new Promise<void>((resolve, reject) => {
                db.run(
                    "INSERT INTO budget_item (name, amount) VALUES (?, ?)",
                    [name, amount],
                    (err) => (err ? reject(new Error(ErrorType.DATA_BASE_ERROR)) : resolve())
                );
            });
        }
    }

    const removed = existing.filter((item) => !keepIds.includes(item.id));
    for (const item of removed) {
        await new Promise<void>((resolve, reject) => {
            db.run(
                "UPDATE budget_item SET isDeleted = 1, syncId = syncId + 1 WHERE id = ?",
                [item.id],
                (err) => (err ? reject(new Error(ErrorType.DATA_BASE_ERROR)) : resolve())
            );
        });
    }

    return dbAll(
        "SELECT * FROM budget_item WHERE isDeleted = 0 ORDER BY id ASC",
        []
    ) as Promise<BudgetItem[]>;
}

async function fetchBudgetExpense(start: number, end: number): Promise<number> {
    const row = await dbGet(
        "SELECT IFNULL(SUM(amount), 0) AS total FROM record WHERE isDeleted = 0 AND type = '支出' AND countInBudget = 1 AND date >= ? AND date <= ?",
        [start, end]
    ) as { total: number };
    return Number((row as { total: number }).total) || 0;
}

export interface MobileBackupImportResult {
    records: number;
    salaries: number;
    bonuses: number;
    budgets: number;
    deposits: number;
    categories: number;
}

function mobileNumber(value: unknown): number {
    const result = Number(value);
    return isNaN(result) ? 0 : result;
}

function mobileDate(value: unknown): number {
    const date = new Date(value as string | number);
    if (isNaN(date.getTime())) {
        return 0;
    }
    date.setHours(0, 0, 0, 0);
    return date.getTime();
}

async function replaceMobileCategories(items: any[]): Promise<number> {
    if (items.length === 0) {
        try {
            await fs.unlink(customCategoryPath);
        } catch (error) {
            // 没有自定义分类文件时忽略
        }
        return 0;
    }

    const roots = new Map<string, any>();
    const childrenByParent = new Map<string, any[]>();
    const ensureRoot = (name: string, order: number) => {
        if (!roots.has(name)) {
            roots.set(name, { label: name, value: name, children: [], order });
        }
        return roots.get(name);
    };

    for (const item of items) {
        const name = String(item && item.name ? item.name : "").trim();
        if (!name) {
            continue;
        }
        const parentName = String(item && item.parentName ? item.parentName : "").trim();
        const order = mobileNumber(item && item.order);
        if (!parentName || parentName === name) {
            ensureRoot(name, order);
            continue;
        }
        ensureRoot(parentName, order);
        if (!childrenByParent.has(parentName)) {
            childrenByParent.set(parentName, []);
        }
        const children = childrenByParent.get(parentName) as any[];
        if (!children.some((child) => child.label === name)) {
            children.push({ label: name, value: name, order });
        }
    }

    for (const [parentName, children] of childrenByParent.entries()) {
        const parent = ensureRoot(parentName, 0);
        parent.children = children
            .sort((left, right) => Number(left.order) - Number(right.order))
            .map((child) => ({ label: child.label, value: child.value }));
    }

    const result = Array.from(roots.values())
        .sort((left, right) => Number(left.order) - Number(right.order))
        .map((root) => ({
            label: root.label,
            value: root.value,
            children: root.children,
        }));
    await saveCustomCategory(JSON.stringify({ category: { custom: result } }));
    let count = 0;
    for (const root of result) {
        count += 1;
        count += root.children.length;
    }
    return count;
}

function runDatabase(sql: string, params: any[] = []): Promise<void> {
    return new Promise<void>((resolve, reject) => {
        db.run(sql, params, (err) => {
            if (err) {
                reject(new Error(ErrorType.DATA_BASE_ERROR));
            } else {
                resolve();
            }
        });
    });
}

function normalizeMobileSyncId(value: any): string | undefined {
    const text = String(value || "").trim();
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(text)) {
        return undefined;
    }
    return text.toUpperCase();
}

function mobileSyncId(item: any): string | undefined {
    return normalizeMobileSyncId(item && (item.syncID || item.syncUuid));
}

/**
 * 按移动端 v1.1 备份协议整库覆盖恢复 record-backup-*.json。
 * 业务表全部替换；银行目录保留；budgetSettings 存在时覆盖，缺失时保留本机配置。
 */
export async function importMobileBackupData(payload: any): Promise<MobileBackupImportResult> {
    const result: MobileBackupImportResult = {
        records: 0,
        salaries: 0,
        bonuses: 0,
        budgets: 0,
        deposits: 0,
        categories: 0,
    };

    const records = Array.isArray(payload && payload.records) ? payload.records : [];
    const salaryItems = Array.isArray(payload && payload.salaries) ? payload.salaries : [];
    const bonusItems = Array.isArray(payload && payload.bonuses) ? payload.bonuses : [];
    const budgetItems = Array.isArray(payload && payload.budgets) ? payload.budgets : [];
    const depositItems = Array.isArray(payload && payload.deposits) ? payload.deposits : [];
    const customBankItems = Array.isArray(payload && payload.customBanks) ? payload.customBanks : [];
    const categoryItems = Array.isArray(payload && payload.categories) ? payload.categories : [];

    const recordRows: Array<{
        date: number;
        type: string;
        category: string;
        subCategory: string;
        amount: number;
        remark: string;
        countInBudget: number;
        syncUuid: string;
    }> = [];
    const usedRecordIDs = new Set<string>();
    for (const item of records) {
        const date = mobileDate(item && item.date);
        const rawType = item && item.typeRaw ? String(item.typeRaw) : "";
        const type = rawType === "income" || rawType === "收入" ? "收入"
            : rawType === "expense" || rawType === "支出" ? "支出" : "";
        const category = String(item && item.category ? item.category : "");
        const subCategory = String(item && item.subCategory ? item.subCategory : "");
        const amount = mobileNumber(item && item.amount);
        const remark = String(item && item.remark ? item.remark : "");
        if (!date || !type || !category || !subCategory || !amount) {
            continue;
        }
        const syncUuid = uniqueSyncId(
            mobileSyncId(item) || stableRecordId({
                date: new Date(date),
                amount,
                typeRaw: type === "收入" ? "income" : "expense",
                category,
                subCategory,
                remark,
                countInBudget: item && item.countInBudget === false ? false : true,
            }),
            usedRecordIDs,
            "record",
            recordRows.length
        );
        recordRows.push({
            date,
            type,
            category,
            subCategory,
            amount,
            remark,
            countInBudget: item && item.countInBudget === false ? 0 : 1,
            syncUuid,
        });
    }

    const salaryRows: SalaryRecord[] = [];
    const usedSalaryIDs = new Set<string>();
    for (const item of salaryItems) {
        const date = mobileDate(item && item.date);
        if (!date) {
            continue;
        }
        const baseSalary = mobileNumber(item && item.baseSalary);
        const overtimePay = mobileNumber(item && item.overtimePay);
        const oneTimeBonus = mobileNumber(item && item.oneTimeBonus);
        const socialInsurance = mobileNumber(item && item.socialInsurance);
        const tax = mobileNumber(item && item.tax);
        const taxRate = mobileNumber(item && item.taxRate);
        const rawSyncID = normalizeMobileSyncId(item && (item.syncID || item.syncUuid));
        const candidate = rawSyncID || stableSalaryId({
            date: new Date(date),
            baseSalary,
            overtimePay,
            oneTimeBonus,
            socialInsurance,
            tax,
            taxRate,
        });
        salaryRows.push({
            id: 0,
            date,
            baseSalary,
            overtimePay,
            oneTimeBonus,
            socialInsurance,
            tax,
            taxRate,
            netPay: Math.round((baseSalary + overtimePay + oneTimeBonus - socialInsurance - tax) * 100) / 100,
            taxManual: 1,
            syncUuid: uniqueSyncId(candidate, usedSalaryIDs, "salary", salaryRows.length),
        });
    }

    const bonusRows: AnnualBonus[] = [];
    const usedBonusIDs = new Set<string>();
    for (const item of bonusItems) {
        const date = mobileDate(item && item.date);
        if (!date) {
            continue;
        }
        const bonus = mobileNumber(item && item.bonus);
        const tax = mobileNumber(item && item.tax);
        const taxRate = mobileNumber(item && item.taxRate);
        const syncUuid = uniqueSyncId(
            mobileSyncId(item) || stableBonusId({
                date: new Date(date),
                bonus,
                tax,
                taxRate,
            }),
            usedBonusIDs,
            "bonus",
            bonusRows.length
        );
        bonusRows.push({
            id: 0,
            date,
            bonus,
            tax,
            taxRate,
            netPay: Math.round((bonus - tax) * 100) / 100,
            syncUuid,
        });
    }

    const budgetRows: BudgetItem[] = [];
    const usedBudgetIDs = new Set<string>();
    for (const item of budgetItems) {
        const name = String(item && item.name ? item.name : "").trim();
        if (!name) {
            continue;
        }
        const amount = mobileNumber(item && item.amount);
        const syncUuid = uniqueSyncId(
            mobileSyncId(item) || stableBudgetId(name, amount),
            usedBudgetIDs,
            "budget",
            budgetRows.length
        );
        budgetRows.push({ id: 0, name, amount, syncUuid });
    }

    const customBankRows: Array<{
        name: string;
        icon: string;
        colorHex: string;
        sortOrder: number;
        syncUuid: string;
    }> = [];
    const usedBankIDs = new Set<string>();
    for (const item of customBankItems) {
        const name = String(item && item.name ? item.name : "").trim();
        if (!name || presetByName(name)) {
            continue;
        }
        const orderValue = Number(item && (item.order !== undefined ? item.order : item.sortOrder));
        customBankRows.push({
            name,
            icon: String(item && item.icon ? item.icon : ""),
            colorHex: String(item && item.colorHex ? item.colorHex : ""),
            sortOrder: isNaN(orderValue) ? 0 : orderValue,
            syncUuid: uniqueSyncId(
                mobileSyncId(item) || stableBankId(name),
                usedBankIDs,
                "bank",
                customBankRows.length
            ),
        });
    }

    await new Promise<void>((resolve, reject) => {
        db.run("BEGIN IMMEDIATE", (err) => (err ? reject(new Error(ErrorType.DATA_BASE_ERROR)) : resolve()));
    });

    try {
        await runDatabase("DELETE FROM record");
        await runDatabase("DELETE FROM salary_record");
        await runDatabase("DELETE FROM annual_bonus");
        await runDatabase("DELETE FROM budget_item");
        await runDatabase("DELETE FROM deposit_record");

        // 移动端 v1.5 的 customBanks 是独立银行目录，即使没有存款引用也要保留。
        // 桌面端内置银行由安装包提供；这里只恢复非内置银行，并复用同名记录。
        const bankIdByName = new Map<string, number>();
        for (const bank of customBankRows) {
            const existing = await dbGet(
                "SELECT id FROM deposit_bank WHERE syncUuid = ? OR name = ? ORDER BY isDeleted ASC, id ASC LIMIT 1",
                [bank.syncUuid, bank.name]
            ) as { id: number } | undefined;
            if (existing) {
                await runDatabase(
                    "UPDATE deposit_bank SET name = ?, icon = ?, colorHex = COALESCE(?, colorHex), sortOrder = COALESCE(?, sortOrder), syncUuid = ?, isDeleted = 0, deletedAt = NULL WHERE id = ?",
                    [bank.name, bank.icon, bank.colorHex || null, bank.sortOrder, bank.syncUuid, existing.id]
                );
                bankIdByName.set(bank.name, Number(existing.id));
            } else {
                const bankId = await new Promise<number>((resolve, reject) => {
                    db.run(
                        "INSERT INTO deposit_bank (name, icon, colorHex, sortOrder, syncUuid, isDeleted) VALUES (?, ?, ?, ?, ?, 0)",
                        [bank.name, bank.icon, bank.colorHex, bank.sortOrder, bank.syncUuid],
                        function (err) {
                            if (err) {
                                reject(new Error(ErrorType.DATA_BASE_ERROR));
                            } else {
                                resolve(this.lastID);
                            }
                        }
                    );
                });
                bankIdByName.set(bank.name, bankId);
            }
        }

        for (const row of recordRows) {
            await runDatabase(
                "INSERT INTO record (date, type, category, subCategory, amount, remark, countInBudget, syncUuid) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                [row.date, row.type, row.category, row.subCategory, row.amount, row.remark, row.countInBudget, row.syncUuid]
            );
            result.records += 1;
        }

        const payrollResult = await importPayroll({
            salaries: salaryRows,
            bonuses: bonusRows,
            budgets: budgetRows,
            preserveDuplicates: true,
        }, false);
        result.salaries = payrollResult.insertedSalaries;
        result.bonuses = payrollResult.insertedBonuses;
        result.budgets = payrollResult.insertedBudgets;

        const usedDepositIDs = new Set<string>();
        for (const item of depositItems) {
            const bankName = String(item && item.bankName ? item.bankName : "").trim();
            const startDate = mobileDate(item && item.startDate);
            const amount = mobileNumber(item && item.amount);
            const years = mobileNumber(item && item.years);
            const rate = mobileNumber(item && item.rate);
            if (!bankName || !startDate || !amount) {
                continue;
            }
            let bankKey = "";
            const preset = presetByName(bankName);
            if (preset) {
                bankKey = `b:${preset.icon}`;
            } else {
                let bankId = bankIdByName.get(bankName);
                if (!bankId) {
                    const existingBank = await dbGet(
                        "SELECT id FROM deposit_bank WHERE isDeleted = 0 AND name = ?",
                        [bankName]
                    ) as { id: number } | undefined;
                    bankId = existingBank ? Number(existingBank.id) : 0;
                }
                if (!bankId) {
                    const syncUuid = uniqueSyncId(
                        stableBankId(bankName),
                        usedBankIDs,
                        "bank",
                        bankIdByName.size
                    );
                    bankId = await new Promise<number>((resolve, reject) => {
                        db.run(
                            "INSERT INTO deposit_bank (name, icon, syncUuid, isDeleted) VALUES (?, ?, ?, 0)",
                            [bankName, "", syncUuid],
                            function (err) {
                                if (err) {
                                    reject(new Error(ErrorType.DATA_BASE_ERROR));
                                } else {
                                    resolve(this.lastID);
                                }
                            }
                        );
                    });
                    bankIdByName.set(bankName, bankId);
                }
                bankKey = `c:${bankId}`;
            }
            const interest = mobileNumber(item && item.interest);
            const order = mobileNumber(item && item.order) + 1;
            const syncUuid = uniqueSyncId(
                mobileSyncId(item) || stableDepositId({
                    bankName,
                    amount,
                    startDate: new Date(startDate),
                    years,
                    rate,
                    interest,
                    order,
                }),
                usedDepositIDs,
                "deposit",
                result.deposits
            );
            await runDatabase(
                `INSERT INTO deposit_record
                 (bankId, bankKey, startDate, amount, years, rate, interest, sortOrder, syncUuid)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                [
                    0,
                    bankKey,
                    startDate,
                    amount,
                    years,
                    rate,
                    interest,
                    order,
                    syncUuid,
                ]
            );
            result.deposits += 1;
        }

        if (payload && payload.budgetSettings) {
            await saveBudgetSettings(payload.budgetSettings);
        }
        if (payload && payload.payrollSettings) {
            await savePayrollSettings(payload.payrollSettings);
        }

        await new Promise<void>((resolve, reject) => {
            db.run("COMMIT", (err) => (err ? reject(new Error(ErrorType.DATA_BASE_ERROR)) : resolve()));
        });
    } catch (error) {
        await new Promise<void>((resolve) => {
            db.run("ROLLBACK", () => resolve());
        });
        throw error;
    }

    try {
        result.categories = await replaceMobileCategories(categoryItems);
    } catch (error) {
        logError("replace mobile categories failed: " + error);
    }
    return result;
}

const DEFAULT_BUDGET_SETTINGS: BudgetSettings = {
    cycleEnabled: false,
    startDay: 26,
    endDay: 25,
    incomeMode: "current",
};

function normalizeBudgetSettings(input: any): BudgetSettings {
    const startDay = Number(input && input.startDay);
    const endDay = Number(input && input.endDay);
    return {
        cycleEnabled: !!(input && input.cycleEnabled),
        startDay: startDay >= 1 && startDay <= 31 ? Math.round(startDay) : DEFAULT_BUDGET_SETTINGS.startDay,
        endDay: endDay >= 1 && endDay <= 31 ? Math.round(endDay) : DEFAULT_BUDGET_SETTINGS.endDay,
        incomeMode: input && input.incomeMode === "next" ? "next" : "current",
    };
}

export async function fetchBudgetSettings(): Promise<BudgetSettings | null> {
    const row = await dbGet(
        "SELECT value FROM app_setting WHERE key = ?",
        ["budget"]
    ) as { value: string } | undefined;
    if (!row || !row.value) {
        return null;
    }
    try {
        return normalizeBudgetSettings(JSON.parse(row.value));
    } catch (error) {
        return null;
    }
}

export async function saveBudgetSettings(settings: BudgetSettings): Promise<BudgetSettings> {
    const normalized = normalizeBudgetSettings(settings);
    await new Promise<void>((resolve, reject) => {
        db.run(
            `INSERT INTO app_setting (key, value, syncId) VALUES ('budget', ?, 0)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value, syncId = syncId + 1`,
            [JSON.stringify(normalized)],
            (err) => (err ? reject(new Error(ErrorType.DATA_BASE_ERROR)) : resolve())
        );
    });
    return normalized;
}

const DEFAULT_PAYROLL_SETTINGS: PayrollSettings = {
    salaryTaxMonthMode: "current",
};

function normalizePayrollSettings(input: any): PayrollSettings {
    return {
        salaryTaxMonthMode: input && input.salaryTaxMonthMode === "previous" ? "previous" : "current",
    };
}

export async function fetchPayrollSettings(): Promise<PayrollSettings> {
    const row = await dbGet(
        "SELECT value FROM app_setting WHERE key = ?",
        ["payroll"]
    ) as { value: string } | undefined;
    if (!row || !row.value) {
        return { ...DEFAULT_PAYROLL_SETTINGS };
    }
    try {
        return normalizePayrollSettings(JSON.parse(row.value));
    } catch (error) {
        return { ...DEFAULT_PAYROLL_SETTINGS };
    }
}

export async function savePayrollSettings(settings: PayrollSettings): Promise<PayrollSettings> {
    const normalized = normalizePayrollSettings(settings);
    let existing: any = {};
    const row = await dbGet(
        "SELECT value FROM app_setting WHERE key = ?",
        ["payroll"]
    ) as { value: string } | undefined;
    if (row && row.value) {
        try {
            existing = JSON.parse(row.value);
        } catch (error) {
            existing = {};
        }
    }
    const value = { ...existing, ...normalized };
    await new Promise<void>((resolve, reject) => {
        db.run(
            `INSERT INTO app_setting (key, value, syncId) VALUES ('payroll', ?, 0)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value, syncId = syncId + 1`,
            [JSON.stringify(value)],
            (err) => (err ? reject(new Error(ErrorType.DATA_BASE_ERROR)) : resolve())
        );
    });
    return normalized;
}

const DEFAULT_OVERVIEW_SETTINGS: OverviewSettings = {
    includePayroll: true,
};

let overviewSettingsCache: OverviewSettings | null = null;

function normalizeOverviewSettings(input: any): OverviewSettings {
    return {
        includePayroll: !(input && input.includePayroll === false),
    };
}

export async function fetchOverviewSettings(): Promise<OverviewSettings> {
    if (overviewSettingsCache) {
        return { ...overviewSettingsCache };
    }
    const row = await dbGet(
        "SELECT value FROM app_setting WHERE key = ?",
        ["overview"]
    ) as { value: string } | undefined;
    if (!row || !row.value) {
        overviewSettingsCache = { ...DEFAULT_OVERVIEW_SETTINGS };
        return { ...overviewSettingsCache };
    }
    try {
        overviewSettingsCache = normalizeOverviewSettings(JSON.parse(row.value));
    } catch (error) {
        overviewSettingsCache = { ...DEFAULT_OVERVIEW_SETTINGS };
    }
    return { ...overviewSettingsCache };
}

export async function saveOverviewSettings(settings: OverviewSettings): Promise<OverviewSettings> {
    const normalized = normalizeOverviewSettings(settings);
    let existing: any = {};
    const row = await dbGet(
        "SELECT value FROM app_setting WHERE key = ?",
        ["overview"]
    ) as { value: string } | undefined;
    if (row && row.value) {
        try {
            existing = JSON.parse(row.value);
        } catch (error) {
            existing = {};
        }
    }
    const value = { ...existing, ...normalized };
    await new Promise<void>((resolve, reject) => {
        db.run(
            `INSERT INTO app_setting (key, value, syncId) VALUES ('overview', ?, 0)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value, syncId = syncId + 1`,
            [JSON.stringify(value)],
            (err) => (err ? reject(new Error(ErrorType.DATA_BASE_ERROR)) : resolve())
        );
    });
    overviewSettingsCache = normalized;
    return { ...normalized };
}

export function clearOverviewSettingsCache(): void {
    overviewSettingsCache = null;
}

async function includePayrollInOverview(): Promise<boolean> {
    try {
        return (await fetchOverviewSettings()).includePayroll;
    } catch (error) {
        return true;
    }
}

export async function importPayroll(
    payload: { salaries?: SalaryRecord[]; bonuses?: AnnualBonus[]; budgets?: BudgetItem[]; preserveDuplicates?: boolean },
    useTransaction = true
) {
    if (useTransaction) {
        await new Promise<void>((resolve, reject) => {
            db.run("BEGIN IMMEDIATE", (error: Error | null) => (error ? reject(new Error(ErrorType.DATA_BASE_ERROR)) : resolve()));
        });
    }
    try {
        let insertedSalaries = 0;
        for (const salary of payload.salaries || []) {
            const date = dayStart(salary.date);
            const syncUuid = String(salary.syncUuid || "").trim();
            let exists: any;
            if (syncUuid) {
                exists = await dbGet(
                    "SELECT id FROM salary_record WHERE isDeleted = 0 AND syncUuid = ?",
                    [syncUuid]
                );
            } else if (!payload.preserveDuplicates) {
                exists = await dbGet(
                    "SELECT id FROM salary_record WHERE isDeleted = 0 AND date = ? AND baseSalary = ? AND overtimePay = ? AND oneTimeBonus = ? AND socialInsurance = ?",
                    [date, round2(salary.baseSalary), round2(salary.overtimePay), round2(salary.oneTimeBonus), round2(salary.socialInsurance)]
                );
            }
            if (!exists) {
                await createSalary({ ...salary, date, taxManual: 1 });
                insertedSalaries += 1;
            }
        }

        let insertedBonuses = 0;
        for (const bonus of payload.bonuses || []) {
            const date = dayStart(bonus.date);
            const syncUuid = String(bonus.syncUuid || "").trim();
            let exists: any;
            if (syncUuid) {
                exists = await dbGet(
                    "SELECT id FROM annual_bonus WHERE isDeleted = 0 AND syncUuid = ?",
                    [syncUuid]
                );
            } else if (!payload.preserveDuplicates) {
                exists = await dbGet(
                    "SELECT id FROM annual_bonus WHERE isDeleted = 0 AND date = ? AND bonus = ?",
                    [date, round2(bonus.bonus)]
                );
            }
            if (!exists) {
                await createBonus({ ...bonus, date, syncUuid: syncUuid || undefined });
                insertedBonuses += 1;
            }
        }

        let insertedBudgets = 0;
        for (const budget of payload.budgets || []) {
            if (!budget.name) {
                continue;
            }
            const syncUuid = String(budget.syncUuid || "").trim();
            let exists: any;
            if (syncUuid) {
                exists = await dbGet(
                    "SELECT id FROM budget_item WHERE isDeleted = 0 AND syncUuid = ?",
                    [syncUuid]
                );
            } else if (!payload.preserveDuplicates) {
                exists = await dbGet(
                    "SELECT id FROM budget_item WHERE isDeleted = 0 AND name = ?",
                    [budget.name.trim()]
                );
            }
            if (exists) {
                await new Promise<void>((resolve, reject) => {
                    db.run(
                        "UPDATE budget_item SET amount = ?, syncUuid = COALESCE(syncUuid, ?), syncId = syncId + 1 WHERE id = ?",
                        [round2(budget.amount), syncUuid || null, exists.id],
                        (err) => (err ? reject(new Error(ErrorType.DATA_BASE_ERROR)) : resolve())
                    );
                });
            } else {
                await new Promise<void>((resolve, reject) => {
                    db.run(
                        "INSERT INTO budget_item (name, amount, syncUuid) VALUES (?, ?, ?)",
                        [budget.name.trim(), round2(budget.amount), syncUuid || null],
                        (err) => (err ? reject(new Error(ErrorType.DATA_BASE_ERROR)) : resolve())
                    );
                });
                insertedBudgets += 1;
            }
        }

        if (useTransaction) {
            await new Promise<void>((resolve, reject) => {
                db.run("COMMIT", (error: Error | null) => (error ? reject(new Error(ErrorType.DATA_BASE_ERROR)) : resolve()));
            });
        }
        return { insertedSalaries, insertedBonuses, insertedBudgets };
    } catch (error) {
        if (useTransaction) {
            await new Promise<void>((resolve) => {
                db.run("ROLLBACK", () => resolve());
            });
        }
        throw error;
    }
}

function getDaliyStart(date: Date) {
    const startDate = new Date(date);
    startDate.setHours(0, 0, 0, 0);
    return startDate.getTime();
}

function getDaliyEnd(date: Date) {
    const endDate = new Date(date);
    endDate.setHours(23, 59, 59, 999);
    return endDate.getTime();
}



function dbGet(query: string, params: any[]) {
    return new Promise((resolve, reject) => {
        db.get(query, params, (err, row) => {
            if (err) reject(new Error(ErrorType.DATA_BASE_ERROR));
            else resolve(row);
        });
    });
}

function dbAll(query: string, params: any[]) {
    return new Promise((resolve, reject) => {
        db.all(query, params, (err, rows) => {
            if (err) reject(new Error(ErrorType.DATA_BASE_ERROR));
            else resolve(rows);
        });
    });
}


function handleResult(data: any): string {
    const response: IpcResponse = {
        type: "success",
        data: data,
    };
    return JSON.stringify(response);
}

function handleError(error: unknown): string {
    let errorInfo = ErrorType.DATA_BASE_ERROR;
    if (error instanceof Error) {
        errorInfo = error.message;
    }

    const result: IpcResponse = {
        type: "error",
        error: errorInfo,
    };
    return JSON.stringify(result);
}

