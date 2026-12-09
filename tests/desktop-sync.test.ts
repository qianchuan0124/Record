import fs from "fs";
import os from "os";
import path from "path";

const testUserData = path.join(os.tmpdir(), `record-desktop-sync-test-${process.pid}`);
const mockIpcHandlers = new Map<string, (...args: any[]) => any>();

jest.mock("electron", () => {
    const nodePath = require("path");
    const nodeOs = require("os");
    const nodeFs = require("fs");
    const dir = nodePath.join(nodeOs.tmpdir(), `record-desktop-sync-test-${process.pid}`);
    nodeFs.mkdirSync(dir, { recursive: true });
    return {
        app: {
            getPath: (key: string) => key === "userData" ? dir : nodeOs.tmpdir(),
            getName: () => "RecordJest",
        },
        ipcMain: {
            handle: (channel: string, handler: (...args: any[]) => any) => {
                mockIpcHandlers.set(channel, handler);
            },
        },
        BrowserWindow: { getAllWindows: () => [] },
    };
});

jest.mock("@/utils/Log", () => ({
    logInfo: jest.fn(),
    logError: jest.fn(),
}));

import {
    closeDatabase,
    createBank,
    createRecord,
    customCategoryPath,
    databaseListen,
    dbPath,
    fetchDepositData,
    fetchPayrollData,
    findDuplicateRecordForPending,
    getDb,
    importPayroll,
    reopenDatabase,
    updateBank,
    userDataPath,
    whenDatabaseReady,
} from "@/db/Database";
import {
    cleanSyncedData,
    findLegacySalaryDuplicates,
    resolveLegacySalaryDuplicates,
} from "@/utils/DataQuality";
import {
    exportV2Payload,
    getCategoryMetaEntries,
    saveCategoryMetaEntries,
} from "@/utils/SyncV2";
import { mergeV2Payload } from "@/utils/SyncV2Merge";
import { backupLocalBeforeImport, finishLocalImportBackup, pendingLocalImportBackup, restoreLocalImportBackup, restoreSnapshot } from "@/utils/CloudSync";
import { IpcType } from "@/models/IpcResponse";

function runSql(sql: string, params: any[] = []): Promise<void> {
    return new Promise((resolve, reject) => {
        getDb().run(sql, params, (error) => {
            if (error) {
                reject(error);
            } else {
                resolve();
            }
        });
    });
}

function queryAll(sql: string, params: any[] = []): Promise<any[]> {
    return new Promise((resolve, reject) => {
        getDb().all(sql, params, (error, rows) => {
            if (error) {
                reject(error);
            } else {
                resolve(rows || []);
            }
        });
    });
}

describe("desktop sync, import and ownership", () => {
    beforeAll(async () => {
        await whenDatabaseReady();
    });

    afterAll(async () => {
        await closeDatabase();
        fs.rmSync(userDataPath, { recursive: true, force: true });
    });

    it("merges only same-name and same-amount budget duplicates", async () => {
        await runSql("DELETE FROM budget_item");
        await runSql(
            "INSERT INTO budget_item (name, amount, syncUuid) VALUES (?, ?, ?), (?, ?, ?), (?, ?, ?)",
            [
                "预算A", 100, "77777777-7777-4777-8777-777777777771",
                "预算A", 100, "77777777-7777-4777-8777-777777777772",
                "预算A", 200, "77777777-7777-4777-8777-777777777773",
            ]
        );

        const review = await findLegacySalaryDuplicates();
        const groups = review.groups.filter((group) => group.entity === "budget");
        expect(groups).toHaveLength(1);
        expect(groups[0].key).toContain("预算A");
        expect(groups[0].key).toContain("10000");

        const result = await resolveLegacySalaryDuplicates([groups[0]], {
            [groups[0].key]: "merge",
        });
        expect(result.changed).toBe(1);
        const active = await queryAll(
            "SELECT name, amount FROM budget_item WHERE COALESCE(isDeleted, 0) = 0 ORDER BY amount"
        );
        expect(active).toEqual([
            { name: "预算A", amount: 100 },
            { name: "预算A", amount: 200 },
        ]);
    });

    it("propagates a tombstone when merging duplicates", async () => {
        await runSql("DELETE FROM budget_item");
        fs.rmSync(path.join(userDataPath, "sync-tombstones-v2.json"), { force: true });
        await runSql(
            "INSERT INTO budget_item (name, amount, syncUuid) VALUES (?, ?, ?), (?, ?, ?)",
            [
                "同步重复预算", 300, "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1",
                "同步重复预算", 300, "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2",
            ]
        );

        const review = await findLegacySalaryDuplicates();
        const group = review.groups.find((item) => item.entity === "budget");
        expect(group).toBeTruthy();
        await resolveLegacySalaryDuplicates([group!], { [group!.key]: "merge" });

        const payload = await exportV2Payload();
        const tombstones = payload.tombstones.filter((item) => item.type === "budget");
        expect(tombstones).toHaveLength(1);
        expect([
            group!.syncUuids[0].toUpperCase(),
            group!.syncUuids[1].toUpperCase(),
        ]).toContain(tombstones[0].syncID.toUpperCase());
    });

    it("does not write a tombstone when the user keeps duplicates", async () => {
        await runSql("DELETE FROM budget_item");
        fs.rmSync(path.join(userDataPath, "sync-tombstones-v2.json"), { force: true });
        await runSql(
            "INSERT INTO budget_item (name, amount, syncUuid) VALUES (?, ?, ?), (?, ?, ?)",
            [
                "同步保留预算", 400, "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1",
                "同步保留预算", 400, "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb2",
            ]
        );

        const review = await findLegacySalaryDuplicates();
        const group = review.groups.find((item) => item.entity === "budget");
        expect(group).toBeTruthy();
        await resolveLegacySalaryDuplicates([group!], { [group!.key]: "keep" });

        const payload = await exportV2Payload();
        expect(payload.tombstones.filter((item) => item.type === "budget")).toHaveLength(0);
        expect(await queryAll("SELECT id FROM budget_item WHERE COALESCE(isDeleted, 0) = 0")).toHaveLength(2);
    });

    it("keeps salary duplicates when only tax changes", async () => {
        await runSql("DELETE FROM salary_record");
        await runSql(
            `INSERT INTO salary_record
             (date, baseSalary, overtimePay, oneTimeBonus, socialInsurance, tax, taxRate, netPay, syncUuid)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?), (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
                1767225600000, 10000, 0, 0, 1000, 100, 3, 8900,
                "88888888-8888-4888-8888-888888888881",
                1767225600000, 10000, 0, 0, 1000, 200, 3, 8800,
                "88888888-8888-4888-8888-888888888882",
            ]
        );

        const review = await findLegacySalaryDuplicates();
        const groups = review.groups.filter((group) => group.entity === "salary");
        expect(groups).toHaveLength(1);
        expect(groups[0].count).toBe(2);
    });

    it("groups record duplicates by natural day rather than exact timestamp", async () => {
        await runSql("DELETE FROM record");
        await runSql(
            `INSERT INTO record
             (date, type, category, subCategory, amount, remark, countInBudget, syncUuid)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?), (?, ?, ?, ?, ?, ?, ?, ?)`,
            [
                new Date("2026-01-02T09:30:00").getTime(), "支出", "餐饮", "三餐", 20, "同一天", 1,
                "99999999-9999-4999-8999-999999999991",
                new Date("2026-01-02T18:45:00").getTime(), "支出", "餐饮", "三餐", 20, "同一天", 1,
                "99999999-9999-4999-8999-999999999992",
            ]
        );

        const review = await findLegacySalaryDuplicates();
        const groups = review.groups.filter((group) => group.entity === "record");
        expect(groups).toHaveLength(1);
        expect(groups[0].count).toBe(2);
    });

    it("deduplicates Excel payroll rows on merge but preserves them on replace", async () => {
        await runSql("DELETE FROM salary_record");
        const salary = {
            id: 0,
            date: new Date("2026-01-03T00:00:00").getTime(),
            baseSalary: 10000,
            overtimePay: 0,
            oneTimeBonus: 0,
            socialInsurance: 1000,
            tax: 100,
            taxRate: 3,
            netPay: 8900,
        };

        await importPayroll({ salaries: [salary], preserveDuplicates: false });
        await importPayroll({ salaries: [salary], preserveDuplicates: false });
        expect(await queryAll("SELECT id FROM salary_record")).toHaveLength(1);

        await importPayroll({ salaries: [salary], preserveDuplicates: true });
        await importPayroll({ salaries: [salary], preserveDuplicates: true });
        expect(await queryAll("SELECT id FROM salary_record")).toHaveLength(3);
    });

    it("backs up database and category files before replace import", async () => {
        const categoryFile = path.join(userDataPath, "category-custom.json");
        const metaFile = path.join(userDataPath, "category-sync-meta.json");
        const tombstoneFile = path.join(userDataPath, "sync-tombstones-v2.json");
        fs.writeFileSync(categoryFile, JSON.stringify({ category: { custom: [] } }));
        fs.writeFileSync(metaFile, JSON.stringify({}));
        fs.writeFileSync(tombstoneFile, JSON.stringify([{ type: "bank", syncID: "backup-test", deletedAt: new Date().toISOString() }]));

        const first = await backupLocalBeforeImport();
        expect(fs.existsSync(path.join(first, "records.db"))).toBe(true);
        expect(fs.existsSync(path.join(first, "category-custom.json"))).toBe(true);
        expect(fs.existsSync(path.join(first, "category-sync-meta.json"))).toBe(true);
        expect(fs.existsSync(path.join(first, "sync-tombstones-v2.json"))).toBe(true);

        const second = await backupLocalBeforeImport();
        expect(second).not.toBe(first);
        fs.rmSync(first, { recursive: true, force: true });
        fs.rmSync(second, { recursive: true, force: true });
    });

    it("rolls back salary rows when a later payroll row fails", async () => {
        await runSql("DELETE FROM salary_record");
        await runSql("DELETE FROM annual_bonus");
        await runSql("DELETE FROM budget_item");
        await runSql("DROP TRIGGER IF EXISTS fail_bonus_insert");
        await runSql("CREATE TRIGGER fail_bonus_insert BEFORE INSERT ON annual_bonus BEGIN SELECT RAISE(ABORT, 'forced'); END");
        try {
            await expect(importPayroll({
                salaries: [{
                    id: 0,
                    date: new Date("2026-06-01T00:00:00").getTime(),
                    baseSalary: 1000,
                    overtimePay: 0,
                    oneTimeBonus: 0,
                    socialInsurance: 0,
                    tax: 0,
                    taxRate: 0,
                    netPay: 1000,
                }],
                bonuses: [{
                    id: 0,
                    date: new Date("2026-06-02T00:00:00").getTime(),
                    bonus: 1000,
                    tax: 0,
                    taxRate: 0,
                    netPay: 1000,
                }],
            })).rejects.toBeTruthy();
        } finally {
            await runSql("DROP TRIGGER IF EXISTS fail_bonus_insert");
        }
        expect(await queryAll("SELECT id FROM salary_record WHERE isDeleted = 0")).toHaveLength(0);
        expect(await queryAll("SELECT id FROM annual_bonus WHERE isDeleted = 0")).toHaveLength(0);
    });

    it("restores the local import backup after a failed replace import", async () => {
        await runSql("DELETE FROM record");
        await runSql(
            "INSERT INTO record (date, type, category, subCategory, amount, remark) VALUES (?, ?, ?, ?, ?, ?)",
            [new Date("2026-05-01T00:00:00").getTime(), "支出", "餐饮", "午餐", 10, "备份前记录"]
        );
        fs.writeFileSync(customCategoryPath, JSON.stringify({ custom: [{ label: "备份前分类" }] }));
        const folder = await backupLocalBeforeImport();
        try {
            await runSql("DELETE FROM record");
            await runSql(
                "INSERT INTO record (date, type, category, subCategory, amount, remark) VALUES (?, ?, ?, ?, ?, ?)",
                [new Date("2026-05-02T00:00:00").getTime(), "支出", "餐饮", "晚餐", 20, "导入失败后记录"]
            );
            fs.writeFileSync(customCategoryPath, JSON.stringify({ custom: [{ label: "导入失败后分类" }] }));

            await restoreLocalImportBackup(folder);
            expect(await queryAll("SELECT remark FROM record WHERE isDeleted = 0")).toEqual([{ remark: "备份前记录" }]);
            expect(fs.readFileSync(customCategoryPath, "utf8")).toBe(JSON.stringify({ custom: [{ label: "备份前分类" }] }));
        } finally {
            fs.rmSync(folder, { recursive: true, force: true });
        }
    });

    it("rejects a corrupt import backup without touching the live database", async () => {
        await runSql("DELETE FROM record");
        await runSql(
            "INSERT INTO record (date, type, category, subCategory, amount, remark) VALUES (?, ?, ?, ?, ?, ?)",
            [new Date("2026-05-03T00:00:00").getTime(), "支出", "餐饮", "午餐", 10, "保留中的记录"]
        );
        const root = path.join(userDataPath, "backups");
        const folder = path.join(root, "corrupt-import-backup");
        fs.mkdirSync(folder, { recursive: true });
        fs.writeFileSync(path.join(folder, "records.db"), "not a sqlite database");
        try {
            await expect(restoreLocalImportBackup(folder)).rejects.toThrow("导入前备份校验失败");
            expect(await queryAll("SELECT remark FROM record WHERE isDeleted = 0")).toEqual([{ remark: "保留中的记录" }]);
        } finally {
            fs.rmSync(folder, { recursive: true, force: true });
        }
    });

    it("tracks pending import backups and finishes them after success", async () => {
        const folder = await backupLocalBeforeImport();
        try {
            expect(pendingLocalImportBackup()).toBe(folder);
            finishLocalImportBackup(folder);
            expect(pendingLocalImportBackup()).toBe("");
        } finally {
            fs.rmSync(folder, { recursive: true, force: true });
        }
    });

    it("ignores a completed backup even when a running marker remains", async () => {
        const folder = await backupLocalBeforeImport();
        try {
            fs.writeFileSync(path.join(folder, ".import-completed"), new Date().toISOString());
            expect(pendingLocalImportBackup()).toBe("");
        } finally {
            fs.rmSync(folder, { recursive: true, force: true });
        }
    });

    it("skips a corrupt category sidecar and keeps the current category file", async () => {
        await runSql("DELETE FROM record");
        fs.writeFileSync(customCategoryPath, JSON.stringify({ custom: [{ label: "当前分类" }] }));
        const folder = await backupLocalBeforeImport();
        try {
            fs.writeFileSync(path.join(folder, "category-custom.json"), "not json");
            const result = await restoreLocalImportBackup(folder);
            expect(result.sidecarsSkipped).toContain("category-custom.json");
            expect(fs.readFileSync(customCategoryPath, "utf8")).toBe(JSON.stringify({ custom: [{ label: "当前分类" }] }));
        } finally {
            fs.rmSync(folder, { recursive: true, force: true });
        }
    });

    it("keeps only recent completed import backups", async () => {
        const folders: string[] = [];
        for (let index = 0; index < 5; index += 1) {
            folders.push(await backupLocalBeforeImport());
        }
        for (const folder of folders) {
            finishLocalImportBackup(folder);
        }
        const root = path.join(userDataPath, "backups");
        const remaining = fs.readdirSync(root).filter((name) => name.startsWith("import_before_"));
        expect(remaining.length).toBeLessThanOrEqual(3);
        for (const name of remaining) {
            fs.rmSync(path.join(root, name), { recursive: true, force: true });
        }
    });

    it("rejects an import backup path outside the backup root", async () => {
        await expect(restoreLocalImportBackup(path.join(userDataPath, "not-a-backup"))).rejects.toThrow("无效的导入备份目录");
    });

    it("fails fast when the backup directory cannot be created", async () => {
        const backupRoot = path.join(userDataPath, "backups");
        fs.rmSync(backupRoot, { recursive: true, force: true });
        fs.writeFileSync(backupRoot, "blocked");
        try {
            await expect(backupLocalBeforeImport()).rejects.toBeTruthy();
        } finally {
            fs.rmSync(backupRoot, { force: true });
        }
    });

    it("writes category icon, color, order and flags through metadata", async () => {
        saveCategoryMetaEntries([
            {
                parentName: "",
                name: "测试分类",
                icon: "测",
                colorHex: "#123456",
                order: 42,
                isArchived: true,
                isSystem: false,
            },
        ], true);

        const entry = getCategoryMetaEntries().find((item) => item.name === "测试分类");
        expect(entry).toEqual({
            parentName: "",
            name: "测试分类",
            icon: "测",
            colorHex: "#123456",
            order: 42,
            isArchived: true,
            isSystem: false,
        });
    });

    it("persists bank color and sort order and preserves omitted fields", async () => {
        await runSql("DELETE FROM deposit_record");
        await runSql("DELETE FROM deposit_bank");
        const id = await createBank({
            id: 0,
            name: "测试颜色银行",
            icon: "测",
            colorHex: "#123456",
            sortOrder: 8,
        });
        let data = await fetchDepositData();
        let bank = data.banks.find((item) => item.id === id);
        expect(bank).toMatchObject({ colorHex: "#123456", sortOrder: 8 });

        await updateBank({ id, name: "测试颜色银行", icon: "测" });
        data = await fetchDepositData();
        bank = data.banks.find((item) => item.id === id);
        expect(bank).toMatchObject({ colorHex: "#123456", sortOrder: 8 });

        await updateBank({ id, name: "测试颜色银行", icon: "测", colorHex: "#654321", sortOrder: 9 });
        data = await fetchDepositData();
        bank = data.banks.find((item) => item.id === id);
        expect(bank).toMatchObject({ colorHex: "#654321", sortOrder: 9 });
    });

    it("associates deposits by bankSyncID and keeps legacy name fallback", async () => {
        await runSql("DELETE FROM deposit_record");
        await runSql("DELETE FROM deposit_bank");
        const bankA = await createBank({ id: 0, name: "测试银行A", icon: "A" });
        const bankB = await createBank({ id: 0, name: "测试银行B", icon: "B" });
        const data = await fetchDepositData();
        const a = data.banks.find((item) => item.id === bankA);
        const b = data.banks.find((item) => item.id === bankB);
        expect(a?.syncUuid).toBeTruthy();
        expect(b?.syncUuid).toBeTruthy();

        const remote: any = {
            schemaVersion: 2,
            deviceID: "jest-remote",
            platform: "ios",
            createdAt: new Date().toISOString(),
            device: "Jest",
            hardware: { identifier: "Jest", name: "Jest" },
            records: [],
            categories: [],
            customBanks: [],
            deposits: [
                {
                    syncID: "cccccccc-cccc-4ccc-8ccc-ccccccccccc1",
                    updatedAt: new Date().toISOString(),
                    deletedAt: null,
                    originPlatform: "ios",
                    bankName: "名称不一致",
                    bankSyncID: a!.syncUuid,
                    amount: 100,
                    startDate: "2026-01-01T00:00:00Z",
                    years: 1,
                    rate: 1,
                    interest: 1,
                    order: 1,
                },
                {
                    syncID: "cccccccc-cccc-4ccc-8ccc-ccccccccccc2",
                    updatedAt: new Date().toISOString(),
                    deletedAt: null,
                    originPlatform: "ios",
                    bankName: "测试银行B",
                    amount: 200,
                    startDate: "2026-01-01T00:00:00Z",
                    years: 1,
                    rate: 1,
                    interest: 1,
                    order: 2,
                },
            ],
            salaries: [],
            bonuses: [],
            budgets: [],
            tombstones: [],
        };

        await mergeV2Payload(remote);
        const merged = await fetchDepositData();
        const bySyncID = new Map(merged.deposits.map((item) => [item.syncUuid, item]));
        expect(bySyncID.get("CCCCCCCC-CCCC-4CCC-8CCC-CCCCCCCCCCC1")?.bankKey).toBe(`c:${bankA}`);
        expect(bySyncID.get("CCCCCCCC-CCCC-4CCC-8CCC-CCCCCCCCCCC2")?.bankKey).toBe(`c:${bankB}`);
    });

    it("local 2 + remote 1: merge absorbs remote and keeps 2 local rows (even when local originPlatform is ios)", async () => {
        await runSql("DELETE FROM record");
        const date = new Date("2026-07-01T00:00:00").getTime();
        await runSql(
            "INSERT INTO record (date, type, category, subCategory, amount, remark, syncUuid, originPlatform) VALUES (?, ?, ?, ?, ?, ?, ?, ?), (?, ?, ?, ?, ?, ?, ?, ?)",
            [
                date, "支出", "餐饮", "午餐", 25, "相同内容", "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1", "ios",
                date, "支出", "餐饮", "午餐", 25, "相同内容", "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2", "ios",
            ]
        );
        await mergeV2Payload({
            schemaVersion: 2,
            deviceID: "jest-mobile",
            platform: "ios",
            createdAt: new Date().toISOString(),
            device: "Jest",
            hardware: { identifier: "Jest", name: "Jest" },
            records: [{
                syncID: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1",
                updatedAt: new Date().toISOString(),
                deletedAt: null,
                originPlatform: "ios",
                date: new Date(date).toISOString(),
                amount: 25,
                typeRaw: "expense",
                category: "餐饮",
                subCategory: "午餐",
                remark: "相同内容",
                countInBudget: true,
            }],
            categories: [],
            customBanks: [],
            deposits: [],
            salaries: [],
            bonuses: [],
            budgets: [],
            tombstones: [],
        } as any);
        expect(await queryAll("SELECT id FROM record WHERE isDeleted = 0")).toHaveLength(3);

        const review = await findLegacySalaryDuplicates(["bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1"]);
        const group = review.groups.find((item) => item.entity === "record");
        expect(group?.count).toBe(3);
        expect(group?.remoteIds).toHaveLength(1);
        await resolveLegacySalaryDuplicates([group!], { [group!.key]: "merge" });

        const rows = await queryAll("SELECT syncUuid FROM record WHERE isDeleted = 0 ORDER BY syncUuid");
        expect(rows.map((row) => String(row.syncUuid).toUpperCase())).toEqual([
            "AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAA1",
            "AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAA2",
        ]);
    });

    it("remaps deposits when merging duplicate banks", async () => {
        await runSql("DELETE FROM deposit_record");
        await runSql("DELETE FROM deposit_bank");
        const now = Date.now();
        await runSql(
            `INSERT INTO deposit_bank
             (name, icon, colorHex, sortOrder, syncUuid, updatedAt, originPlatform, isDeleted)
             VALUES (?, ?, ?, ?, ?, ?, ?, 0), (?, ?, ?, ?, ?, ?, ?, 0)`,
            [
                "重复银行", "银", "", 1, "dddddddd-dddd-4ddd-8ddd-ddddddddddd1", now, "desktop",
                "重复银行", "银", "", 2, "dddddddd-dddd-4ddd-8ddd-ddddddddddd2", now + 1000, "desktop",
            ]
        );
        const banks = await queryAll("SELECT id, syncUuid FROM deposit_bank ORDER BY id");
        const keepBank = banks.find((bank) => String(bank.syncUuid).toUpperCase() === "DDDDDDDD-DDDD-4DDD-8DDD-DDDDDDDDDDD2");
        const duplicateBank = banks.find((bank) => String(bank.syncUuid).toUpperCase() === "DDDDDDDD-DDDD-4DDD-8DDD-DDDDDDDDDDD1");
        expect(keepBank).toBeTruthy();
        expect(duplicateBank).toBeTruthy();
        await runSql(
            `INSERT INTO deposit_record
             (bankId, bankKey, startDate, amount, years, rate, interest, sortOrder, syncUuid)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
                0, `c:${duplicateBank!.id}`, now, 1000, 1, 1, 10, 1,
                "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee1",
            ]
        );

        const review = await findLegacySalaryDuplicates();
        const group = review.groups.find((item) => item.entity === "bank");
        expect(group).toBeTruthy();
        await resolveLegacySalaryDuplicates([group!], { [group!.key]: "merge" });

        const deposits = await queryAll(
            "SELECT bankKey FROM deposit_record WHERE COALESCE(isDeleted, 0) = 0"
        );
        expect(deposits).toHaveLength(1);
        expect(deposits[0].bankKey).toBe(`c:${keepBank!.id}`);
        expect(await queryAll("SELECT id FROM deposit_bank WHERE COALESCE(isDeleted, 0) = 0")).toHaveLength(1);
    });

    it("merges three or more duplicates into one active row", async () => {
        await runSql("DELETE FROM budget_item");
        await runSql(
            "INSERT INTO budget_item (name, amount, syncUuid) VALUES (?, ?, ?), (?, ?, ?), (?, ?, ?)",
            [
                "三条重复预算", 700, "ffffffff-ffff-4fff-8fff-fffffffffff1",
                "三条重复预算", 700, "ffffffff-ffff-4fff-8fff-fffffffffff2",
                "三条重复预算", 700, "ffffffff-ffff-4fff-8fff-fffffffffff3",
            ]
        );

        const review = await findLegacySalaryDuplicates();
        const group = review.groups.find((item) => item.entity === "budget" && item.title === "三条重复预算");
        expect(group?.count).toBe(3);
        const result = await resolveLegacySalaryDuplicates([group!], { [group!.key]: "merge" });
        expect(result.changed).toBe(2);
        expect(await queryAll(
            "SELECT id FROM budget_item WHERE COALESCE(isDeleted, 0) = 0 AND name = ?",
            ["三条重复预算"]
        )).toHaveLength(1);
    });

    it("merges duplicate deposits grouped by bank and deposit fields", async () => {
        await runSql("DELETE FROM deposit_record");
        await runSql("DELETE FROM deposit_bank");
        const bankId = await createBank({ id: 0, name: "存款重复银行", icon: "存", colorHex: "#333333", sortOrder: 1 });
        const startDate = Date.now();
        await runSql(
            `INSERT INTO deposit_record
             (bankId, bankKey, startDate, amount, years, rate, interest, sortOrder, syncUuid)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?), (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
                bankId, `c:${bankId}`, startDate, 1000, 1, 2, 20, 1, "99999999-9999-4999-8999-999999999991",
                bankId, `c:${bankId}`, startDate, 1000, 1, 2, 20, 2, "99999999-9999-4999-8999-999999999992",
            ]
        );

        const review = await findLegacySalaryDuplicates();
        const group = review.groups.find((item) => item.entity === "deposit");
        expect(group).toBeTruthy();
        const result = await resolveLegacySalaryDuplicates([group!], { [group!.key]: "merge" });
        expect(result.changed).toBe(1);
        expect(await queryAll(
            "SELECT id FROM deposit_record WHERE COALESCE(isDeleted, 0) = 0"
        )).toHaveLength(1);
        expect((await fetchDepositData()).deposits).toHaveLength(1);
    });

    it("applies mixed keep and merge choices per group", async () => {
        await runSql("DELETE FROM budget_item");
        await runSql(
            "INSERT INTO budget_item (name, amount, syncUuid) VALUES (?, ?, ?), (?, ?, ?), (?, ?, ?), (?, ?, ?)",
            [
                "混合合并预算", 500, "ffffffff-ffff-4fff-8fff-fffffffffff1",
                "混合合并预算", 500, "ffffffff-ffff-4fff-8fff-fffffffffff2",
                "混合保留预算", 600, "ffffffff-ffff-4fff-8fff-fffffffffff3",
                "混合保留预算", 600, "ffffffff-ffff-4fff-8fff-fffffffffff4",
            ]
        );

        const review = await findLegacySalaryDuplicates();
        const mergeGroup = review.groups.find((item) => item.entity === "budget" && item.title === "混合合并预算");
        const keepGroup = review.groups.find((item) => item.entity === "budget" && item.title === "混合保留预算");
        expect(mergeGroup).toBeTruthy();
        expect(keepGroup).toBeTruthy();
        await resolveLegacySalaryDuplicates([mergeGroup!, keepGroup!], {
            [mergeGroup!.key]: "merge",
            [keepGroup!.key]: "keep",
        });

        const active = await queryAll(
            "SELECT name FROM budget_item WHERE COALESCE(isDeleted, 0) = 0 ORDER BY name"
        );
        expect(active.filter((item) => item.name === "混合合并预算")).toHaveLength(1);
        expect(active.filter((item) => item.name === "混合保留预算")).toHaveLength(2);
    });

    it("preserves Excel bonus duplicates only for replace import", async () => {
        await runSql("DELETE FROM annual_bonus");
        const bonus = {
            id: 0,
            date: new Date("2026-01-04T00:00:00").getTime(),
            bonus: 5000,
            tax: 500,
            taxRate: 10,
            netPay: 4500,
        };
        await importPayroll({ bonuses: [bonus], preserveDuplicates: false });
        await importPayroll({ bonuses: [bonus], preserveDuplicates: false });
        expect(await queryAll("SELECT id FROM annual_bonus")).toHaveLength(1);

        await importPayroll({ bonuses: [bonus], preserveDuplicates: true });
        await importPayroll({ bonuses: [bonus], preserveDuplicates: true });
        expect(await queryAll("SELECT id FROM annual_bonus")).toHaveLength(3);
    });

    it("creates, reads and duplicate-checks a record", async () => {
        await runSql("DELETE FROM record");
        const created = await createRecord({
            id: 0,
            date: new Date("2026-02-03T12:00:00"),
            type: "支出",
            category: "餐饮",
            subCategory: "午餐",
            amount: 25.5,
            remark: "面条",
            isDeleted: false,
            syncId: 0,
            countInBudget: 1,
        });
        expect(created).toBeGreaterThan(0);

        const rows = await queryAll("SELECT date, type, category, subCategory, amount, remark FROM record WHERE isDeleted = 0");
        expect(rows).toEqual([
            {
                date: new Date("2026-02-03T00:00:00").getTime(),
                type: "支出",
                category: "餐饮",
                subCategory: "午餐",
                amount: 25.5,
                remark: "面条",
            },
        ]);
        expect(await findDuplicateRecordForPending({
            date: "2026-02-03T18:00:00",
            amount: 25.5,
            typeRaw: "expense",
            category: "餐饮",
            subCategory: "午餐",
        })).toBe(created);
        expect(await findDuplicateRecordForPending({
            date: "2026-02-04T12:00:00",
            amount: 25.5,
            typeRaw: "expense",
            category: "餐饮",
            subCategory: "午餐",
        })).toBeNull();

        await expect(createRecord({
            id: 0,
            date: new Date("2026-02-03T12:00:00"),
            type: "支出",
            category: "",
            subCategory: "午餐",
            amount: 25.5,
            remark: "",
            isDeleted: false,
            syncId: 0,
        })).rejects.toThrow("分类不能为空");
    });

    it("imports and reads salary, bonus and budget data", async () => {
        await runSql("DELETE FROM salary_record");
        await runSql("DELETE FROM annual_bonus");
        await runSql("DELETE FROM budget_item");
        const result = await importPayroll({
            salaries: [{
                id: 0,
                date: new Date("2026-03-01T00:00:00").getTime(),
                baseSalary: 10000,
                overtimePay: 500,
                oneTimeBonus: 200,
                socialInsurance: 1000,
                tax: 300,
                taxRate: 3,
                netPay: 9400,
            }],
            bonuses: [{
                id: 0,
                date: new Date("2026-03-02T00:00:00").getTime(),
                bonus: 5000,
                tax: 500,
                taxRate: 10,
                netPay: 4500,
            }],
            budgets: [{ id: 0, name: "核心预算", amount: 1200 }],
            preserveDuplicates: false,
        });
        expect(result).toMatchObject({ insertedSalaries: 1, insertedBonuses: 1, insertedBudgets: 1 });

        const payroll = await fetchPayrollData();
        expect(payroll.salaries).toHaveLength(1);
        expect(payroll.salaries[0]).toMatchObject({ baseSalary: 10000, netPay: 9400 });
        expect(payroll.bonuses).toHaveLength(1);
        expect(payroll.bonuses[0]).toMatchObject({ bonus: 5000, netPay: 4500 });
        expect(payroll.budgets).toHaveLength(1);
        expect(payroll.budgets[0]).toMatchObject({ name: "核心预算", amount: 1200 });
    });

    it("restores a cloud snapshot and its category sidecar", async () => {
        const syncRoot = path.join(userDataPath, "cloud-restore-fixture");
        const syncDir = path.join(syncRoot, "记账清单");
        const snapshot = "record_20260101_120000_ab12_manual.db";
        const sidecar = snapshot.replace(/\.db$/, ".categories.json");
        const settingsFile = path.join(userDataPath, "cloud-sync.json");
        fs.rmSync(syncRoot, { recursive: true, force: true });
        fs.mkdirSync(syncDir, { recursive: true });
        fs.writeFileSync(settingsFile, JSON.stringify({ dir: syncRoot }));

        try {
            await runSql("DELETE FROM record");
            await runSql(
                "INSERT INTO record (date, type, category, subCategory, amount, remark) VALUES (?, ?, ?, ?, ?, ?)",
                [new Date("2026-01-01T00:00:00").getTime(), "收入", "工作", "工资", 8888, "云端记录"]
            );
            await closeDatabase();
            fs.copyFileSync(dbPath, path.join(syncDir, snapshot));
            await reopenDatabase();
            const remoteCategory = JSON.stringify({ custom: [{ label: "云端分类" }] });
            fs.writeFileSync(path.join(syncDir, sidecar), remoteCategory);

            await runSql("DELETE FROM record");
            await runSql(
                "INSERT INTO record (date, type, category, subCategory, amount, remark) VALUES (?, ?, ?, ?, ?, ?)",
                [new Date("2026-01-02T00:00:00").getTime(), "支出", "餐饮", "晚餐", 66, "本地记录"]
            );
            fs.writeFileSync(customCategoryPath, JSON.stringify({ custom: [{ label: "本地分类" }] }));

            const result = await restoreSnapshot(snapshot);
            expect(result.record_count).toBe(1);
            expect(result.category_restored).toBe(true);
            expect(fs.existsSync(result.local_backup)).toBe(true);
            expect(await queryAll("SELECT remark FROM record WHERE isDeleted = 0")).toEqual([{ remark: "云端记录" }]);
            expect(fs.readFileSync(customCategoryPath, "utf8")).toBe(remoteCategory);
        } finally {
            fs.rmSync(syncRoot, { recursive: true, force: true });
            fs.rmSync(settingsFile, { force: true });
        }
    });

    it("returns inserted IDs from the import records IPC", async () => {
        await runSql("DELETE FROM record");
        databaseListen();
        const handler = mockIpcHandlers.get(IpcType.IMPORT_RECORDS);
        expect(handler).toBeDefined();
        const payload = [
            {
                id: 0,
                date: new Date("2026-04-01T00:00:00").getTime(),
                type: "支出",
                category: "餐饮",
                subCategory: "午餐",
                amount: 18,
                remark: "IPC 导入",
                isDeleted: false,
                syncId: 0,
            },
            {
                id: 0,
                date: new Date("2026-04-02T00:00:00").getTime(),
                type: "收入",
                category: "工作",
                subCategory: "工资",
                amount: 10000,
                remark: "IPC 导入2",
                isDeleted: false,
                syncId: 0,
            },
        ];
        const response = JSON.parse(await handler!({}, JSON.stringify(payload)));
        expect(response.type).toBe("success");
        expect(response.data).toHaveLength(2);
        expect(response.data.map((item: any) => item.id)).toEqual([
            expect.any(Number),
            expect.any(Number),
        ]);
        expect(await queryAll("SELECT id FROM record WHERE isDeleted = 0")).toHaveLength(2);
    });

    it("clears all local data through the IPC entry", async () => {
        await runSql("DELETE FROM record");
        await runSql("DELETE FROM salary_record");
        await runSql("DELETE FROM budget_item");
        await runSql("DELETE FROM deposit_bank");
        await runSql("DELETE FROM deposit_record");
        await runSql(
            "INSERT INTO record (date, type, category, subCategory, amount, remark) VALUES (?, ?, ?, ?, ?, ?)",
            [new Date("2026-08-01T00:00:00").getTime(), "支出", "餐饮", "午餐", 18, "待清空"]
        );
        fs.writeFileSync(customCategoryPath, JSON.stringify({ category: { custom: [{ label: "待清空分类", value: "待清空分类" }] } }));
        fs.writeFileSync(path.join(userDataPath, "category-sync-meta.json"), JSON.stringify({ "\u0001待清空分类": { syncID: "CLEAR" } }));
        fs.writeFileSync(path.join(userDataPath, "sync-tombstones-v2.json"), JSON.stringify([{ type: "record", syncID: "OLD" }]));

        databaseListen();
        const response = JSON.parse(await mockIpcHandlers.get(IpcType.CLEAR_ALL_DATA)!({}));
        expect(response.type).toBe("success");
        expect(await queryAll("SELECT id FROM record")).toHaveLength(0);
        expect(await queryAll("SELECT id FROM salary_record")).toHaveLength(0);
        expect(await queryAll("SELECT id FROM budget_item")).toHaveLength(0);
        expect(await queryAll("SELECT id FROM deposit_bank")).toHaveLength(0);
        expect(fs.existsSync(customCategoryPath)).toBe(false);
        expect(fs.existsSync(path.join(userDataPath, "category-sync-meta.json"))).toBe(false);
        expect(fs.existsSync(path.join(userDataPath, "sync-tombstones-v2.json"))).toBe(false);
    });

    it("searches keywords across all dates instead of only the selected month", async () => {
        await runSql("DELETE FROM record");
        await runSql(
            "INSERT INTO record (date, type, category, subCategory, amount, remark) VALUES (?, ?, ?, ?, ?, ?), (?, ?, ?, ?, ?, ?), (?, ?, ?, ?, ?, ?)",
            [
                new Date("2026-01-10T00:00:00").getTime(), "收入", "工作", "工资", 10, "目标一月",
                new Date("2026-02-10T00:00:00").getTime(), "收入", "工作", "工资", 20, "普通二月",
                new Date("2026-03-10T00:00:00").getTime(), "支出", "餐饮", "午餐", 30, "目标三月",
            ]
        );
        databaseListen();
        const filter = JSON.stringify({
            types: [],
            categorys: [],
            startTime: new Date("2026-02-01T00:00:00").getTime(),
            endTime: new Date("2026-02-28T23:59:59").getTime(),
            keyword: "目标",
        });
        const records = JSON.parse(await mockIpcHandlers.get(IpcType.FETCH_RECORDS_BY_FILTER)!({}, filter));
        expect(records.type).toBe("success");
        expect(records.data.map((item: any) => item.remark).sort()).toEqual(["目标一月", "目标三月"]);

        const summary = JSON.parse(await mockIpcHandlers.get(IpcType.TOTAL_AMOUNT_BY_Filter)!({}, filter));
        expect(summary.type).toBe("success");
        expect(summary.data).toEqual({ income: 10, outcome: 30 });
    });

    it("removes corrupted category nodes so mobile category counts can match", async () => {
        const metaFile = path.join(userDataPath, "category-sync-meta.json");
        fs.writeFileSync(customCategoryPath, JSON.stringify({
            category: {
                custom: [{
                    label: "交通",
                    value: "交通",
                    children: [
                        { label: "公交地铁", value: "公交地铁" },
                        { label: "公\uFFFD地铁", value: "公\uFFFD地铁" },
                        { label: "公\uFFFD标签", value: "出租车" },
                        { label: "坏值", value: "坏\uFFFD值" },
                    ],
                }],
            },
        }));
        fs.writeFileSync(metaFile, JSON.stringify({
            "交通\u0001公交地铁": { syncID: "VALID", updatedAt: Date.now() },
            "交通\u0001公\uFFFD地铁": { syncID: "INVALID", updatedAt: Date.now() },
        }));

        await cleanSyncedData();

        const categories = JSON.parse(fs.readFileSync(customCategoryPath, "utf8"));
        expect(categories.category.custom[0].children.map((item: any) => item.label)).toEqual(["公交地铁", "出租车"]);
        expect(fs.readFileSync(metaFile, "utf8")).not.toContain("INVALID");
    });

    it("replaces category metadata when requested", async () => {
        saveCategoryMetaEntries([
            { parentName: "", name: "旧分类", icon: "旧", colorHex: "#111111", order: 1, isArchived: false, isSystem: false },
        ], true);
        saveCategoryMetaEntries([
            { parentName: "", name: "新分类", icon: "新", colorHex: "#222222", order: 2, isArchived: true, isSystem: true },
        ], true);

        const entries = getCategoryMetaEntries();
        expect(entries).toEqual([
            {
                parentName: "",
                name: "新分类",
                icon: "新",
                colorHex: "#222222",
                order: 2,
                isArchived: true,
                isSystem: true,
            },
        ]);
    });
});
